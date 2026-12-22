import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ neon: vi.fn(), queries: [] as Array<{ text: string; values: unknown[] }> }));
vi.mock("@neondatabase/serverless", () => ({ neon: mocks.neon }));

import userApi, { ChatAuthRpc } from "./index";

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

const modId = "00000000-0000-4000-8000-0000000000bb";
const rpc = () => new (ChatAuthRpc as any)({}, env());

describe("ChatAuthRpc — rola Moderator (22.12.2026)", () => {
  it("nadaje rolę tylko admin, z wpisem w logu", async () => {
    responder = (text) => text.includes("FROM app_private.user_profiles p") ? [{ id: adminId, role: "admin" }, { id: targetId, role: "user", plan: null }] : [];
    const r = await rpc().setModerator({ targetId, adminId, on: true });
    expect(r).toMatchObject({ ok: true, mod: true, badge: "mod" });
    expect(mocks.queries.some((q) => q.text.includes("INSERT INTO app_private.chat_moderators"))).toBe(true);
    expect(mocks.queries.some((q) => q.text.includes("INSERT INTO app_private.chat_moderator_log"))).toBe(true);
  });
  it("odmawia, gdy zlecający nie jest adminem albo cel jest adminem", async () => {
    responder = (text) => text.includes("FROM app_private.user_profiles p") ? [{ id: modId, role: "user" }, { id: targetId, role: "user" }] : [];
    expect(await rpc().setModerator({ targetId, adminId: modId, on: true })).toMatchObject({ ok: false, error: "admin_only" });
    responder = (text) => text.includes("FROM app_private.user_profiles p") ? [{ id: adminId, role: "admin" }, { id: targetId, role: "admin" }] : [];
    expect(await rpc().setModerator({ targetId, adminId, on: true })).toMatchObject({ ok: false, error: "cannot_mod_admin" });
  });
  it("Moderator banuje zwykłego użytkownika, ale nie innego Moderatora ani admina", async () => {
    responder = (text) => text.includes("chat_moderators m") ? [{ id: modId, role: "user", mod: true }, { id: targetId, role: "user", mod: false }]
      : text.includes("INSERT INTO app_private.chat_bans") ? [{ banned_until: "2026-12-23T00:00:00Z" }] : [];
    expect(await rpc().ban({ targetId, adminId: modId, hours: 24 })).toMatchObject({ ok: true });
    responder = (text) => text.includes("chat_moderators m") ? [{ id: modId, role: "user", mod: true }, { id: targetId, role: "user", mod: true }] : [];
    expect(await rpc().ban({ targetId, adminId: modId, hours: 24 })).toMatchObject({ ok: false, error: "cannot_ban_mod" });
    responder = (text) => text.includes("chat_moderators m") ? [{ id: modId, role: "user", mod: false }, { id: targetId, role: "user", mod: false }] : [];
    expect(await rpc().ban({ targetId, adminId: modId, hours: 24 })).toMatchObject({ ok: false, error: "admin_only" });
  });
});
