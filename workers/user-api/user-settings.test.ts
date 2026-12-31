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

describe("PATCH /settings — preferencje na koncie (22.12.2026)", () => {
  it("zapisuje format kursów, motyw i strefę czasową", async () => {
    responder = (text) => text.includes("UPDATE app_private.user_settings") ? [{ locale: "pl-PL", timezone: "UTC", email_notifications: true, odds_format: "frac", theme: "dark" }]
      : text.includes("FROM app_private.user_settings") ? [{ locale: "pl-PL", timezone: "Europe/Warsaw", email_notifications: true, odds_format: "dec", theme: null }] : [];
    const r = await call("PATCH", "/settings", { odds_format: "frac", theme: "dark", timezone: "UTC" });
    expect(r.status).toBe(200);
    expect(((await r.json()) as any).settings).toMatchObject({ odds_format: "frac", theme: "dark" });
    const q = mocks.queries.find((x) => x.text.includes("UPDATE app_private.user_settings"))!;
    expect(q.values).toEqual(expect.arrayContaining(["frac", "dark", "UTC"]));
  });
  it("strefa: dowolna nazwa IANA albo automatyczna", async () => {
    responder = (text) => text.includes("app_private.user_settings") ? [{ locale: "pl-PL", timezone: "Europe/Warsaw", email_notifications: true, odds_format: "dec", theme: null }] : [];
    for (const timezone of ["auto", "America/New_York", "America/Argentina/Buenos_Aires", "Asia/Tokyo"]) expect((await call("PATCH", "/settings", { timezone })).status, timezone).toBe(200);
    for (const timezone of ["Europe/Atlantis", "+01:00", "", "<b>/x", 5]) expect((await call("PATCH", "/settings", { timezone })).status, String(timezone)).toBe(400);
  });
  it("odrzuca nieznane wartości i pola", async () => {
    responder = (text) => text.includes("FROM app_private.user_settings") ? [{ locale: "pl-PL", timezone: "Europe/Warsaw", email_notifications: true, odds_format: "dec", theme: null }] : [];
    // Kategorie newsów na Dashboardzie (28.12.2026, 17:01).
    expect((await call("PATCH", "/settings", { news_tiles: ["injury", "general"] })).status).toBe(200);
    expect((await call("PATCH", "/settings", { news_tiles: ["noall", "tennis", "injury"] })).status).toBe(200);
    for (const news_tiles of [["golf"], "injury", ["injury}'"], Array(14).fill("injury"), ["interview"]]) expect((await call("PATCH", "/settings", { news_tiles })).status).toBe(400);
    expect((await call("PATCH", "/settings", { odds_format: "hex" })).status).toBe(400);
    expect((await call("PATCH", "/settings", { theme: "neon" })).status).toBe(400);
    expect((await call("PATCH", "/settings", { timezone: "Mars/Base" })).status).toBe(400);
    expect((await call("PATCH", "/settings", { role: "admin" })).status).toBe(400);
  });
});

describe("GET /tips bez logowania (22.12.2026, 01:23)", () => {
  it("zwraca 401 i nie odpytuje bazy o typy", async () => {
    const r = await userApi.fetch(new Request("https://api.example/tips?limit=5", { headers: { Origin: origin } }), env());
    expect(r.status).toBe(401);
    expect(mocks.queries.some((q) => q.text.includes("published_tips"))).toBe(false);
  });
});

