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

let country: string | null = "PL";
function call(method: string, path: string, body?: unknown) {
  return userApi.fetch(Object.assign(new Request("https://api.example" + path, {
    method, headers: { Authorization: "Bearer t", Origin: origin, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), { cf: country ? { country } : undefined }), env());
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
  it("requires a reason", async () => {
    expect((await call("PATCH", `/admin/users/${targetId}/entitlement`, { plan: "premium" })).status).toBe(400);
  });
  it("grants Premium through the audited function", async () => {
    responder = (text) => text.includes("admin_set_premium") ? [{ plan: "premium", valid_until: "2027-01-31T23:00:00.000Z", grant_id: 7 }] : [];
    const response = await call("PATCH", `/admin/users/${targetId}/entitlement`, { plan: "premium", valid_until: "2027-01-31T23:00:00Z", reason: "nagroda w konkursie" });
    expect(response.status).toBe(200);
    const query = mocks.queries.find((q) => q.text.includes("admin_set_premium"))!;
    expect(query.values).toEqual([targetId, "2027-01-31T23:00:00Z", "nagroda w konkursie", adminId]);
    expect(mocks.queries.some((q) => /INSERT INTO app_private\.user_entitlements|UPDATE app_private\.user_entitlements/.test(q.text))).toBe(false);
  });
  it("revokes Premium through the audited function", async () => {
    responder = (text) => text.includes("admin_revoke_premium") ? [{ plan: "free", valid_until: null, revoked: 1 }] : [];
    const response = await call("PATCH", `/admin/users/${targetId}/entitlement`, { plan: "free", reason: "koniec współpracy" });
    expect(response.status).toBe(200);
    expect(mocks.queries.some((q) => q.text.includes("admin_revoke_premium"))).toBe(true);
  });
  it("keeps the legacy premium role in step through the grant functions", async () => {
    responder = (text) => text.includes("UPDATE app_private.user_profiles")
      ? [{ auth_user_id: targetId, role: "premium", status: "active" }] : [];
    expect((await call("PATCH", `/admin/users/${targetId}`, { role: "premium" })).status).toBe(200);
    expect(mocks.queries.some((q) => q.text.includes("admin_set_premium"))).toBe(true);
  });
});

describe("Owltips phase 1", () => {
  it("refuses the tip history without a valid session; the community ranking is open and has no account ids (25.12.2026)", async () => {
    responder = (text) => text.includes("tip_vote_ranking") ? [{ auth_user_id: adminId, display_name: "Ala", hits: 3, votes: 4, accuracy: 0.75, avatar: null }] : [];
    const ask = (path: string) => userApi.fetch(new Request("https://api.example" + path, { headers: { Origin: origin } }), env());
    expect((await ask("/history?limit=10")).status).toBe(401); expect(mocks.queries.some((q) => q.text.includes("published_tip_history"))).toBe(false);
    const ranking = await ask("/community/ranking?period=all"), text = await ranking.text();
    expect(ranking.status).toBe(200); expect(JSON.parse(text).ranking[0]).toMatchObject({ display_name: "Ala", hits: 3, is_me: false }); expect(text).not.toContain(adminId);
  });
  it("tip statistics are public totals only, cached for guests", async () => {
    responder = (text) => text.includes("FROM public.published_tip_history") ? [{ sport: "tennis", market: "TENNIS_MATCH_WINNER", result: "lost", status: "settled", publication_odds: "2.10", at: "2026-12-20T10:00:00Z" }] : [];
    const files = new Map<string, string>(), bucket = { get: async (k: string) => files.has(k) ? { text: async () => files.get(k)! } : null, put: async (k: string, v: string) => { files.set(k, v); } };
    const ask = () => userApi.fetch(new Request("https://api.example/tip-statistics", { headers: { Origin: origin } }), { ...env(), PUBLIC_SNAPSHOTS: bucket } as any);
    expect((await (await ask()).json() as any).total).toMatchObject({ won: 0, lost: 1, profit_units: -1 }); const n = mocks.queries.length;
    expect((await ask()).status).toBe(200); expect(mocks.queries.length).toBe(n);
    for (const [k, v] of files) files.set(k, JSON.stringify({ ...JSON.parse(v), at: 0 })); responder = () => { throw new Error("neon"); };
    expect((await (await ask()).json() as any).total.lost).toBe(1);
  });
  it("serves the tip history to signed-in users, from the history view only", async () => {
    responder = (text) => text.includes("FROM public.published_tip_history") ? [{ id: tipId, result: "lost", status: "settled", publication_odds: 1.9 }] : [];
    const response = await call("GET", "/history?limit=10");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, max-age=60");
    const body = await response.json() as any;
    expect(body.tips[0].result).toBe("lost");
    expect(mocks.queries.every((q) => !q.text.includes("public.published_tips "))).toBe(true);
  });
  it("summarises the history for signed-in users", async () => {
    responder = (text) => text.includes("FROM public.published_tip_history") ? [
      { result: "won", status: "settled", publication_odds: 2 }, { result: "lost", status: "settled", publication_odds: 2 }] : [];
    const response = await call("GET", "/history/stats");
    expect(await response.json()).toMatchObject({ counts: { won: 1, lost: 1 }, hit_rate: 0.5, profit_units: 0 });
  });
  it("answers the uptime probe without waking the database", async () => {
    const before = mocks.queries.length;
    const response = await userApi.fetch(new Request("https://api.example/history/stats", { headers: { "user-agent": "synthetic-monitoring-agent/v0.73.0 (linux amd64)" } }), env());
    expect(response.status).toBe(200);
    expect(mocks.queries.length).toBe(before);
  });
  it("refuses Strategic Value and (until enabled) Value tips", async () => {
    expect((await call("POST", "/admin/tips", { tip_type: "strategic_value" })).status).toBe(422);
    expect((await call("POST", "/admin/tips", { tip_type: "value" })).status).toBe(422);
  });
  it("turns an incomplete publication snapshot into 422", async () => {
    responder = (text) => {
      if (text.includes("SET status='published'")) throw Object.assign(new Error("snapshot"), { code: "23514" });
      return [];
    };
    const response = await call("POST", `/admin/tips/${tipId}/publish`);
    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({ error: "tip_snapshot_incomplete" });
  });
  it("requires a void reason exactly when the result is void", async () => {
    expect((await call("POST", `/admin/tips/${tipId}/settlement`, { result: "void", source: "official" })).status).toBe(400);
    expect((await call("POST", `/admin/tips/${tipId}/settlement`, { result: "won", source: "official", void_reason: "retirement" })).status).toBe(400);
  });
});

describe("nicknames (21.12.2026)", () => {
  // Pseudonim ustawiany raz: testy zmiany działają na profilu bez pseudonimu.
  const withoutNick = () => { profile.display_name = null as any; };
  afterEach(() => { profile.display_name = "A"; });
  it("accepts only letters A–Z and digits, 3–24 characters", async () => {
    withoutNick();
    expect((await call("PATCH", "/me", { display_name: "ab" })).status).toBe(400);
    expect((await call("PATCH", "/me", { display_name: "sowa z lasu" })).status).toBe(400);
    for (const bad of ["Sówka", "sowa_1", "sowa.1", "sowa-1", "sowa,1", "x".repeat(25)]) expect((await call("PATCH", "/me", { display_name: bad })).status).toBe(400);
  });
  it("maps a taken nickname to 409", async () => {
    withoutNick();
    responder = (text) => {
      if (text.includes("update_user_display_name")) throw Object.assign(new Error("dup"), { code: "23505" });
      return [];
    };
    const response = await call("PATCH", "/me", { display_name: "Sowka1" });
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ error: "nickname_taken" });
  });
  it("never lets a nickname be changed once set", async () => {
    const response = await call("PATCH", "/me", { display_name: "InnaSowa" });
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ error: "nickname_locked" });
    expect(mocks.queries.some((q) => q.text.includes("update_user_display_name"))).toBe(false);
  });
  it("answers nickname availability without sign-in, as yes or no only", async () => {
    responder = (text) => text.includes("nickname_available") ? [{ available: false }] : [];
    const response = await userApi.fetch(new Request("https://api.example/nickname-available?name=sowa", { headers: { Origin: origin } }), env());
    expect(await response.json()).toEqual({ available: false });
    const invalid = await userApi.fetch(new Request("https://api.example/nickname-available?name=a b", { headers: { Origin: origin } }), env());
    expect(await invalid.json()).toMatchObject({ available: false, reason: "invalid" });
  });
});

