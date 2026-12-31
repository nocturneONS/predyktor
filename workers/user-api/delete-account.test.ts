import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ neon: vi.fn(), queries: [] as Array<{ text: string; values: unknown[] }> }));
vi.mock("@neondatabase/serverless", () => ({ neon: mocks.neon }));

import userApi from "./index";

const userId = "00000000-0000-4000-8000-000000000002";
const origin = "https://owltips.app";
const profile = { auth_user_id: userId, email: "u@example.invalid", display_name: "Sowa7", role: "user", status: "active" };
let dbResult: Array<{ deleted: boolean; reason: string }> = [{ deleted: true, reason: "deleted" }];
let supabaseRpcStatus = 204;
const alerts = { forgetUser: vi.fn(async () => ({ ok: true })) };
const chat = { purgeUser: vi.fn(async () => ({ ok: true, removed: 2 })) };
const fetchMock = vi.fn();

function env() {
  return {
    NEON_DATABASE_URL: "postgres://user-db", SUPABASE_URL: "https://auth.example.invalid", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
    ALLOWED_ORIGINS: origin, DEPLOYMENT_ENV: "production", ALERTS: alerts, CHAT_ADMIN: chat,
  } as unknown as Parameters<typeof userApi.fetch>[1];
}
const call = (body?: unknown) => userApi.fetch(new Request("https://api.example/me", {
  method: "DELETE", headers: { Authorization: "Bearer tok", Origin: origin, "content-type": "application/json" },
  body: body === undefined ? undefined : JSON.stringify(body),
}), env());

beforeEach(() => {
  mocks.queries.length = 0; dbResult = [{ deleted: true, reason: "deleted" }]; supabaseRpcStatus = 204;
  alerts.forgetUser.mockClear(); chat.purgeUser.mockClear();
  mocks.neon.mockReset();
  mocks.neon.mockImplementation(() => async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?"); mocks.queries.push({ text, values });
    if (text.includes("sync_user_profile")) return [profile];
    if (text.includes("delete_own_account")) return dbResult;
    return [];
  });
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input: URL | string) => {
    const url = String(input);
    if (url.endsWith("/rest/v1/rpc/delete_own_account")) return new Response(null, { status: supabaseRpcStatus });
    return new Response(JSON.stringify({ id: userId, email: profile.email }), { status: 200, headers: { "content-type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetchMock);
});

describe("DELETE /me — usunięcie konta (22.12.2026)", () => {
  it("wymaga wpisania pseudonimu", async () => {
    expect((await call({})).status).toBe(400);
    expect((await call({ confirm: "Inny" })).status).toBe(400);
    expect(mocks.queries.some((q) => q.text.includes("delete_own_account"))).toBe(false);
  });
  it("usuwa dane w Neon, Telegram, czat, a na końcu konto logowania z tokenem użytkownika", async () => {
    const r = await call({ confirm: " sowa7 " });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, deleted: true });
    expect(mocks.queries.find((q) => q.text.includes("delete_own_account"))!.values).toEqual([userId]);
    expect(alerts.forgetUser).toHaveBeenCalledWith(userId, null);
    expect(chat.purgeUser).toHaveBeenCalledWith(userId);
    const rpc = fetchMock.mock.calls.find(([u]) => String(u).endsWith("/rest/v1/rpc/delete_own_account"))!;
    expect(rpc[1].method).toBe("POST");
    expect(rpc[1].headers.authorization).toBe("Bearer tok");
    expect(rpc[1].headers.apikey).toBe("sb_publishable_test");
  });
  it("admin nie usuwa konta; błąd Supabase zwraca 502 do ponowienia", async () => {
    dbResult = [{ deleted: false, reason: "admin_cannot_delete" }];
    const r = await call({ confirm: "Sowa7" });
    expect(r.status).toBe(403);
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/rpc/"))).toBe(false);
    dbResult = [{ deleted: true, reason: "deleted" }]; supabaseRpcStatus = 500;
    expect((await call({ confirm: "Sowa7" })).status).toBe(502);
  });
  it("awaria Telegrama lub czatu nie blokuje usunięcia", async () => {
    alerts.forgetUser.mockRejectedValueOnce(new Error("down")); chat.purgeUser.mockRejectedValueOnce(new Error("down"));
    expect((await call({ confirm: "Sowa7" })).status).toBe(200);
  });
});
