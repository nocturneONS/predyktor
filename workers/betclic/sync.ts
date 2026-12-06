import type { Client } from "pg";
import { withAdvisoryXactLock } from "../shared/advisory-lock";
import { resolveCanonicalPlayer } from "../shared/player-identity";
import { classifyApprovedMarket, filterApprovedMarkets, marketCatalogueOptionsForFixture, marketStoragePayload, summarizeMarketCatalogue, type MarketCatalogueOptions } from "../shared/market-catalogue";
import type { BetclicMatch, BetclicMarket } from "./normalization";

type Row = Record<string, any>;

export function competitionLabel(value: string | null): string {
  const name = String(value ?? "").toLowerCase();
  if (name.includes("challenger")) return "CHALLENGER";
  if (/\bwta[\s-]*125x?\b/.test(name)) return "WTA_125";
  if (name.startsWith("wta") || name.includes(" wta ")) return "WTA";
  if (name.startsWith("atp") || name.includes(" atp ")) return "ATP";
  if (name.includes("itf")) return "ITF";
  return "TENNIS";
}

// Betclic ingestion is fail-closed: only an unambiguous existing canonical player may be linked.
async function resolvePlayer(client: Client, name: string, sourceContext: Row): Promise<string> {
  return resolveCanonicalPlayer(client, { name, provider: "betclic", sourceContext, createIfMissing: false });
}

const UPSERT_MARKETS_SQL = [
  "WITH input AS (",
  "  SELECT * FROM jsonb_to_recordset($2::jsonb) AS x(",
  "    provider_market_id text, market_type_id text, market_name text,",
  "    market_type_name text, market_kind text, approved_market_kind text, specifiers jsonb, raw_payload jsonb",
  "  )",
  "), upserted AS (",
  "  INSERT INTO tennis_event_markets",
  "    (event_provider_id,provider_market_id,market_type_id,market_name,market_type_name,market_kind,approved_market_kind,specifiers,raw_payload,updated_at)",
  "  SELECT $1,x.provider_market_id,x.market_type_id,x.market_name,x.market_type_name,x.market_kind,x.approved_market_kind,",
  "         COALESCE(x.specifiers,'{}'::jsonb),COALESCE(x.raw_payload,'{}'::jsonb),now()",
  "  FROM input x",
  "  ON CONFLICT(event_provider_id,provider_market_id) DO UPDATE SET",
  "    market_type_id=EXCLUDED.market_type_id,market_name=EXCLUDED.market_name,",
  "    market_type_name=EXCLUDED.market_type_name,market_kind=EXCLUDED.market_kind,approved_market_kind=EXCLUDED.approved_market_kind,",
  "    specifiers=EXCLUDED.specifiers,raw_payload=EXCLUDED.raw_payload,updated_at=now()",
  "  RETURNING id,provider_market_id",
  ")",
  "SELECT id,provider_market_id FROM upserted",
].join("\n");

const UPSERT_OUTCOMES_SQL = [
  "WITH input AS (",
  "  SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(",
  "    market_id bigint, approved_selection boolean, provider_outcome_id text, outcome_name text, odds numeric,",
  "    previous_odds numeric, display_status text, raw_payload jsonb",
  "  )",
  "), existing AS (",
  "  SELECT i.market_id,i.provider_outcome_id,o.odds AS old_odds",
  "  FROM input i",
  "  LEFT JOIN tennis_event_outcomes o",
  "    ON o.market_id=i.market_id AND o.provider_outcome_id=i.provider_outcome_id",
  "), upserted AS (",
  "  INSERT INTO tennis_event_outcomes",
  "    (market_id,provider_outcome_id,approved_selection,outcome_name,odds,previous_odds,display_status,raw_payload,updated_at)",
  "  SELECT market_id,provider_outcome_id,approved_selection,outcome_name,odds,previous_odds,display_status,",
  "         COALESCE(raw_payload,'{}'::jsonb),now()",
  "  FROM input",
  "  ON CONFLICT(market_id,provider_outcome_id) DO UPDATE SET",
  "    approved_selection=EXCLUDED.approved_selection,outcome_name=EXCLUDED.outcome_name,odds=EXCLUDED.odds,previous_odds=EXCLUDED.previous_odds,",
  "    display_status=EXCLUDED.display_status,raw_payload=EXCLUDED.raw_payload,updated_at=now()",
  "  RETURNING id,market_id,provider_outcome_id,odds",
  "), changed AS (",
  "  SELECT u.id,u.odds",
  "  FROM upserted u",
  "  JOIN existing e ON e.market_id=u.market_id AND e.provider_outcome_id=u.provider_outcome_id",
  "  WHERE u.odds IS NOT NULL AND (e.old_odds IS NULL OR e.old_odds <> u.odds)",
  ")",
  "INSERT INTO tennis_event_odds_history(outcome_id,odds,observed_at)",
  "SELECT id,odds,now() FROM changed",
  "RETURNING outcome_id",
].join("\n");

