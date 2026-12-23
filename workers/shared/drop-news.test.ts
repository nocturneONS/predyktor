import { describe, expect, it } from "vitest";
import { dropNews } from "./drop-news";

const now = Date.now(), start = new Date(now + 5 * 3600e3).toISOString();
const ev = (price: number, more: Record<string, unknown> = {}) => ({ sport: "nba", event_start: start, home_player: "Boston", away_player: "Miami", drops: [{ market: { canonical_market_id: "NBA_WINNER", canonical_line: null }, selection: "home", bookmakers: [{ provider: "sts", opening_odds: 2.2, current_odds: price }, { provider: "lvbet", opening_odds: 2.1, current_odds: 1.98 }] }], ...more });
describe("powiadomienia o spadkach", () => {
  it("pierwsza partia tylko zapamiętuje kursy", () => { const r = dropNews([ev(2)], null, now); expect(r.items).toEqual([]); expect(Object.values(r.state)[0]).toEqual({ sts: 2, lvbet: 1.98 }); });
  it("podaje spadek od poprzedniej partii u tego samego bukmachera", () => {
    const { state } = dropNews([ev(2)], null, now);
    expect(dropNews([ev(1.8)], state, now).items).toMatchObject([{ provider: "sts", from: 2, to: 1.8, pct: 10, since: "previous" }]);
    expect(dropNews([ev(1.95)], state, now).items).toEqual([]);
    expect(dropNews([ev(2.1)], state, now).items).toEqual([]);
  });
  it("nowy zakład w Dropping odds liczy od otwarcia, a mecz po starcie pomija", () => {
    expect(dropNews([ev(2)], {}, now).items).toMatchObject([{ provider: "sts", from: 2.2, to: 2, since: "opening" }]);
    expect(dropNews([ev(2, { event_start: new Date(now - 1).toISOString() })], {}, now)).toEqual({ items: [], state: {} });
  });
});
