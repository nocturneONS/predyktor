import type { Client } from "pg";
import { upsertProviderEventMappingGuarded } from "../shared/provider-event-mapping";
import { resolveCanonicalEventByParticipantNames } from "../shared/canonical-event-db";
import { withAdvisoryXactLock } from "../shared/advisory-lock";
import { classifyApprovedMarket, filterApprovedMarkets, marketCatalogueOptionsForFixture, marketStoragePayload, summarizeMarketCatalogue, type MarketCatalogueOptions } from "../shared/market-catalogue";
import type { BetclicMatch, BetclicMarket } from "./normalization";

type Row = Record<string, any>;

function isCanonicalPairUnmatched(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return [
    "canonical_event_pair_phrase_not_found",
    "canonical_event_name_context_ambiguous",
    "canonical_event_name_context_provider_collision",
    "provider_event_identity_conflict",
  ].some(prefix => message.startsWith(prefix));
}

function logCanonicalPairUnmatched(provider: string, providerEventId: string, error: unknown): void {
  console.warn(JSON.stringify({
    event: "canonical_event_unmatched",
    provider,
    provider_event_id: String(providerEventId),
    reason: error instanceof Error ? error.message : String(error),
  }));
}

export function competitionLabel(value: string | null): string {
  const name = String(value ?? "").toLowerCase();
  if (name.includes("challenger")) return "CHALLENGER";
  if (/\bwta[\s-]*125[\s_-]*x?\b/.test(name)) return "WTA_125";
  if (name.startsWith("wta") || name.includes(" wta ")) return "WTA";
  if (name.startsWith("atp") || name.includes(" atp ")) return "ATP";
  if (name.includes("itf")) return "ITF";
  return "TENNIS";
}

