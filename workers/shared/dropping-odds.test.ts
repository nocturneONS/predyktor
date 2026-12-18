import { describe, expect, it } from "vitest";
import publicApi from "../public-api/index";
import { buildDroppingOddsSnapshot, DROPPING_ODDS_FREE_LIMIT, limitDroppingOdds } from "./dropping-odds";

const now = new Date("2026-12-15T12:00:00Z");

function overEvent(id: string, dropFrom = 2.15, line = "22.5") {
  return {
    event_id: id, event_start: "2026-12-16T10:00:00Z", status: "scheduled",
    home_player: "Player A", away_player: "Player B", tournament_name: "ATP Example",
    bookmakers: Object.fromEntries(["sts", "betclic", "superbet"].map((provider, index) => [provider, { markets: [{
      kind: "total_games", name: "Total Games", specifiers: { line },
      outcomes: [{ name: `Over ${line}`, first_update_odds: dropFrom, odds: 1.95 - index * 0.02, updated_at: "2026-12-15T11:00:00Z" }],
    }] }])),
  };
}

describe("dropping odds qualification", () => {
  it("qualifies the same selection and line only after three bookmakers each drop at least five percent", () => {
    const result = buildDroppingOddsSnapshot([overEvent("drop-match")], now);
    expect(result.count).toBe(1);
    expect(result.events[0].drops[0].bookmaker_count).toBe(3);
    expect(result.events[0].drops[0].best_drop.provider).toBe("superbet");
  });

  it("recognises Over/Under selections (the main-branch regex never matched them)", () => {
    const result = buildDroppingOddsSnapshot([overEvent("ou")], now);
    expect(result.events[0].drops[0].selection).toBe("over");
  });

  it("does not combine different lines, different selections, or non-qualifying drops", () => {
    const changed: any = structuredClone(overEvent("x"));
    changed.bookmakers.superbet.markets[0].specifiers.line = "23.5";
    changed.bookmakers.betclic.markets[0].outcomes[0].odds = 2.10;
    expect(buildDroppingOddsSnapshot([changed], now).count).toBe(0);
  });

  it("excludes started matches", () => {
    const started = { ...overEvent("s"), event_start: "2026-12-15T11:59:00Z" };
    expect(buildDroppingOddsSnapshot([started], now).count).toBe(0);
  });

  it("orders the strongest signal first", () => {
    const result = buildDroppingOddsSnapshot([overEvent("weak", 2.10), overEvent("strong", 2.60)], now);
    expect(result.events.map((event) => event.event_id)).toEqual(["strong", "weak"]);
  });
});

describe("plan scoping", () => {
  it("limits Free to the configured count and leaves Premium unlimited", () => {
    const items = [1, 2, 3, 4, 5];
    expect(limitDroppingOdds(items, DROPPING_ODDS_FREE_LIMIT)).toEqual([1, 2, 3]);
    expect(limitDroppingOdds(items, null)).toEqual(items);
  });
});

describe("public endpoint /snapshot/dropping-odds", () => {
  it("serves at most the Free scope to anonymous callers", async () => {
    const events = Array.from({ length: 6 }, (_, index) => ({ ...overEvent("e" + index), event_start: "2099-01-01T10:00:00Z" }));
    const objects: Record<string, string> = {
      "current/manifest.json": JSON.stringify({ published_at: "2026-12-18T04:30:00Z", files: { catalogue: "snapshots/1/catalogue.json" } }),
      "snapshots/1/catalogue.json": JSON.stringify({ events }),
    };
    const bucket = { get: async (key: string) => (key in objects ? { text: async () => objects[key] } : null) };
    const response = await publicApi.fetch(new Request("https://api.example/snapshot/dropping-odds"), { PUBLIC_SNAPSHOTS: bucket } as any);
    const body = await response.json() as any;
    expect(response.status).toBe(200);
    expect(body.plan).toBe("free");
    expect(body.total_count).toBe(6);
    expect(body.events).toHaveLength(DROPPING_ODDS_FREE_LIMIT);
  });
});
