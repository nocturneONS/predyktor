import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ neon: vi.fn() }));
vi.mock("@neondatabase/serverless", () => ({ neon: mocks.neon }));
import userApi from "./index";

const adminId = "00000000-0000-4000-8000-000000000001";
const ev = "00000000-0000-4000-8000-0000000000e1";
const origin = "https://owltips.app";
let role = "admin";
const row = { key: "k", event_id: ev, event_start: Date.parse("2026-12-20T10:00:00Z"), home_player: "A", away_player: "B", tournament: "T", tour: "ATP",
  market: "TENNIS_MATCH_WINNER", line: null, selection: "player_a", provider: "sts", signal_type: "stale_bookmaker",
  first_seen: 0, odds_first: 2.2, fair_first: 0.5, ev_first: 10, last_seen: 0, ev_max: 10, seen_count: 2, close_odds: 2.0, close_fair: 0.52, close_at: 0, close_refs: 4 };
const alerts = { valueTrackRows: vi.fn(async () => ({ ok: true, rows: [row] })) };

beforeEach(() => {
  mocks.neon.mockReset();
  mocks.neon.mockImplementation(() => async (strings: TemplateStringsArray) => {
    const text = strings.join("?");
    if (text.includes("sync_user_profile")) return [{ auth_user_id: adminId, email: "a@x.invalid", display_name: "A1", role, status: "active" }];
    if (text.includes("FROM public.tennis_events")) return [{ id: ev, status: "finished", result: { result_type: "regular", winner_side: "A" } }];
    return [];
  });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ id: adminId, email: "a@x.invalid" }), { status: 200 })));
});
const call = () => userApi.fetch(new Request("https://api.example/admin/value-tracking?days=30", { headers: { Authorization: "Bearer t", Origin: origin } }),
  { NEON_DATABASE_URL: "postgres://u", NEON_ADMIN_DATABASE_URL: "postgres://a", SUPABASE_URL: "https://auth.example.invalid", SUPABASE_PUBLISHABLE_KEY: "k", ALLOWED_ORIGINS: origin, DEPLOYMENT_ENV: "production", ALERTS: alerts } as any);

describe("GET /admin/value-tracking", () => {
  it("rozlicza sygnał z wyniku w Neon i liczy CLV", async () => {
    const r = await call();
    expect(r.status).toBe(200);
    const d = await r.json() as any;
    expect(d.total).toMatchObject({ signals: 1, settled: 1, won: 1, roi_pct: 120 });
    expect(d.items[0]).toMatchObject({ outcome: "won", clv_pct: 14.4 });
    expect(d.by_type[0].key).toBe("stale_bookmaker");
  });
  it("tylko dla admina", async () => {
    role = "user";
    expect((await call()).status).toBe(403);
    role = "admin";
  });
});