// Betclic ingestion is fail-closed: both complete participant phrases and the
// Europe/Warsaw fixture date must identify one STS-seeded canonical event.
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
  "  WHERE u.odds > 1 AND (e.old_odds IS NULL OR e.old_odds <> u.odds)",
  ")",
  // Keep history as a separate statement so newly upserted outcomes are visible
  // to the provider-scoped RLS policy on tennis_event_odds_history.
  "SELECT c.id AS outcome_id,c.odds FROM changed c",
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
  // A qualifying fixture must be persisted even when the bookmaker exposes no markets.
  // An empty catalogue still upserts the event/provider mapping and stores no market or odds rows.
  const fixtureOptions = marketCatalogueOptionsForFixture(options, fixture);
  const marketDiagnostics = summarizeMarketCatalogue(markets, fixtureOptions);

  // Persist the complete Betclic catalogue, not only the markets currently
  // approved for prediction. The allowlist remains an annotation: approved
  // markets/selections are flagged, while secondary and unknown markets stay
  // available for audit and future catalogue support.
  const approvedMarketsById = new Map(
    filterApprovedMarkets(markets, fixtureOptions).map((market) => [market.id, market]),
  );

  const label = competitionLabel(fixture.competitionName);
  const contextualEvent = await resolveCanonicalEventByParticipantNames(client, {
    provider: "betclic",
    providerEventId: String(fixture.id),
    participantNames: [fixture.home, fixture.away],
    scheduledAt,
    tournamentName: null,
    competitionLabel: label,
    sourcePayload: fixture,
  });
  if (!contextualEvent) {
    throw new Error("canonical_event_pair_phrase_not_found: Betclic fixture does not match one STS event by date and both player phrases");
  }
  const resolvedEvent = contextualEvent;
  const eventId = resolvedEvent.eventId;

  const guardedMapping = await upsertProviderEventMappingGuarded(client, {
    eventId,
    providerEventId: String(fixture.id),
    playerIds: resolvedEvent.playerIds,
    scheduledAt,
    providerCategoryId: label,
    providerTournamentId: fixture.competitionId,
    sourceUrl: "https://www.betclic.pl/",
    mappingMethod: resolvedEvent.method,
    confidence: 1,
    isVerified: false,
    rawPayload: { ...fixture.raw, home: fixture.home, away: fixture.away, competition_id: fixture.competitionId, competition_name: fixture.competitionName },
  });
  if (guardedMapping.rejected) {
    return { provider: "betclic", provider_event_id: String(fixture.id), event_id: eventId,
      status: "canonical_mapping_conflict", reason: guardedMapping.rejected,
      markets_saved: 0, outcomes_saved: 0, odds_changed: 0 };
  }
  const providerEventId = guardedMapping.id;
  await client.query("UPDATE tennis_event_outcomes SET approved_selection=false WHERE market_id IN (SELECT id FROM tennis_event_markets WHERE event_provider_id=$1)", [providerEventId]);

  await client.query(
    "SELECT public.update_provider_event_metadata($1,$2,$3,$4)",
    [eventId, scheduledAt, fixture.competitionName ?? null, label ?? null],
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
    const approvedMarket = approvedMarketsById.get(market.id);
    const approvedOutcomeIds = new Set((approvedMarket?.outcomes ?? []).map((outcome) => outcome.id));
    for (const outcome of market.outcomes) {
      outcomeRows.push({
        market_id: marketId,
        approved_selection: approvedOutcomeIds.has(outcome.id),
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
  const changedOdds = uniqueOutcomes.length
    ? await client.query(UPSERT_OUTCOMES_SQL, [JSON.stringify(uniqueOutcomes)])
    : { rows: [] as Row[], rowCount: 0 };
  if (uniqueOutcomes.length) {
    await client.query(
      "INSERT INTO tennis_event_odds_first_update(outcome_id,first_update_odds,first_update_at,first_update_display_status,first_update_approved_selection) SELECT o.id,o.odds,now(),x.display_status,x.approved_selection FROM jsonb_to_recordset($1::jsonb) AS x(market_id bigint,provider_outcome_id text,display_status text,approved_selection boolean) JOIN tennis_event_outcomes o ON o.market_id=x.market_id AND o.provider_outcome_id=x.provider_outcome_id WHERE o.odds>1 ON CONFLICT(outcome_id) DO NOTHING",
      [JSON.stringify(uniqueOutcomes)],
    );
  }
  if (changedOdds.rows.length) {
    await client.query(
      "INSERT INTO tennis_event_odds_history(outcome_id,odds,observed_at) SELECT x.outcome_id,x.odds,now() FROM jsonb_to_recordset($1::jsonb) AS x(outcome_id bigint,odds numeric)",
      [JSON.stringify(changedOdds.rows)],
    );
  }
  const history = { rowCount: changedOdds.rows.length };

  return {
    provider: "betclic",
    provider_event_id: fixture.id,
    event_id: eventId,
    market_diagnostics: marketDiagnostics,

    markets_saved: marketRows.length,
    approved_markets_saved: marketRows.filter((market) => market.approved_market_kind !== null).length,
    unapproved_markets_saved: marketRows.filter((market) => market.approved_market_kind === null).length,
    line_markets_saved: marketRows.filter((market) => market.specifiers?.line !== undefined && market.specifiers?.line !== null).length,
    outcomes_saved: uniqueOutcomes.length,
    approved_outcomes_saved: uniqueOutcomes.filter((outcome) => outcome.approved_selection === true).length,
    unapproved_outcomes_saved: uniqueOutcomes.filter((outcome) => outcome.approved_selection !== true).length,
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
      try {
        const locked = await withAdvisoryXactLock(client, lockKey[0], lockKey[1], async () => syncFixture(client, item.fixture, item.markets, options));
        if (!locked.locked) throw new Error("sync_lock_busy");
        results.push(locked.value as Row);
      } catch (error) {
        if (isCanonicalPairUnmatched(error)) {
          logCanonicalPairUnmatched("betclic", item.fixture.id, error);
          continue;
        }
        throw error;
      }
      continue;
    }
    await client.query("BEGIN");
    try {
      results.push(await syncFixture(client, item.fixture, item.markets, options));
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      if (isCanonicalPairUnmatched(error)) {
        logCanonicalPairUnmatched("betclic", item.fixture.id, error);
        continue;
      }
      throw error;
    }
  }
  return results;
}