export async function syncFixture(client: Client, fixture: BetclicMatch, markets: BetclicMarket[], options: MarketCatalogueOptions = {}): Promise<Row> {
  if (!fixture?.id || !fixture.home || !fixture.away || fixture.participants.length !== 2) {
    throw new Error("Only two-participant Betclic tennis singles fixtures are supported");
  }
  // PREMATCH is determined exclusively by the current scheduled start time; protobuf field 6 is live-stream metadata.
  const scheduledAt = new Date(fixture.startDatetime);
  if (!Number.isFinite(scheduledAt.getTime()) || scheduledAt.getTime() <= Date.now()) {
    throw new Error("Betclic fixture is not upcoming");
  }
  // A qualifying fixture must be persisted even when the bookmaker exposes no approved markets.
  // The shared filter is intentionally allowed to produce an empty list; the event/provider mapping
  // below is still upserted, while the empty market batch stores no odds rows.
  const fixtureOptions = marketCatalogueOptionsForFixture(options, fixture);
const marketDiagnostics = summarizeMarketCatalogue(markets, fixtureOptions);
const approvedOutcomeKeys = new Set(markets.flatMap((market) => (market.outcomes ?? []).map((outcome) => String(market.id) + ":" + String(outcome.id))));
  markets = filterApprovedMarkets(markets, fixtureOptions);

  const homePlayer = await resolvePlayer(client, fixture.home, fixture.raw);
  const awayPlayer = await resolvePlayer(client, fixture.away, fixture.raw);
  if (homePlayer === awayPlayer) throw new Error("Betclic fixture resolves to the same canonical player twice");
  const [playerA, playerB] = [homePlayer, awayPlayer].sort();
  const label = competitionLabel(fixture.competitionName);

  const existing = await client.query(
    "SELECT event_id FROM tennis_event_provider_ids WHERE provider='betclic' AND provider_event_id=$1",
    [fixture.id],
  );
  let eventId: string;
  if (existing.rowCount) {
    eventId = String(existing.rows[0].event_id);
  } else {
    const candidates = await client.query(
      "SELECT id FROM tennis_events WHERE player_a_id=$1 AND player_b_id=$2 " +
      "AND scheduled_at BETWEEN $3::timestamptz-interval '12 hours' AND $3::timestamptz+interval '12 hours' " +
      "ORDER BY abs(extract(epoch FROM (scheduled_at-$3::timestamptz))) LIMIT 2",
      [playerA, playerB, scheduledAt],
    );
    if (candidates.rows.length === 1) {
      eventId = String(candidates.rows[0].id);
    } else if (candidates.rows.length > 1) {
      throw new Error("Betclic fixture matches multiple canonical events; refusing ambiguous event mapping");
    } else {
      const created = await client.query(
        "INSERT INTO tennis_events(player_a_id,player_b_id,scheduled_at,tournament_name,competition_label,status,metadata) " +
        "VALUES($1,$2,$3,$4,$5,'scheduled',$6::jsonb) RETURNING id",
        [playerA, playerB, scheduledAt, fixture.competitionName, label,
          JSON.stringify({ source: "betclic", event_name: fixture.name })],
      );
      eventId = String(created.rows[0].id);
    }
  }

  const providerEvent = await client.query(
    "INSERT INTO tennis_event_provider_ids " +
    "(event_id,provider,provider_event_id,provider_category_id,provider_tournament_id,source_url,mapping_method,confidence,is_verified,raw_payload,last_seen_at) " +
    "VALUES($1,'betclic',$2,$3,$4,'https://www.betclic.pl/','player_pair_time',1.0,false,$5::jsonb,now()) " +
    "ON CONFLICT(provider,provider_event_id) DO UPDATE SET " +
    "last_seen_at=now(),provider_category_id=EXCLUDED.provider_category_id," +
    "provider_tournament_id=EXCLUDED.provider_tournament_id,source_url=EXCLUDED.source_url," +
    "raw_payload=EXCLUDED.raw_payload RETURNING id",
    [eventId, fixture.id, label, fixture.competitionId,
      JSON.stringify({ ...fixture.raw, home: fixture.home, away: fixture.away, competition_id: fixture.competitionId, competition_name: fixture.competitionName })],
  );
  const providerEventId = String(providerEvent.rows[0].id);
  await client.query("UPDATE tennis_event_outcomes SET approved_selection=false WHERE market_id IN (SELECT id FROM tennis_event_markets WHERE event_provider_id=$1)", [providerEventId]);

  await client.query(
    "UPDATE tennis_events SET scheduled_at=$1,tournament_name=COALESCE($2,tournament_name)," +
    "competition_label=COALESCE($3,competition_label),updated_at=now() WHERE id=$4",
    [scheduledAt, fixture.competitionName, label, eventId],
  );

  await client.query("UPDATE tennis_event_markets SET approved_market_kind=NULL WHERE event_provider_id=$1", [providerEventId]);

  const marketRows = markets.map((market) => ({
    provider_market_id: market.id,
    market_type_id: market.marketTypeId,
    market_name: market.name,
    market_type_name: market.label,
    market_kind: market.kind,
    approved_market_kind: classifyApprovedMarket(market, fixtureOptions),
    specifiers: market.specifiers,
    raw_payload: marketStoragePayload(market),
  }));
  const savedMarkets = await client.query(UPSERT_MARKETS_SQL, [providerEventId, JSON.stringify(marketRows)]);
  const marketIds = new Map<string, string>(
    savedMarkets.rows.map((row: Row) => [String(row.provider_market_id), String(row.id)] as [string, string]),
  );

  const outcomeRows: Row[] = [];
  for (const market of markets) {
    const marketId = marketIds.get(market.id);
    if (!marketId) throw new Error("Betclic market upsert did not return id for " + market.id);
    for (const outcome of market.outcomes) {
      outcomeRows.push({
        market_id: marketId,
        approved_selection: true,
        provider_outcome_id: outcome.id,
        outcome_name: outcome.name,
        odds: outcome.odds !== null && outcome.odds > 1 ? outcome.odds : null,
        previous_odds: null,
        display_status: outcome.status,
        raw_payload: outcome.raw,
      });
    }
  }

  const uniqueOutcomes = [...new Map(
    outcomeRows.map((row) => [String(row.market_id) + ":" + String(row.provider_outcome_id), row]),
  ).values()];
  const history = uniqueOutcomes.length
    ? await client.query(UPSERT_OUTCOMES_SQL, [JSON.stringify(uniqueOutcomes)])
    : { rowCount: 0 };

  return {
    provider: "betclic",
    provider_event_id: fixture.id,
    event_id: eventId,
    market_diagnostics: marketDiagnostics,

    markets_saved: marketRows.length,
    outcomes_saved: uniqueOutcomes.length,
    odds_changed: Number(history.rowCount ?? 0),
  };
}

export async function syncFixtures(
  client: Client,
  fixtures: Array<{ fixture: BetclicMatch; markets: BetclicMarket[] }>,
  lockKey?: readonly [number, number],
  options: MarketCatalogueOptions = {},
): Promise<Row[]> {
  const results: Row[] = [];
  for (const item of fixtures) {
    if (lockKey) {
      const locked = await withAdvisoryXactLock(client, lockKey[0], lockKey[1], async () => syncFixture(client, item.fixture, item.markets, options));
      if (!locked.locked) throw new Error("sync_lock_busy");
      results.push(locked.value as Row);
      continue;
    }
    await client.query("BEGIN");
    try {
      results.push(await syncFixture(client, item.fixture, item.markets, options));
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
  return results;
}
