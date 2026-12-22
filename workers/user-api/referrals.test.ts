import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ neon: vi.fn(), queries: [] as Array<{ text: string; values: unknown[] }> }));
vi.mock("@neondatabase/serverless", () => ({ neon: mocks.neon }));

import userApi from "./index";

const adminId = "00000000-0000-4000-8000-000000000001";
const targetId = "00000000-0000-4000-8000-000000000002";
const tipId = "00000000-0000-4000-8000-0000000000aa";
const origin = "https://nocturneons.github.io";
const profile: { auth_user_id: string; email: string; display_name: string | null; role: string; status: string } = { auth_user_id: adminId, email: "a@example.invalid", display_name: "A", role: "admin", status: "active" };

let responder: (text: string, values: unknown[]) => unknown[] = () => [];

function env() {
  return {
    NEON_DATABASE_URL: "postgres://user-db", NEON_ADMIN_DATABASE_URL: "postgres://admin-db",
    SUPABASE_URL: "https://auth.example.invalid", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
    ALLOWED_ORIGINS: origin, DEPLOYMENT_ENV: "production",
  } as Parameters<typeof userApi.fetch>[1];
}

function call(method: string, path: string, body?: unknown) {
  return userApi.fetch(new Request("https://api.example" + path, {
    method, headers: { Authorization: "Bearer t", Origin: origin, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env());
}

beforeEach(() => {
  mocks.queries.length = 0;
  responder = () => [];
  mocks.neon.mockReset();
  mocks.neon.mockImplementation(() => async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?");
    mocks.queries.push({ text, values });
    if (text.includes("app_private.sync_user_profile")) return [profile];
    return responder(text, values);
  });
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => new Response(JSON.stringify({ id: adminId, email: profile.email }),
    { status: 200, headers: { "content-type": "application/json" } })));
});

const refId = "00000000-0000-4000-8000-0000000000dd";
describe("program poleceń (22.12.2026)", () => {
  const base = (over: Record<string, any> = {}) => (text: string) => {
    if (text.includes("SELECT created_at, display_name FROM app_private.user_profiles")) return [{ created_at: over.created ?? new Date().toISOString(), display_name: "Nowy1" }];
    if (text.includes("SELECT 1 FROM app_private.referrals")) return over.existing ? [{ "?column?": 1 }] : [];
    if (text.includes("lower(display_name) = lower(")) return over.ref === null ? [] : [{ id: over.refId ?? refId, display_name: "Sowa7" }];
    return [];
  };
  it("zapisuje polecenie z kodem = pseudonim (bez względu na wielkość liter)", async () => {
    responder = base();
    const r = await call("POST", "/referrals/claim", { code: "sowa7" });
    expect(r.status).toBe(201);
    expect(await r.json()).toMatchObject({ referrer: "Sowa7" });
    const q = mocks.queries.find((x) => x.text.includes("INSERT INTO app_private.referrals"))!;
    expect(q.values).toEqual(expect.arrayContaining([refId, "Sowa7"]));
  });
  it("odrzuca: zły kod, nieznany kod, samopolecenie, drugie polecenie, stare konto", async () => {
    responder = base(); expect((await call("POST", "/referrals/claim", { code: "x' OR 1=1" })).status).toBe(400);
    responder = base({ ref: null }); expect((await call("POST", "/referrals/claim", { code: "Brak123" })).status).toBe(404);
    responder = base({ refId: adminId }); expect((await call("POST", "/referrals/claim", { code: "A" + "dmin1" })).status).toBe(400);
    responder = base({ existing: true }); expect((await call("POST", "/referrals/claim", { code: "Sowa7" })).status).toBe(409);
    responder = base({ created: "2026-11-01T00:00:00Z" }); expect((await call("POST", "/referrals/claim", { code: "Sowa7" })).status).toBe(409);
  });
});
