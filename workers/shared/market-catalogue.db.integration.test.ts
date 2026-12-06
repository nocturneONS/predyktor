import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { syncFixture as syncLvbetFixture } from "../lvbet/sync";
import type { LvbetFixture, LvbetMarket } from "../lvbet/normalization";
import { syncFixture as syncSuperbetFixture } from "../superbet/sync";
import type { SuperbetFixture, SuperbetMarket } from "../superbet/normalization";

// Opt-in integration test. Use only a disposable Neon branch, never production.
const databaseUrl = (globalThis as any).process?.env?.PREDYKTOR_TEST_DATABASE_URL as string | undefined;
const integration = describe.skipIf(!databaseUrl);

async function roundTrip(provider: "lvbet" | "superbet") {
  const client = new Client({ connectionString: databaseUrl });
  const suffix = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const eventId = provider === "lvbet" ? "bc:it-" + suffix : "9900" + Date.now();
  const a = "PREDYKTOR DB IT A " + suffix;
  const b = "PREDYKTOR DB IT B " + suffix;
  const start = new Date(Date.now() + 48 * 3600000).toISOString();
  const lvFixture: LvbetFixture = {
    id: eventId, startDatetime: start, name: a + " - " + b, participants: [a, b],
    home: a, away: b, categoryId: "it-category", tournamentId: "it-tournament",
    raw: { integration_test: true },
  };
  const lvMarket: LvbetMarket = {
    id: "it-total-games-22.5", marketTypeId: "total_games", name: "Total Games",
    label: "Total Games", kind: "total_games", specifiers: { line: "22.5" },
    outcomes: [
      { id: "it-over", name: "Over 22.5", odds: 1.91, previousOdds: null, status: "active", raw: {} },
      { id: "it-under", name: "Under 22.5", odds: 1.91, previousOdds: null, status: "active", raw: {} },
    ], raw: {},
  };
  const sbFixture: SuperbetFixture = {
    id: eventId, startDatetime: start, name: a + " - " + b, participants: [a, b],
    home: a, away: b, categoryId: "it-category", categoryName: "challenger",
    tournamentId: "it-tournament", tournamentName: "IT Challenger", raw: {},
  };
  const sbMarket: SuperbetMarket = {
    id: "total_games:it-line-22.5", marketTypeId: "total_games", name: "Total Games",
    label: "Total Games", kind: "total_games",
    specifiers: { market_line_uuid: "it-line-22.5", special_bet_value: "22.5" },
    outcomes: [
      { id: "it-over", name: "Over 22.5", odds: 1.91, previousOdds: null, status: "1", raw: {} },
      { id: "it-under", name: "Under 22.5", odds: 1.91, previousOdds: null, status: "1", raw: {} },
    ], raw: {},
  };

  await client.connect();
  try {
    await client.query("BEGIN");
    const sync = async (over: number) => {
      if (provider === "lvbet") {
        const market = { ...lvMarket, outcomes: lvMarket.outcomes.map(o => ({ ...o, odds: o.id === "it-over" ? over : 1.91 })) };
        return syncLvbetFixture(client, lvFixture, [market], new Map([
          ["it-category", "Challenger"], ["it-tournament", "IT Challenger"],
        ]));
      }
      const market = { ...sbMarket, outcomes: sbMarket.outcomes.map(o => ({ ...o, odds: o.id === "it-over" ? over : 1.91 })) };
      return syncSuperbetFixture(client, sbFixture, [market]);
    };
    const first = await sync(1.91);
    const same = await sync(1.91);
    const changed = await sync(2.05);
    expect(first).toMatchObject({ markets_saved: 1, outcomes_saved: 2, odds_changed: 2 });
    expect(same.odds_changed).toBe(0);
    expect(changed.odds_changed).toBe(1);

    const empty = provider === "lvbet"
      ? await syncLvbetFixture(client, lvFixture, [], new Map([
          ["it-category", "Challenger"], ["it-tournament", "IT Challenger"],
        ]))
      : await syncSuperbetFixture(client, sbFixture, []);
    expect(empty).toMatchObject({ events_saved: 1, markets_saved: 0, outcomes_saved: 0 });
    expect(empty.market_diagnostics).toMatchObject({ received: 0, approved: 0, rejected: 0 });

    const counts = await client.query(
      "SELECT " +
      "(SELECT count(*)::int FROM tennis_events WHERE id=$1::uuid) AS events, " +
      "(SELECT count(*)::int FROM tennis_event_provider_ids WHERE provider=$2 AND provider_event_id=$3) AS provider_events, " +
      "(SELECT count(*)::int FROM tennis_event_markets m JOIN tennis_event_provider_ids ep ON ep.id=m.event_provider_id WHERE ep.provider=$2 AND ep.provider_event_id=$3) AS markets, " +
      "(SELECT count(*)::int FROM tennis_event_outcomes o JOIN tennis_event_markets m ON m.id=o.market_id JOIN tennis_event_provider_ids ep ON ep.id=m.event_provider_id WHERE ep.provider=$2 AND ep.provider_event_id=$3) AS outcomes, " +
      "(SELECT count(*)::int FROM tennis_event_odds_history h JOIN tennis_event_outcomes o ON o.id=h.outcome_id JOIN tennis_event_markets m ON m.id=o.market_id JOIN tennis_event_provider_ids ep ON ep.id=m.event_provider_id WHERE ep.provider=$2 AND ep.provider_event_id=$3) AS history, " +
      "(SELECT count(*)::int FROM tennis_event_markets m JOIN tennis_event_provider_ids ep ON ep.id=m.event_provider_id WHERE ep.provider=$2 AND ep.provider_event_id=$3 AND m.approved_market_kind IS NOT NULL) AS approved_markets, " +
      "(SELECT count(*)::int FROM tennis_event_outcomes o JOIN tennis_event_markets m ON m.id=o.market_id JOIN tennis_event_provider_ids ep ON ep.id=m.event_provider_id WHERE ep.provider=$2 AND ep.provider_event_id=$3 AND o.approved_selection=true) AS approved_outcomes",
      [first.event_id, provider, eventId],
    );
    expect(counts.rows[0]).toEqual({ events: 1, provider_events: 1, markets: 1, outcomes: 2, history: 3, approved_markets: 0, approved_outcomes: 0 });
  } finally {
    await client.query("ROLLBACK");
    await client.end();
  }
}

integration("provider persistence on disposable PostgreSQL", () => {
  it("LVBet writes are idempotent and odds history records only changes", async () => roundTrip("lvbet"));
  it("Superbet writes are idempotent and odds history records only changes", async () => roundTrip("superbet"));
});
