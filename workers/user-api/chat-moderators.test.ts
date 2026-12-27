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

describe("Redaktor i Moderator (25.12.2026)", () => {
  const as = async (roles: string[], method: string, path: string, body?: unknown) => {
    profile.role = "user"; mocks.queries.length = 0;
    responder = (text) => text.includes("AS staff_role") ? roles.map((staff_role) => ({ staff_role })) : [];
    try { return await call(method, path, body); } finally { profile.role = "admin"; }
  };
  it("Redaktor wchodzi tylko do Redakcji, Moderator i zwykłe konto wcale", async () => {
    for (const path of ["/admin/tips", "/admin/social", "/admin/news/posts", "/admin/picks/config", "/admin/rules", "/admin/value-tracking", "/admin/ai/settings"]) {
      expect([path, (await as(["editor"], "GET", path)).status]).not.toEqual([path, 403]);
      expect([path, (await as(["mod"], "GET", path)).status]).toEqual([path, 403]); expect([path, (await as([], "GET", path)).status]).toEqual([path, 403]);
    }
    for (const [m, path] of [["GET", "/admin/users"], ["PATCH", `/admin/users/${targetId}/staff`], ["PATCH", `/admin/users/${targetId}/entitlement`], ["GET", "/admin/overview"], ["GET", "/admin/billing/orders"], ["GET", "/admin/system-status"], ["GET", "/admin/site-stats"], ["POST", "/admin/snapshot/publish"], ["GET", "/admin/tipsy"]] as const)
      expect([path, (await as(["editor", "mod"], m, path, m === "GET" ? undefined : {})).status]).toEqual([path, 403]);
  });
  it("obie role mają Premium bez planu", async () => {
    for (const roles of [["mod"], ["editor"]]) {
      expect((await as(roles, "GET", "/tips")).status).toBe(200);
      expect(((await (await as(roles, "GET", "/me")).json()) as any).profile).toMatchObject({ plan: "premium", vip: true, premium_until: null, premium_by_role: true, chat_mod: roles[0] === "mod", editor: roles[0] === "editor" });
    }
    expect((await as([], "GET", "/tips")).status).toBe(403);
    // Typy testowe (preview-tips.ts) dostaje tylko admin.
    expect(((await (await as(["editor"], "GET", "/tips")).json()) as any).tips).toEqual([]);
    responder = () => []; expect(((await (await call("GET", "/tips")).json()) as any).tips.map((t: any) => t.preview)).toEqual(Array(11).fill(true));
    responder = (text) => text.includes("FROM app_private.user_profiles p") ? [{ display_name: "M", role: "user", status: "active", mod: false, editor: true }] : [{ 1: 1 }];
    expect(await rpc().profile("a".repeat(30))).toMatchObject({ ok: true, vip: true, mod: false });
  });
  it("/me podaje koniec Premium: plan z datą, bez końca, wygasły", async () => {
    const me = async (row: unknown) => { profile.role = "user"; responder = (text) => text.includes("FROM app_private.user_entitlements") ? [row] : []; try { return ((await (await call("GET", "/me")).json()) as any).profile; } finally { profile.role = "admin"; } };
    expect(await me({ plan: "premium", valid_until: "2099-10-15T00:00:00Z" })).toMatchObject({ vip: true, premium_until: "2099-10-15T00:00:00.000Z", premium_by_role: false });
    expect(await me({ plan: "premium", valid_until: null })).toMatchObject({ vip: true, premium_until: null, premium_by_role: false });
    expect(await me({ plan: "premium", valid_until: "2020-01-01T00:00:00Z" })).toMatchObject({ vip: false, premium_until: null, premium_by_role: false });
  });
  it("admin nadaje i odbiera role, z dziennikiem; adminowi nie trzeba", async () => {
    const seen = () => mocks.queries.map((q) => q.text).join("\n");
    responder = (text) => text.includes("SELECT role, display_name") ? [{ role: "user", display_name: "Ala" }] : text.includes("AS staff_role") ? [{ staff_role: "editor" }, { staff_role: "mod" }] : [];
    const r = await call("PATCH", `/admin/users/${targetId}/staff`, { role: "editor", on: true });
    expect(await r.json()).toEqual({ user: { auth_user_id: targetId, moderator: true, editor: true, premium: true } }); expect(seen()).toContain("INSERT INTO app_private.editor_log");
    mocks.queries.length = 0; await call("PATCH", `/admin/users/${targetId}/staff`, { role: "moderator", on: false }); expect(seen()).toContain("DELETE FROM app_private.chat_moderators"); expect(seen()).not.toContain("editor_log");
    expect((await call("PATCH", `/admin/users/${targetId}/staff`, { role: "admin", on: true })).status).toBe(400);
    responder = (text) => text.includes("SELECT role, display_name") ? [{ role: "admin" }] : []; expect((await call("PATCH", `/admin/users/${targetId}/staff`, { role: "editor", on: true })).status).toBe(409);
  });
});
