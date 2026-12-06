import type { Client } from "pg";
import { withAdvisoryXactLock } from "../shared/advisory-lock";
import { resolveCanonicalPlayer } from "../shared/player-identity";
import { classifyApprovedMarket, filterApprovedMarkets, marketCatalogueOptionsForFixture, marketStoragePayload, summarizeMarketCatalogue, type MarketCatalogueOptions } from "../shared/market-catalogue";
import { normalizeName, type LvbetFixture, type LvbetMarket } from "./normalization";

type Row = Record<string, any>;

async function resolvePlayer(client: Client, name: string, sourceContext: Row): Promise<string> {
  return resolveCanonicalPlayer(client, {
    name, provider: "lvbet", sourceContext,
  });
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
const approvedOutcomeKeys = new Set(markets.flatMap((market) => (market.outcomes ?? []).map((outcome) => String(market.id) + ":" + String(outcome.id))));
markets = filterApprovedMarkets(markets, fixtureOptions);
  if (!Number.isFinite(scheduledAt.getTime())) throw new Error("LVBet fixture has invalid date");

  const homePlayer = await resolvePlayer(client, fixture.home, fixture.raw);
  const awayPlayer = await resolvePlayer(client, fixture.away, fixture.raw);
  if (homePlayer === awayPlayer) throw new Error("LVBet fixture resolves to the same canonical player twice");
  const [playerA, playerB] = [homePlayer, awayPlayer].sort();
  const categoryName = fixture.categoryId ? groupNames.get(fixture.categoryId) ?? null : null;
  const tournamentName = fixture.tournamentId ? groupNames.get(fixture.tournamentId) ?? null : null;

  const existing = await client.query(
    "SELECT event_id FROM tennis_event_provider_ids WHERE provider='lvbet' AND provider_event_id=$1",
    [fixture.id],
  );
  let eventId: string;
  if (existing.rowCount) {
    eventId = String(existing.rows[0].event_id);
  } else {
    const candidates = await client.query(
      `SELECT id FROM tennis_events WHERE player_a_id=$1 AND player_b_id=$2
       AND scheduled_at BETWEEN $3::timestamptz-interval '12 hours' AND $3::timestamptz+interval '12 hours'
       ORDER BY abs(extract(epoch FROM (scheduled_at-$3::timestamptz))) LIMIT 2`,
      [playerA, playerB, scheduledAt],
    );
    if (candidates.rowCount === 1) {
      eventId = String(candidates.rows[0].id);
    } else {
      const created = await client.query(
        `INSERT INTO tennis_events(player_a_id,player_b_id,scheduled_at,tournament_name,competition_label,status,metadata)
         VALUES($1,$2,$3,$4,$5,'scheduled',$6::jsonb) RETURNING id`,
        [playerA, playerB, scheduledAt, tournamentName, categoryName,
          JSON.stringify({ source: "lvbet", event_name: fixture.name })],
      );
      eventId = String(created.rows[0].id);
    }
  }

  const providerEvent = await client.query(
    `INSERT INTO tennis_event_provider_ids
     (event_id,provider,provider_event_id,provider_category_id,provider_tournament_id,source_url,mapping_method,confidence,is_verified,raw_payload,last_seen_at)
     VALUES($1,'lvbet',$2,$3,$4,'https://lvbet.pl/','player_pair_time',1.0,false,$5::jsonb,now())
     ON CONFLICT(provider,provider_event_id) DO UPDATE SET
       last_seen_at=now(),provider_category_id=EXCLUDED.provider_category_id,
       provider_tournament_id=EXCLUDED.provider_tournament_id,
       source_url=EXCLUDED.source_url,raw_payload=EXCLUDED.raw_payload
     RETURNING id`,
    [eventId, fixture.id, fixture.categoryId, fixture.tournamentId, JSON.stringify(fixture.raw)],
  );
  const providerEventId = String(providerEvent.rows[0].id);
  await client.query("UPDATE tennis_event_outcomes SET approved_selection=false WHERE market_id IN (SELECT id FROM tennis_event_markets WHERE event_provider_id=$1)", [providerEventId]);

  await client.query(
    `UPDATE tennis_events SET scheduled_at=$1,
     tournament_name=COALESCE($2,tournament_name),
     competition_label=COALESCE($3,competition_label),
     updated_at=now() WHERE id=$4`,
    [scheduledAt, tournamentName, categoryName, eventId],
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
      const locked = await withAdvisoryXactLock(client, lockKey[0], lockKey[1], async () => syncFixture(client, fixture, marketsByFixture.get(fixture.id) ?? [], groupNames, options));
      if (!locked.locked) throw new Error("sync_lock_busy");
      results.push(locked.value as Row);
      continue;
    }
    await client.query("BEGIN");
    try {
      results.push(await syncFixture(client, fixture, marketsByFixture.get(fixture.id) ?? [], groupNames, options));
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
  return results;
}
