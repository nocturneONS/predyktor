import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ neon: vi.fn() }));
vi.mock("@neondatabase/serverless", () => ({ neon: mocks.neon }));
import userApi from "./index";
import { compare, prepare, tennisModelSummary, type TennisModelRow } from "./tennis-model-admin";

const NOW = Date.parse("2027-01-05T12:00:00Z");
const row = (id: string, over: Partial<TennisModelRow> = {}): TennisModelRow => ({ id, tour: "ATP", tournament: "Brisbane", start_at: "2027-01-04T10:00:00Z", player_a: "A", player_b: "B", surface: "Hard",
  predicted_at: "2027-01-03T10:00:00Z", simple: 0.6, v1: 0.5, v2: null, open: 0.6, quotes: [{ provider: "sts", a: 1.9, b: 1.9 }], status: "settled", result_type: "regular", winner_side: "A", ...over });

describe("model tenisa w panelu admina", () => {
  it("liczy medianę kursów bez marży i różnicę", () => {
    const r = prepare(row("1", { quotes: [{ provider: "sts", a: 1.9, b: 1.9 }, { provider: "lvbet", a: 1.5, b: 2.6 }, { provider: "betclic", a: 1.9, b: 1.9 }] }));
    expect(r).toMatchObject({ books: 3, diff_pp: 10, won_a: true }); expect(r.market).toBeCloseTo(0.5, 5);
    expect(prepare(row("2", { quotes: null }))).toMatchObject({ market: null, diff_pp: null });
  });
  it("porównuje modele tylko na wspólnych meczach; krecz nie liczy się do trafień", () => {
    const rows = [row("1"), row("2", { winner_side: "B", v2: 0.55 }), row("3", { result_type: "retirement" }), row("4", { quotes: null })].map(prepare);
    const all = compare(rows, ["simple", "v1"]);
    expect(all).toMatchObject({ matches: 3, settled: 2 });
    expect(all.lines.map((l) => [l.name, l.gap_pp, l.hit_pct])).toEqual([["simple", 10, 50], ["v1", 0, 50], ["market", null, 50]]);
    expect(compare(rows, ["simple", "v1", "v2"])).toMatchObject({ matches: 1, settled: 1 });
  });
  it("anomalie liczy od strony zawodnika, którego model ceni wyżej", () => {
    const d = tennisModelSummary([row("1", { simple: 0.38, winner_side: "B" }), row("2", { simple: 0.62, winner_side: "B" }), row("3", { start_at: "2027-01-06T10:00:00Z", status: "pending", result_type: null, winner_side: null })], NOW);
    expect(d.anomalies[1]).toEqual({ from: 10, to: 20, n: 2, model_pct: 62, market_pct: 50, won_pct: 50 });
    expect(d.anomalies[0]).toMatchObject({ n: 0, won_pct: null });
    expect(d.upcoming.map((r) => r.id)).toEqual(["3"]); expect(d.settled).toHaveLength(2); expect(d.upcoming[0]).not.toHaveProperty("quotes");
  });
  let role = "admin", ready = true;
  beforeEach(() => {
    mocks.neon.mockReset();
    mocks.neon.mockImplementation(() => async (s: TemplateStringsArray) => {
      const text = s.join("?");
      if (text.includes("sync_user_profile")) return [{ auth_user_id: "00000000-0000-4000-8000-000000000001", email: "a@x.invalid", display_name: "A1", role, status: "active" }];
      if (text.includes("to_regclass('public.tennis_simple_predictions')")) return [{ ready }];
      return text.includes("tennis_simple_predictions") ? [row("1")] : [];
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ id: "00000000-0000-4000-8000-000000000001", email: "a@x.invalid" }), { status: 200 })));
  });
  const call = () => userApi.fetch(new Request("https://api.example/admin/tennis-model", { headers: { Authorization: "Bearer t", Origin: "https://owltips.app" } }),
    { NEON_DATABASE_URL: "postgres://u", NEON_ADMIN_DATABASE_URL: "postgres://a", SUPABASE_URL: "https://auth.example.invalid", SUPABASE_PUBLISHABLE_KEY: "k", ALLOWED_ORIGINS: "https://owltips.app", DEPLOYMENT_ENV: "production" } as any);
  it("tylko dla admina; przed migracją mówi, że nie jest gotowe", async () => {
    role = "admin"; ready = true; const ok = await call(); expect(ok.status).toBe(200); expect(((await ok.json()) as any).all.settled).toBe(1);
    ready = false; expect(await (await call()).json()).toMatchObject({ ready: false });
    role = "user"; expect((await call()).status).toBe(403);
  });
});