describe("manual tips only before the match starts (23.12.2026)", () => {
  const eventId = "00000000-0000-4000-8000-0000000000e1";
  const body = { event_id: eventId, source_model_family: "manual", tip_type: "standard", market_key: "match_winner",
    selection_key: "player_a", access_tier: "free", idempotency_key: "k-1" };
  it("rejects a tip on a started match", async () => {
    responder = (text) => text.includes("scheduled_at > now()) AS upcoming") ? [{ upcoming: false }] : [];
    const r = await call("POST", "/admin/tips", body);
    expect(r.status).toBe(409);
    expect(((await r.json()) as any).error).toBe("match_started");
    expect(mocks.queries.some((q) => q.text.includes("INSERT INTO public.published_tips"))).toBe(false);
  });
  it("rejects an unknown match", async () => {
    responder = () => [];
    expect((await call("POST", "/admin/tips", body)).status).toBe(404);
  });
  it("event list for manual tips contains only upcoming matches", async () => {
    responder = () => [];
    await call("GET", "/admin/tips/events?q=ab");
    const q = mocks.queries.find((x) => x.text.includes("AS event_id,e.scheduled_at"))!;
    expect(q.text).toContain("e.scheduled_at > now()");
  });
});

describe("sekcje Premium (25.12.2026)", () => {
  const future = new Date(Date.now() + 3600_000).toISOString();
  const as = async (role: string, plan: string | null, until: string | null, method: string, path: string) => {
    profile.role = role;
    try {
      responder = (text) => text.includes("FROM app_private.user_entitlements") ? (plan ? [{ plan, valid_until: until }] : []) : text.includes("published_tip_reactions") ? [{ votes_up: 1, votes_down: 0 }] : text.includes("SELECT p.id FROM public.published_tips") ? [{ id: tipId }] : [];
      return await call(method, path, method === "PUT" ? { vote: "up" } : undefined);
    } finally { profile.role = "admin"; }
  };
  const closed = [["PUT", `/tips/${tipId}/vote`], ["GET", "/market-moves"], ["GET", "/strategy-picks"], ["GET", "/history"]] as const;
  it("konto Free i wygasłe Premium dostają odmowę, zanim serwer sięgnie po dane", async () => {
    for (const [method, path] of closed) for (const [plan, until] of [[null, null], ["premium", "2026-01-01T00:00:00Z"]] as const) {
      mocks.queries.length = 0;
      const r = await as("user", plan, until, method, path);
      expect([path, r.status, ((await r.json()) as any).error]).toEqual([path, 403, "premium_only"]);
      expect(mocks.queries.some((q) => /published_tip|tip_vote/.test(q.text))).toBe(false);
    }
  });
  it("bez sesji: 401 także w Value Bets i Dropping odds", async () => {
    for (const path of ["/tips", "/dropping-odds", "/market-moves", "/value", "/strategy-picks", "/history"])
      expect([path, (await userApi.fetch(new Request("https://api.example" + path, { headers: { Origin: origin } }), env())).status]).toEqual([path, 401]);
  });
  it("Free: tylko typy społeczności, bez szczegółów; Premium: wszystko (28.12.2026, 17:11)", async () => {
    const snap = { odds: 1.9, odds_source: "sts", selection_label: "Arsenal wygra", source: "community", vote_item: "late|x", books: [{ provider: "sts", current: 1.9 }, { provider: "TajnyBuk", current: 1.8 }], statistics: { tajne: "TajnaStat" }, model_event: { rows: ["TajnyModel"] } };
    const row = { id: tipId, match_id: targetId, sport: "football", market_key: "FOOTBALL_1X2", selection_key: "home", player_a: "Arsenal", player_b: "Chelsea", analysis_text: "TajnaAnaliza", publication_snapshot: snap, votes_up: 11, votes_down: 1, my_vote: "up" };
    const ask = async (plan: string | null) => { profile.role = "user"; mocks.queries.length = 0; try { responder = (text) => text.includes("FROM app_private.user_entitlements") ? (plan ? [{ plan, valid_until: future }] : []) : text.includes("WITH top_voters") ? [row] : text.includes("community_tip_history") ? [{ status: "settled", result: "won", publication_odds: 2 }] : text.includes("community_config") ? [{ min_votes: 7 }] : [];
      return await (await call("GET", "/tips")).text(); } finally { profile.role = "admin"; } };
    const text = await ask(null), d = JSON.parse(text); expect(text).not.toMatch(/Tajn/); expect(d.tips[0]).toMatchObject({ community: true, locked: true, statistics_available: false, votes_up: 11, my_vote: "up", market_odds: null, reference_odds: 1.9 }); expect(text).not.toMatch(/"sts"/);
    expect(d.community).toEqual({ min_votes: 7, min_share: 80, won: 1, lost: 0, void: 0, hit_rate: 1, profit_units: 1 });
    const q = mocks.queries.find((x) => x.text.includes("WITH top_voters"))!; expect(q.text).toMatch(/OR p\.publication_snapshot->>'source'='community'/); expect(q.text).not.toContain("access_tier='free'");
    const full = await ask("premium"); expect(full).toMatch(/TajnaAnaliza/); expect(full).toMatch(/TajnaStat/); expect(JSON.parse(full).tips[0].locked).toBeUndefined();
  });
  it("wejście spoza Polski: żadnego bukmachera; najwyższy kurs bez nazwy w każdym kraju (31.12.2026, 17:23)", async () => {
    const row = { id: tipId, match_id: targetId, sport: "football", market_key: "FOOTBALL_1X2", selection_key: "home", player_a: "Arsenal", player_b: "Chelsea", analysis_text: "Arsenal jest w formie. Kurs w Superbet spadł.", published_at: future, publication_snapshot: { odds: 1.9, odds_source: "sts", books: [{ provider: "betfan", current: 2.1 }, { provider: "sts", current: 1.9 }] }, votes_up: 1, votes_down: 1 };
    const mine = { item: "edge|x", event_start: future, snapshot: { provider: "sts", odds: 2 } };
    responder = (text) => text.includes("FROM app_private.user_entitlements") ? [{ plan: "premium", valid_until: null }] : text.includes("WITH top_voters") ? [row] : text.includes("FROM app_private.odds_votes") ? [mine] : text.includes("published_tip_history") ? [{ ...row, odds_source: "sts" }] : text.includes("community_config") ? [{ min_votes: 7 }] : [];
    try {
      profile.role = "user";
      for (country of ["US", "DE", "IT", "T1", null]) for (const path of ["/tips", "/odds-votes", "/history", "/dropping-odds", "/market-moves", "/value"]) {
        const r = await call("GET", path), text = await r.text(); expect([path, r.status]).toEqual([path, /^\/(?:dropping-odds|value)$/.test(path) ? 503 : 200]); expect([path, text]).toEqual([path, expect.not.stringMatching(/"sts"|betfan|superbet/i)]);
        if (path === "/tips") expect(JSON.parse(text).tips[0]).toMatchObject({ analysis: "Arsenal jest w formie.", market_odds: null, reference_odds: 2.1 });
      }
      profile.role = "admin"; // admin bez ograniczeń w każdym kraju, także bez naszych bukmacherów (właściciel, 31.12.2026, 18:06)
      for (country of ["PL", "US", null]) { const own = await (await call("GET", "/tips")).text(); expect(own).toMatch(/betfan/); expect(own).not.toContain("reference_odds"); }
    } finally { country = "PL"; profile.role = "admin"; }
  });
  it("Premium widzi typy i głosuje", async () => {
    expect((await as("user", "premium", future, "GET", "/tips")).status).toBe(200);
    expect((await as("user", "premium", future, "PUT", `/tips/${tipId}/vote`)).status).toBe(200);
  });
});

