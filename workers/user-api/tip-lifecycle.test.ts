import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ neon: vi.fn(), queries: [] as Array<{ text: string; values: unknown[] }> }));
vi.mock("@neondatabase/serverless", () => ({ neon: mocks.neon }));

import userApi from "./index";

const adminId = "00000000-0000-4000-8000-000000000001";
const targetId = "00000000-0000-4000-8000-000000000002";
const tipId = "00000000-0000-4000-8000-0000000000aa";
const origin = "https://nocturneons.github.io";
const profile = { auth_user_id: adminId, email: "a@example.invalid", display_name: "A", role: "admin", status: "active" };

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

describe("tip withdrawal", () => {
  it("requires a reason", async () => {
    expect((await call("POST", `/admin/tips/${tipId}/withdraw`, {})).status).toBe(400);
  });
  it("withdraws a draft or published tip and audits it", async () => {
    responder = (text) => text.includes("SET status='withdrawn'") ? [{ id: tipId, status: "withdrawn", tip_type: "standard" }] : [];
    const response = await call("POST", `/admin/tips/${tipId}/withdraw`, { reason: "kontuzja przed meczem" });
    expect(response.status).toBe(200);
    const query = mocks.queries.find((q) => q.text.includes("SET status='withdrawn'"))!;
    expect(query.text).toContain("status IN ('draft','published')");
    expect(query.text).toContain("'withdrawn'");
  });
  it("returns 409 for a settled or unknown tip", async () => {
    expect((await call("POST", `/admin/tips/${tipId}/withdraw`, { reason: "x" })).status).toBe(409);
  });
});

describe("tip correction", () => {
  it("accepts only content fields and a reason", async () => {
    expect((await call("POST", `/admin/tips/${tipId}/correction`, { changes: { access_tier: "premium" }, reason: "x" })).status).toBe(400);
    expect((await call("POST", `/admin/tips/${tipId}/correction`, { changes: { analysis_text: "a" } })).status).toBe(400);
    expect((await call("POST", `/admin/tips/${tipId}/correction`, { changes: {}, reason: "x" })).status).toBe(400);
  });
  it("goes through the audited database function", async () => {
    responder = (text) => text.includes("correct_published_tip") ? [{ tip_id: tipId, revision: 2, changed_fields: ["analysis_text"] }] : [];
    const response = await call("POST", `/admin/tips/${tipId}/correction`, { changes: { analysis_text: "Nowa" }, reason: "literówka" });
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({ correction: { revision: 2 } });
    const query = mocks.queries.find((q) => q.text.includes("correct_published_tip"))!;
    expect(query.values).toEqual([tipId, JSON.stringify({ analysis_text: "Nowa" }), "literówka", adminId]);
  });
  it("maps database refusals to 409", async () => {
    responder = (text) => {
      if (text.includes("correct_published_tip")) throw Object.assign(new Error("draft"), { code: "23514" });
      return [];
    };
    expect((await call("POST", `/admin/tips/${tipId}/correction`, { changes: { analysis_text: "a" }, reason: "x" })).status).toBe(409);
  });
});

describe("entitlements", () => {
  it("rejects invalid payloads", async () => {
    expect((await call("PATCH", `/admin/users/${targetId}/entitlement`, { plan: "gold" })).status).toBe(400);
    expect((await call("PATCH", `/admin/users/${targetId}/entitlement`, { plan: "free", valid_until: "2027-01-01T00:00:00Z" })).status).toBe(400);
    expect((await call("PATCH", `/admin/users/${targetId}/entitlement`, { plan: "premium", valid_until: "soon" })).status).toBe(400);
  });
  it("upserts the entitlement row as the source of truth", async () => {
    responder = (text) => text.includes("INSERT INTO app_private.user_entitlements")
      ? [{ auth_user_id: targetId, plan: "premium", valid_until: "2027-01-31T23:00:00.000Z", source: "admin" }] : [];
    const response = await call("PATCH", `/admin/users/${targetId}/entitlement`, { plan: "premium", valid_until: "2027-01-31T23:00:00Z" });
    expect(response.status).toBe(200);
    const query = mocks.queries.find((q) => q.text.includes("INSERT INTO app_private.user_entitlements"))!;
    expect(query.values).toEqual([targetId, "premium", "2027-01-31T23:00:00Z"]);
    expect(mocks.neon).toHaveBeenLastCalledWith("postgres://admin-db");
  });
  it("keeps the legacy premium role in step with the entitlement", async () => {
    responder = (text) => text.includes("UPDATE app_private.user_profiles")
      ? [{ auth_user_id: targetId, role: "premium", status: "active" }] : [];
    expect((await call("PATCH", `/admin/users/${targetId}`, { role: "premium" })).status).toBe(200);
    const sync = mocks.queries.find((q) => q.text.includes("INSERT INTO app_private.user_entitlements"))!;
    expect(sync.text).toContain("source IN ('admin','manual')");
  });
});
