import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ neon: vi.fn() }));
vi.mock("@neondatabase/serverless", () => ({ neon: mocks.neon }));
import userApi from "./index";
import { differenceReport, footballSummary, mergeBooks, won, type FootballRow } from "./football-admin";

const NOW = Date.parse("2026-12-26T12:00:00Z");
const row = (id: string, start: string, over: Partial<FootballRow> = {}): FootballRow => ({ id, provider: "superbet", league: "E0", start_at: start, home: "A", away: "B", home_team: "A" + id, away_team: "B" + id, model: "v1", predicted_at: "2026-12-25T00:00:00Z",
  p_home: 0.6, p_away: 0.2, p_over25: 0.4, p_under25: 0.6, p_btts_yes: 0.52, p_btts_no: 0.48, hg: null, ag: null, odds: { home: { price: 1.8, open: 1.9, active: true } }, signals: null, ...over });

describe("piłka w panelu admina", () => {
  it("rozlicza typy; remis to przegrany typ na drużynę", () => {
    expect(["home", "away", "over25", "under25", "btts_yes", "btts_no"].map((k) => won(k, 1, 1))).toEqual([false, false, false, true, true, false]);
    expect([won("over25", 2, 1), won("under25", 2, 0), won("away", 0, 1)]).toEqual([true, true, true]);
    expect(() => won("draw", 1, 1)).toThrow();
  });
  it("liczy skuteczność według pewności i wynik sygnałów po kursie z chwili wykrycia", () => {
    const signals = [{ type: "market_against_model", pick: "away", price: 3, detail: {}, first_seen: "2026-12-24T00:00:00Z" }];
    const d = footballSummary([row("1", "2026-12-25T15:00:00Z", { hg: 0, ag: 1, signals }), row("2", "2026-12-25T15:00:00Z", { hg: 2, ag: 0 }), row("3", "2026-12-26T15:00:00Z"), row("4", "2026-12-26T11:00:00Z", { signals })], NOW);
    expect(d.upcoming.map((r) => r.id)).toEqual(["3"]); expect(d.waiting).toBe(1); expect(d.settled).toHaveLength(2);
    expect(d.accuracy.find((a) => a.market === "1x2" && a.min_pct === 60)).toMatchObject({ n: 2, hit_pct: 50, expected_pct: 60 });
    expect(d.accuracy.find((a) => a.market === "btts" && a.min_pct === 55)).toMatchObject({ n: 0, hit_pct: null });
    expect(d.signals).toEqual([{ type: "market_against_model", n: 2, settled: 1, won: 1, profit_units: 2, roi_pct: 200 }]);
  });
  it("łączy ten sam mecz u bukmacherów i wybiera najlepszy aktywny kurs", () => {
    const same = { home_team: "Bolton", away_team: "Burnley" }; const at = "2026-12-26T15:00:00Z";
    const o = (price: number, active = true) => ({ home: { price, open: price, active } });
    const r = mergeBooks([row("1", at, { ...same, odds: o(2.2) }), row("2", at, { ...same, provider: "sts", odds: o(2.25), signals: [{ type: "odds_drop", pick: "over25", price: 1.8, detail: {}, first_seen: at }] }), row("3", at, { ...same, provider: "lvbet", odds: o(2.4, false) }), row("4", "2027-02-26T15:00:00Z", same)]);
    expect(r).toHaveLength(2); expect(r[0]).toMatchObject({ provider: "superbet", providers: ["superbet", "sts"], odds: { home: { price: 2.25, provider: "sts" } }, signals: [{ provider: "sts" }] });
    expect(footballSummary([row("1", "2026-12-25T15:00:00Z", { ...same, hg: 1, ag: 0 }), row("2", "2026-12-25T15:00:00Z", { ...same, provider: "sts", hg: 1, ag: 0 })], NOW).accuracy[0].n).toBe(1);
  });
  it("rozlicza rozbieżności: model wyżej i bukmacher wyżej osobno", () => {
    const o = (price: number) => ({ price, open: price, active: false });
    const r = differenceReport([row("1", "2026-12-20T15:00:00Z", { p_home: 0.65, p_away: 0.15, odds: { home: o(2.2), draw: o(3.5), away: o(3.4) }, hg: 0, ag: 1 }), row("2", "2026-12-20T15:00:00Z", { p_home: 0.5, p_away: 0.2, odds: { home: o(1.3), draw: o(5.5), away: o(11) }, hg: 2, ag: 0 })]);
    expect(r.filter((x) => x.n).map((x) => [x.sign, x.from, x.n, x.hit_pct])).toEqual([["plus", 10, 1, 0], ["minus", 10, 1, 100]]);
  });
  let role = "admin";
  beforeEach(() => {
    mocks.neon.mockReset();
    mocks.neon.mockImplementation(() => async (s: TemplateStringsArray) => {
      const text = s.join("?");
      if (text.includes("sync_user_profile")) return [{ auth_user_id: "00000000-0000-4000-8000-000000000001", email: "a@x.invalid", display_name: "A1", role, status: "active" }];
      return text.includes("football_predictions") ? [row("3", "2099-12-26T15:00:00Z")] : [];
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ id: "00000000-0000-4000-8000-000000000001", email: "a@x.invalid" }), { status: 200 })));
  });
  const call = () => userApi.fetch(new Request("https://api.example/admin/football", { headers: { Authorization: "Bearer t", Origin: "https://owltips.app" } }),
    { NEON_DATABASE_URL: "postgres://u", NEON_ADMIN_DATABASE_URL: "postgres://a", SUPABASE_URL: "https://auth.example.invalid", SUPABASE_PUBLISHABLE_KEY: "k", ALLOWED_ORIGINS: "https://owltips.app", DEPLOYMENT_ENV: "production" } as any);
  it("tylko dla admina", async () => {
    role = "admin"; const ok = await call(); expect(ok.status).toBe(200); expect(((await ok.json()) as any).upcoming).toHaveLength(1);
    role = "user"; expect((await call()).status).toBe(403);
  });
});