describe("GET /value: Value Bets i Market Edge dla każdego konta (28.12.2026)", () => {
  const soon = new Date(Date.now() + 3600_000).toISOString(), at = new Date().toISOString();
  const files: Record<string, unknown> = { "current/manifest.json": { files: { catalogue: "snapshots/x.json" }, published_at: at }, "snapshots/x.json": { events: [] },
    "value/differences.json": { generated_at: at, min_diff_pp: 5, items: [{ sport: "football", event_id: "m1", event_start: soon, diff_pp: 9, home: "TajnyEdge", odds: 2.2, provider: "sts", books: 3, quotes: [{ provider: "sts", odds: 2.2 }] }] },
    "value/late-odds.json": { generated_at: at, items: [{ id: "l1", sport: "football", event_id: "m2", event_start: soon, home: "Spozniony" }] } };
  const value = (plan: string | null, signed = true, country: string | null = "PL") => {
    responder = (text) => text.includes("FROM app_private.user_entitlements") && plan ? [{ plan, valid_until: null }] : [];
    const bucket = { get: async (k: string) => files[k] ? { text: async () => JSON.stringify(files[k]) } : null };
    return userApi.fetch(Object.assign(new Request("https://api.example/value", { headers: { Origin: origin, "cf-ipcountry": "PL", "accept-language": "pl", ...(signed ? { Authorization: "Bearer t" } : {}) } }), { cf: country ? { country } : undefined }), { ...env(), PUBLIC_SNAPSHOTS: bucket } as any);
  };
  beforeEach(() => { profile.role = "user"; });
  afterEach(() => { profile.role = "admin"; });
  it("gość: 401", async () => { expect((await value(null, false)).status).toBe(401); });
  it.each([null, "premium"])("konto %s: Market Edge z najwyższym kursem bez firm, Value Bets tylko dla admina (właściciel, 31.12.2026, 17:38)", async (plan) => {
    const r = await value(plan), text = await r.text(), d = JSON.parse(text);
    expect(r.status).toBe(200); expect(text).not.toContain("Spozniony"); expect(text).toContain("TajnyEdge"); expect(d).toMatchObject({ region: "pl", compare: false, late: { items: [] }, market: { events: [] } }); expect(text).not.toMatch(/"(sts|provider|quotes)"/);
  });
  it("admin: obie części", async () => {
    profile.role = "admin"; const text = await (await value(null)).text(); expect(text).toContain("Spozniony"); expect(text).toContain("TajnyEdge");
  });
  it("Niemcy: własne listy, a z polskich ani jednej pozycji (31.12.2026)", async () => {
    const own = { "value/de/differences.json": { generated_at: at, min_diff_pp: 5, items: [{ sport: "football", event_id: "m9", event_start: soon, diff_pp: 7, home: "Niemiecki", odds: 2, provider: "betano_de", quotes: [{ provider: "betano_de", odds: 2 }, { provider: "sts", odds: 3 }] }] }, "value/de/late-odds.json": { generated_at: at, items: [{ id: "l9", sport: "football", event_id: "m9", event_start: soon, home: "Niemiecki", provider: "bet365_de", odds: 2 }] } };
    profile.role = "admin"; Object.assign(files, own); const text = await (await value("premium", true, "DE")).text(), d = JSON.parse(text); for (const k of Object.keys(own)) delete (files as any)[k];
    expect(d.region).toBe("de"); expect(text).not.toMatch(/TajnyEdge|Spozniony|"sts"/); expect(d.differences.items[0]).toMatchObject({ provider: "betano_de", odds: 2, quotes: [{ provider: "betano_de" }] }); expect(d.late.items[0].provider).toBe("bet365_de"); expect(d.market.events).toEqual([]);
  });
  it("poza Polską, bez kraju i z sieci Tor: Market Edge z najwyższym kursem bez bukmacherów, bez Value Bets, także przy polskim języku (30.12.2026, 23:09)", async () => {
    for (const country of ["US", "FR", "T1", "XX", null]) { const r = await value("premium", true, country), d = await r.json() as any; expect(r.status).toBe(200); expect(d.region).toBeNull(); expect([d.late.items, d.market]).toEqual([[], { total_count: 0, count: 0, events: [] }]); expect(d.differences.items).toEqual([{ sport: "football", event_id: "m1", event_start: soon, diff_pp: 9, home: "TajnyEdge", odds: expect.any(Number) }]); expect(JSON.stringify(d)).not.toMatch(/"(provider|quotes)"/); }
  });
  it("admin bez ograniczeń: spoza krajów z bukmacherami widzi polską ofertę (właściciel, 31.12.2026, 18:06)", async () => {
    profile.role = "admin";
    for (const country of ["US", "FR", "T1", null]) { const text = await (await value(null, true, country)).text(), d = JSON.parse(text); expect(d).toMatchObject({ region: "pl", compare: true }); expect(text).toContain("Spozniony"); expect(text).toContain("TajnyEdge"); }
  });
});
