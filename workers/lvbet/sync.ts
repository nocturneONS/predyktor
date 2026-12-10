import type { Client } from "pg";
import { resolveCanonicalEventByParticipantNames } from "../shared/canonical-event-db";
import { withAdvisoryXactLock } from "../shared/advisory-lock";
import { classifyApprovedMarket, filterApprovedMarkets, marketCatalogueOptionsForFixture, marketStoragePayload, summarizeMarketCatalogue, type MarketCatalogueOptions } from "../shared/market-catalogue";
import { normalizeName, type LvbetFixture, type LvbetMarket } from "./normalization";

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

export async function syncFixture(
  client: Client,
  fixture: LvbetFixture,
  markets: LvbetMarket[],
  groupNames: Map<string, string>,
  options: MarketCatalogueOptions = {},
): Promise<Row> {
  if (!fixture?.id || fixture.participants.length !== 2) {
    throw new Error("Only two-participant LVBet singles fixtures are supported");
  }
  const scheduledAt = new Date(fixture.startDatetime);
const fixtureOptions = marketCatalogueOptionsForFixture(options, fixture);
const marketDiagnostics = summarizeMarketCatalogue(markets, fixtureOptions);
markets = filterApprovedMarkets(markets, fixtureOptions);
  if (!Number.isFinite(scheduledAt.getTime())) throw new Error("LVBet fixture has invalid date");

  const contextualEvent = await resolveCanonicalEventByParticipantNames(client, {
    provider: "lvbet",
    providerEventId: String(fixture.id),
    participantNames: [fixture.home, fixture.away],
    scheduledAt,
    tournamentName: null,
    competitionLabel: null,
    sourcePayload: fixture,
  });
  if (!contextualEvent) {
    throw new Error("canonical_event_pair_phrase_not_found: LVBet fixture does not match one STS event by date and both player phrases");
  }
  const resolvedEvent = contextualEvent;
  const eventId = resolvedEvent.eventId;

  const providerEvent = await client.query(
    `INSERT INTO tennis_event_provider_ids
     (event_id,provider,provider_event_id,provider_category_id,provider_tournament_id,source_url,mapping_method,confidence,is_verified,raw_payload,last_seen_at)
     VALUES($1,'lvbet',$2,$3,$4,'https://lvbet.pl/',$6,1.0,false,$5::jsonb,now())
     ON CONFLICT(provider,provider_event_id) DO UPDATE SET
       last_seen_at=now(),provider_category_id=EXCLUDED.provider_category_id,
       provider_tournament_id=EXCLUDED.provider_tournament_id,
       source_url=EXCLUDED.source_url,raw_payload=EXCLUDED.raw_payload
     RETURNING id`,
    [eventId, fixture.id, fixture.categoryId, fixture.tournamentId, JSON.stringify(fixture.raw), resolvedEvent.method],
  );
  const providerEventId = String(providerEvent.rows[0].id);
  await client.query("UPDATE tennis_event_outcomes SET approved_selection=false WHERE market_id IN (SELECT id FROM tennis_event_markets WHERE event_provider_id=$1)", [providerEventId]);

  const categoryName = fixture.categoryId ? groupNames.get(fixture.categoryId) ?? null : null;
  const tournamentName = fixture.tournamentId ? groupNames.get(fixture.tournamentId) ?? null : null;
  await client.query(
    `UPDATE tennis_events SET tournament_name=COALESCE($1,tournament_name),
     competition_label=COALESCE($2,competition_label),
     updated_at=now() WHERE id=$3`,
    [tournamentName, categoryName, eventId],
  );

  await client.query("UPDATE tennis_event_markets SET approved_market_kind=NULL WHERE event_provider_id=$1", [providerEventId]);

  let marketsSaved = 0;
  let outcomesSaved = 0;
  let oddsChanged = 0;
  for (const market of markets) {
    const savedMarket = await client.query(
      `INSERT INTO tennis_event_markets
       (event_provider_id,provider_market_id,market_type_id,market_name,market_type_name,market_kind,approved_market_kind,specifiers,raw_payload,updated_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,now())
       ON CONFLICT(event_provider_id,provider_market_id) DO UPDATE SET
         market_type_id=EXCLUDED.market_type_id,market_name=EXCLUDED.market_name,
         market_type_name=EXCLUDED.market_type_name,market_kind=EXCLUDED.market_kind,approved_market_kind=EXCLUDED.approved_market_kind,
         specifiers=EXCLUDED.specifiers,raw_payload=EXCLUDED.raw_payload,updated_at=now()
       RETURNING id`,
      [providerEventId, market.id, market.marketTypeId, market.name, market.label, market.kind,
        classifyApprovedMarket(market, fixtureOptions), JSON.stringify(market.specifiers), JSON.stringify(marketStoragePayload(market))],
    );
    const marketId = String(savedMarket.rows[0].id);
    marketsSaved++;

    for (const outcome of market.outcomes) {
      const odds = outcome.odds !== null && outcome.odds > 1 ? outcome.odds : null;
      const previousOdds = outcome.previousOdds !== null && outcome.previousOdds > 1 ? outcome.previousOdds : null;
      const old = await client.query(
        "SELECT odds FROM tennis_event_outcomes WHERE market_id=$1 AND provider_outcome_id=$2",
        [marketId, outcome.id],
      );
      const savedOutcome = await client.query(
        `INSERT INTO tennis_event_outcomes
         (market_id,provider_outcome_id,approved_selection,outcome_name,odds,previous_odds,display_status,raw_payload,updated_at)
         VALUES($1,$2,true,$3,$4,$5,$6,$7::jsonb,now())
         ON CONFLICT(market_id,provider_outcome_id) DO UPDATE SET
           approved_selection=true,outcome_name=EXCLUDED.outcome_name,odds=EXCLUDED.odds,previous_odds=EXCLUDED.previous_odds,
           display_status=EXCLUDED.display_status,raw_payload=EXCLUDED.raw_payload,updated_at=now()
         RETURNING id`,
        [marketId, outcome.id, outcome.name, odds, previousOdds, outcome.status,
          JSON.stringify(outcome.raw)],
      );
      const outcomeId = String(savedOutcome.rows[0].id);
      outcomesSaved++;
      const oldOdds = old.rowCount && old.rows[0].odds != null ? Number(old.rows[0].odds) : null;
      if (odds !== null && odds > 1) {
        await client.query(
          `INSERT INTO tennis_event_odds_first_update
             (outcome_id,first_update_odds,first_update_at,first_update_display_status,first_update_approved_selection)
           VALUES($1,$2,now(),$3,true) ON CONFLICT(outcome_id) DO NOTHING`,
          [outcomeId, odds, outcome.status],
        );
      }
      if (odds !== null && (oldOdds === null || oldOdds !== odds)) {
        await client.query(
          "INSERT INTO tennis_event_odds_history(outcome_id,odds,observed_at) VALUES($1,$2,now())",
          [outcomeId, odds],
        );
        oddsChanged++;
      }
    }
  }

  return {
    provider: "lvbet",
    provider_event_id: fixture.id,
    event_id: eventId,
    market_diagnostics: marketDiagnostics,

    markets_saved: marketsSaved,
    outcomes_saved: outcomesSaved,
    odds_changed: oddsChanged,
  };
}

export async function syncFixtures(
  client: Client,
  fixtures: LvbetFixture[],
  marketsByFixture: Map<string, LvbetMarket[]>,
  groupNames: Map<string, string>,
  lockKey?: readonly [number, number],
  options: MarketCatalogueOptions = {},
): Promise<Row[]> {
  const results: Row[] = [];
  for (const fixture of fixtures) {
    if (lockKey) {
      try {
        const locked = await withAdvisoryXactLock(client, lockKey[0], lockKey[1], async () => syncFixture(client, fixture, marketsByFixture.get(fixture.id) ?? [], groupNames, options));
        if (!locked.locked) throw new Error("sync_lock_busy");
        results.push(locked.value as Row);
      } catch (error) {
        if (isCanonicalPairUnmatched(error)) {
          logCanonicalPairUnmatched("lvbet", fixture.id, error);
          continue;
        }
        throw error;
      }
      continue;
    }
    await client.query("BEGIN");
    try {
      results.push(await syncFixture(client, fixture, marketsByFixture.get(fixture.id) ?? [], groupNames, options));
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      if (isCanonicalPairUnmatched(error)) {
        logCanonicalPairUnmatched("lvbet", fixture.id, error);
        continue;
      }
      throw error;
    }
  }
  return results;
}