describe("Dashboard (28.12.2026)", () => {
  const rows = [{ side: "ours", day: "2026-12-27", won: 4, lost: 1, void: 0 }, { side: "theirs", day: "2026-12-27", won: 1, lost: 1, void: 1 }, { side: "ours", day: "2026-12-26", won: 1, lost: 3, void: 0 }], days = { ours: { "2026-12-27": [4, 1, 0], "2026-12-26": [1, 3, 0] }, theirs: { "2026-12-27": [1, 1, 1] } };
  let later = false;
  const ask = async (plan: string | null, path = "/dashboard?tz=Europe/Warsaw") => { profile.role = "user"; mocks.queries.length = 0;
    try { responder = (text) => text.includes("user_entitlements") ? (plan ? [{ plan, valid_until: new Date(Date.now() + 3600_000).toISOString() }] : []) : text.includes("vote_results") ? [{ vote: "down", start_at: "2020-05-01T12:00:00Z", result: "lost" }, { vote: "up", start_at: "2020-05-02T12:00:00Z", result: "lost" }, { vote: "up", start_at: new Date(Date.now() + 864e5).toISOString(), result: null }] : text.includes("SELECT DISTINCT to_char") ? [{ key: "2026-12" }, { key: "2026-11" }] : text.includes("LEFT JOIN app_private.published_tip_reactions") ? [{ id: "z", today: false, up: 9, down: 0, scheduled_at: "2026-12-29T18:00:00Z", result: null }, { id: tipId, today: !later, up: 4, down: 1, scheduled_at: "2026-12-28T18:00:00Z", result: null }] : text.includes("SELECT side") ? rows : []; return await call("GET", path); } finally { profile.role = "admin"; } };
  it("Free: same liczby, bez typu dnia i bez nazw", async () => { const r = await ask(null), text = await r.text(), d = JSON.parse(text); expect(r.status).toBe(200); expect(d).toMatchObject({ premium: false, tip: null, calendar: { key: "2026-12", ...days } }); expect(text).not.toMatch(/0000000000aa/); expect(mocks.queries.some((q) => q.text.includes("published_tip_reactions"))).toBe(false); });
  it("Premium: typ dnia i ten sam kalendarz", async () => { const d = (await (await ask("premium")).json()) as any; expect(d.tip).toEqual({ id: tipId, score: 3, up: 4, down: 1, result: null }); expect(d.calendar).toEqual({ key: "2026-12", ...days }); });
  it("moje statystyki i miesiąc dla każdego konta (28.12.2026, 12:05)", async () => {
    const free = (await (await ask(null)).json()) as any, d = (await (await ask("premium")).json()) as any; expect(free.mine).toEqual(d.mine); expect(free.months).toEqual(["2026-12", "2026-11"]); const q = mocks.queries.find((x) => x.text.includes("SELECT side"))!.text; expect(q).toContain("public.published_tip_history"); expect(q).toContain("public.community_tip_history"); expect(q).toContain("status='settled'");
    expect(d.mine).toEqual({ votes: 2, hits: 1, waiting: 1, unsettled: 0, days: { "2020-05-01": [1, 0], "2020-05-02": [0, 1] }, sports: {} });
    const m = await (await ask(null, "/dashboard?tz=Europe/Warsaw&month=2026-11")).text(); expect(JSON.parse(m)).toEqual({ calendar: { key: "2026-11", ...days } });
    expect((await ask(null, "/dashboard?tz=Europe/Warsaw&month=2026-13")).status).toBe(400);
  });
  it("bez typu na dziś: najlepiej oceniany z najbliższych", async () => { later = true; try { expect(((await (await ask("premium")).json()) as any).tip.id).toBe("z"); } finally { later = false; } });
  it("nie czyta tabel, do których konto bazy User API nie ma dostępu (28.12.2026: „permission denied” na żywo)", async () => { expect((await ask("premium")).status).toBe(200); expect(mocks.queries.map((q) => q.text).join(" ")).not.toMatch(/published_tip_settlements|football_|nba_matches|nhl_matches|cs2_matches|us_results/); });
  it("zła strefa i brak sesji", async () => { expect((await ask(null, "/dashboard?tz=auto")).status).toBe(400); expect((await ask(null, "/dashboard?tz=Zły")).status).toBe(400); expect((await userApi.fetch(new Request("https://api.example/dashboard", { headers: { Origin: origin } }), env())).status).toBe(401); });
});

