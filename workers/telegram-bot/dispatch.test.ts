import { beforeEach, describe, expect, it, vi } from "vitest";

const drop = { event_id: "e1", event_start: "2026-12-27T15:00:00Z", home_player: "Iga", away_player: "Coco", tournament_name: "WTA",
  drops: [{ market: { canonical_market_id: "TENNIS_MATCH_WINNER", canonical_line: null }, selection: "player_a", bookmaker_count: 3, best_drop: { provider: "sts", opening_odds: 2, current_odds: 1.8, drop_pct: 10 } }] };
vi.mock("../shared/market-value", () => ({ readMarketValueFromSnapshots: async () => ({ ok: true, events: [] }) }));
vi.mock("../shared/dropping-odds", () => ({ readDroppingOddsFromSnapshots: async () => ({ ok: true, events: [drop] }) }));
vi.mock("./value-track", () => ({ trackValue: async () => ({ ok: true }), trackRows: async () => [] }));
import { AlertsRpc } from "./index";

const sub = (id: string) => ({ auth_user_id: id, chat_id: "chat-" + id, plan: "premium", is_owner: 0, active: 1, linked_at: 1,
  prefs: JSON.stringify({ quiet: { enabled: false }, move: { enabled: true }, news: { enabled: true } }) });
const DB = { batch: async () => [], prepare: (q: string) => { const st: any = { bind: () => st, run: async () => ({}), first: async () => null,
  all: async () => ({ results: q.includes("FROM subscriptions") ? [sub("ma"), sub("wygaslo")] : [] }) }; return st; } };
const sent: string[] = [];
beforeEach(() => {
  sent.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (u: string, o: any) => { if (String(u).endsWith("/sendMessage")) sent.push(JSON.parse(o.body).chat_id); return new Response(JSON.stringify({ ok: true })); }));
});
const run = (premiumUsers: any) => (new (AlertsRpc as any)({}, { DB, TELEGRAM_BOT_TOKEN: "1:a", BOT_USERNAME: "b", WEBHOOK_URL: "https://x.invalid", ACCESS: premiumUsers && { premiumUsers } }) as AlertsRpc).dispatch();

describe("wysyłka alertów", () => {
  it("wysyła tylko temu, kto ma Premium teraz, mimo planu zapisanego przy połączeniu", async () => {
    const ask = vi.fn(async () => ({ ok: true, ids: ["ma"] }));
    expect(await run(ask)).toMatchObject({ ok: true, subscribers: 2, no_premium: 1, dropping_sent: 1 });
    expect(ask).toHaveBeenCalledWith(["ma", "wygaslo"]); expect(sent).toEqual(["chat-ma"]);
  });
  it("gdy nie da się sprawdzić planu, nie wysyła nic", async () => {
    for (const ask of [async () => ({ ok: false, ids: [] }), async () => { throw new Error("down"); }, null]) expect(await run(ask)).toMatchObject({ ok: false, error: "access_unavailable" });
    expect(sent).toEqual([]);
  });
});
