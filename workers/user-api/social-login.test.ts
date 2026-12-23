import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ neon: vi.fn(), sync: [] as unknown[][] }));
vi.mock("@neondatabase/serverless", () => ({ neon: mocks.neon }));

import userApi from "./index";

const id = "00000000-0000-4000-8000-000000000002";
let user: Record<string, unknown> = {};
const me = () => userApi.fetch(new Request("https://api.example/me", { headers: { Authorization: "Bearer t", Origin: "https://owltips.app" } }), {
  NEON_DATABASE_URL: "postgres://user-db", SUPABASE_URL: "https://auth.example.invalid", SUPABASE_PUBLISHABLE_KEY: "k",
  ALLOWED_ORIGINS: "https://owltips.app", DEPLOYMENT_ENV: "production",
} as unknown as Parameters<typeof userApi.fetch>[1]);

beforeEach(() => {
  mocks.sync.length = 0;
  mocks.neon.mockReset();
  mocks.neon.mockImplementation(() => async (strings: TemplateStringsArray, ...values: unknown[]) => {
    if (!strings.join("?").includes("sync_user_profile")) return [];
    mocks.sync.push(values);
    return [{ auth_user_id: id, email: values[1], display_name: values[2], role: "user", status: "active" }];
  });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ id, ...user }), { status: 200 })));
});

describe("pseudonim przy pierwszym logowaniu (23.12.2026)", () => {
  it("bierze pseudonim podany przy rejestracji e-mailem", async () => {
    user = { email: "a@example.invalid", app_metadata: { provider: "email" }, user_metadata: { full_name: "Sowa7" } };
    expect((await me()).status).toBe(200);
    expect(mocks.sync[0]).toEqual([id, "a@example.invalid", "Sowa7"]);
  });
  it.each(["google", "discord", "x", "custom:telegram"])("%s: nie publikuje nazwy z zewnętrznego konta", async (provider) => {
    for (const full_name of ["Jan Kowalski", "Kowalski"]) {
      user = { email: "a@example.invalid", app_metadata: { provider }, user_metadata: { full_name } };
      expect((await me()).status).toBe(200);
      expect(mocks.sync.at(-1)![2]).toBeNull();
    }
  });
  it("konto bez adresu e-mail (Telegram) też działa", async () => {
    user = { app_metadata: { provider: "custom:telegram" }, user_metadata: { name: "Jan" } };
    expect((await me()).status).toBe(200);
    expect(mocks.sync[0]).toEqual([id, "", null]);
  });
});