describe("kciuk nie wysyła niczego innym użytkownikom (28.12.2026)", () => {
  it("bez powiadomienia o głosie", async () => {
    const notify = vi.fn(async () => ({ ok: true })); responder = (text) => text.includes("SELECT p.id FROM public.published_tips") ? [{ id: tipId }] : [{ votes_up: 1, votes_down: 0 }];
    const r = await userApi.fetch(new Request(`https://api.example/tips/${tipId}/vote`, { method: "PUT", headers: { Authorization: "Bearer t", Origin: origin, "content-type": "application/json" }, body: JSON.stringify({ vote: "up" }) }), { ...env(), CHAT_ADMIN: { notify, purgeUser: vi.fn() } } as any);
    expect(r.status).toBe(200); expect(notify).not.toHaveBeenCalled();
  });
});

describe("rankingi i tabele", () => {
  const ask = (q: string) => { const get = vi.fn(async (k: string) => k === "standings/nba.json" ? { text: async () => '{"id":"nba"}' } : null);
    return userApi.fetch(new Request("https://api.example/standings" + q, { headers: { Origin: origin } }), { ...env(), PUBLIC_SNAPSHOTS: { get } } as any).then(async (r) => [r.status, get.mock.calls.flat(), await r.json()] as const); };
  it("podaje plik bez logowania, a nazwy spoza wzorca nie sięgają do magazynu", async () => {
    expect((await ask("?id=nba")).slice(0, 3)).toEqual([200, ["standings/nba.json"], { id: "nba" }]);
    expect((await ask("?id=brak"))[0]).toBe(404);
    const bad = await ask("?id=../dashboard/latest/predictions"); expect(bad[0]).toBe(400); expect(bad[1]).toEqual([]);
  });
});
