import { describe, expect, it, vi } from "vitest";
import type { Client } from "pg";
import { normalizeBetfanMarkets, syncFixture } from "./sync";

function makeClient(candidates: Array<Record<string, unknown>> = [{
  id: "canonical-event",
  player_a_id: "player-a",
  player_b_id: "player-b",
  player_a_name: "Nicolas Jarry",
  player_b_name: "Lorenzo Claverie",
  scheduled_at: new Date("2026-12-10T12:00:00Z"),
}]) {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  let marketId = 0;
  let outcomeId = 0;
  const query = vi.fn(async (sql: string, values: unknown[] = []) => {
    calls.push({ sql, values });
    if (sql.includes("mapping_method='admin_manual_identity_review'")) return { rows: [], rowCount: 0 };
    if (sql.includes("SELECT e.id,e.player_a_id,e.player_b_id,e.scheduled_at")) {
      return { rows: candidates, rowCount: candidates.length };
    }
    if (sql.includes("FROM tennis_event_provider_ids own")) return { rows: [], rowCount: 0 };
    if (sql.startsWith("SELECT 1 FROM tennis_event_provider_ids WHERE event_id=$1 AND provider=$2")) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes("INSERT INTO tennis_event_provider_ids")) {
      return { rows: [{ id: "41" }], rowCount: 1 };
    }
    if (sql.includes("INSERT INTO tennis_event_markets")) {
      marketId++;
      return { rows: [{ id: String(100 + marketId) }], rowCount: 1 };
    }
    if (sql.includes("SELECT id,odds FROM tennis_event_outcomes")) return { rows: [], rowCount: 0 };
    if (sql.includes("INSERT INTO tennis_event_outcomes")) {
      outcomeId++;
      return { rows: [{ id: String(200 + outcomeId) }], rowCount: 1 };
    }
    if (sql.includes("INSERT INTO tennis_event_odds_history")) return { rows: [{ id: "301" }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  return { client: { query } as unknown as Client, calls, query };
}

const fixture = {
  eventId: 987654,
  categoryId: 396,
  categoryName: "ATP",
  names: ["Nicolas Jarry", "Lorenzo Claverie"] as [string, string],
  start: new Date("2026-12-10T12:00:00Z"),
  tournament: "La Paz Challenger",
  location: null,
  event: {
    eventName: "Nicolas Jarry - Lorenzo Claverie",
    games: [
      {
        gameId: 6001, gameType: 6, gameName: "Zwycięzca", status: 100,
        outcomes: [
          { outcomeId: 7001, outcomeName: "Nicolas Jarry", outcomeOdds: 1.72, status: 100 },
          { outcomeId: 7002, outcomeName: "Lorenzo Claverie", outcomeOdds: 2.12, status: 100 },
        ],
      },
      {
        gameId: 6002, gameType: 40, gameName: "Liczba gemów", argument: "22.5", status: 100,
        outcomes: [
          { outcomeId: 7003, outcomeName: "Powyżej", outcomeOdds: 1.91, status: 100 },
          { outcomeId: 7004, outcomeName: "Poniżej", outcomeOdds: 1.91, status: 100 },
          { outcomeId: 7007, outcomeName: "Inny wynik", outcomeOdds: 1.8, status: 100 },
        ],
      },
      {
        gameId: 6003, gameType: 99, gameName: "Pierwszy as serwisowy", status: 100,
        outcomes: [
          { outcomeId: 7005, outcomeName: "Tak", outcomeOdds: 1.8, status: 100 },
          { outcomeId: 7006, outcomeName: "Nie", outcomeOdds: 2.0, status: 100 },
        ],
      },
    ],
  },
};

describe("Betfan shared provider persistence", () => {
  it("normalizes every source market and retains its line and outcome IDs", () => {
    const markets = normalizeBetfanMarkets(fixture.event);
    expect(markets).toHaveLength(3);
    expect(markets[1]).toMatchObject({
      id: "6002",
      marketTypeId: "40",
      specifiers: { line: "22.5" },
      outcomes: [{ id: "7003" }, { id: "7004" }, { id: "7007" }],
    });
  });

  it("writes all markets and selections to the same shared tables as other providers", async () => {
    const { client, calls } = makeClient();
    const result = await syncFixture(client, fixture);

    expect(result).toMatchObject({
      provider: "betfan",
      provider_event_id: "987654",
      event_id: "canonical-event",
      markets_saved: 3,
      outcomes_saved: 7,
      priced_outcomes: 7,
      odds_history_rows: 7,
    });
    const marketWrites = calls.filter(({ sql }) => sql.includes("INSERT INTO tennis_event_markets"));
    const outcomeWrites = calls.filter(({ sql }) => sql.includes("INSERT INTO tennis_event_outcomes"));
    const historyWrites = calls.filter(({ sql }) => sql.includes("INSERT INTO tennis_event_odds_history"));
    expect(marketWrites).toHaveLength(3);
    expect(outcomeWrites).toHaveLength(7);
    expect(historyWrites).toHaveLength(7);
    expect(calls.some(({ sql }) => /betfan_catalog_/.test(sql))).toBe(false);

    const winner = marketWrites.find(({ values }) => values[1] === "6001");
    const totalGames = marketWrites.find(({ values }) => values[1] === "6002");
    const unsupported = marketWrites.find(({ values }) => values[1] === "6003");
    expect(winner?.values[6]).toBe("match_winner");
    expect(totalGames?.values[6]).toBe("total_games");
    expect(JSON.parse(String(totalGames?.values[7]))).toEqual({ line: "22.5" });
    expect(unsupported?.values[6]).toBeNull();

    const approvalFlags = outcomeWrites.map(({ values }) => values[2]);
    expect(approvalFlags.filter(Boolean)).toHaveLength(4);
    expect(approvalFlags.filter((value) => value === false)).toHaveLength(3);
    const extraTotalOutcome = outcomeWrites.find(({ values }) => values[1] === "7007");
    expect(extraTotalOutcome?.values[2]).toBe(false);
  });

  it("fails closed and does not persist markets when no canonical STS event matches", async () => {
    const { client, calls } = makeClient([]);
    await expect(syncFixture(client, fixture)).rejects.toThrow("canonical_event_pair_phrase_not_found");
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_event_markets"))).toBe(false);
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_event_outcomes"))).toBe(false);
  });
});
