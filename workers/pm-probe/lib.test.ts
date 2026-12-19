import { describe, expect, it } from "vitest";
import { addStats, dedupe, isKalshiTennis, kalshiTrade, pickRound, polymarketTrade, tennisTagIds } from "./lib";

describe("pm-probe lib", () => {
  it("never keeps wallet or profile fields from Polymarket trades", () => {
    const t = polymarketTrade({ proxyWallet: "0xabc", name: "x", pseudonym: "y", profileImage: "z", side: "BUY", asset: "1", conditionId: "0xc", size: 100, price: 0.6, timestamp: 1766100000, outcome: "Moreno", transactionHash: "0xt" }, 1766100005000)!;
    const s = JSON.stringify(t);
    expect(s).not.toContain("0xabc");
    expect(s).not.toContain("pseudonym");
    expect(t.notional).toBe(60);
    expect(t.event_ts_ms).toBe(1766100000000);
    expect(t.side_quality).toBe("approximate");
  });

  it("accepts snake_case v2 trades and drops proxy_wallet", () => {
    const t = polymarketTrade({ proxy_wallet: "0xdef", condition_id: "0xc", asset_id: "9", side: "SELL", size: "20", price: "0.4", timestamp: 1766100000, transaction_hash: "0xh" }, 1766100002000)!;
    expect(JSON.stringify(t)).not.toContain("0xdef");
    expect(t.market_id).toBe("0xc");
    expect(t.notional).toBe(8);
  });

  it("maps Kalshi trades with exact aggressor side", () => {
    const t = kalshiTrade({ trade_id: "a", ticker: "KXATPMATCH-X", yes_price_dollars: "0.62", no_price_dollars: "0.38", count_fp: "250.00", taker_outcome_side: "yes", is_block_trade: false, created_time: "2026-12-19T10:00:00Z" }, Date.parse("2026-12-19T10:00:03Z"))!;
    expect(t.price).toBe(0.62);
    expect(t.size).toBe(250);
    expect(t.notional).toBe(155);
    expect(t.side_quality).toBe("exact");
  });

  it("selects only tags unique to tennis", () => {
    const tags = tennisTagIds([{ sport: "atp", tags: "1,864,100639" }, { sport: "wta", tags: "1,865,100639" }, { sport: "nba", tags: "1,745,100639" }]);
    expect(tags.sort()).toEqual(["864", "865"]);
  });

  it("recognises Kalshi tennis series", () => {
    expect(isKalshiTennis({ ticker: "KXATPMATCH", title: "ATP Tennis Match" })).toBe(true);
    expect(isKalshiTennis({ ticker: "KXNBAGAME", title: "NBA Game" })).toBe(false);
  });

  it("dedupes and rotates", () => {
    const a = polymarketTrade({ side: "BUY", asset: "1", conditionId: "c", size: 1, price: 0.5, timestamp: 1, transactionHash: "h" }, 2)!;
    const r1 = dedupe([a, a], []);
    expect(r1.fresh.length).toBe(1);
    expect(dedupe([a], r1.seen).fresh.length).toBe(0);
    const now = Date.now();
    const ms = [1, 2, 3].map((i) => ({ id: String(i), start_ms: now + i * 3600e3 }));
    const p = pickRound(ms, 2, 2, now);
    expect(p.picked.map((m) => m.id)).toEqual(["3", "1"]);
    const s = addStats(undefined, r1.fresh);
    expect(s.trades).toBe(1);
  });
});
