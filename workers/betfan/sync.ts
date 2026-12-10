import type { Client } from "pg";
import { resolveCanonicalEventByParticipantNames } from "../shared/canonical-event-db";
import {
  classifyApprovedMarket,
  filterApprovedMarkets,
  marketCatalogueOptionsForFixture,
  marketStoragePayload,
  summarizeMarketCatalogue,
  type MarketCatalogueOptions,
} from "../shared/market-catalogue";

type Row = Record<string, any>;

export type BetfanSyncRow = {
  eventId: number | string;
  categoryId: number;
  categoryName?: string | null;
  names: [string, string] | string[];
  start: Date;
  tournament?: string | null;
  location?: string | null;
  event: Record<string, any>;
};

type NormalizedOutcome = {
  id: string;
  name: string;
  odds: number | null;
  status: string | null;
  raw: Record<string, any>;
};

type NormalizedMarket = {
  id: string;
  marketTypeId: string | null;
  name: string;
  label: string;
  kind: string | null;
  specifiers: Record<string, unknown>;
  status: unknown;
  raw: Record<string, any>;
  outcomes: NormalizedOutcome[];
};

function normalizeOdds(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 1.01 ? parsed : null;
}

/** Convert Betfan's game/outcome vocabulary to the provider-neutral market contract. */
export function normalizeBetfanMarkets(event: Record<string, any>): NormalizedMarket[] {
  const games = Array.isArray(event?.games) ? event.games : [];
  return games.flatMap((game: any) => {
    const id = Number(game?.gameId);
    if (!Number.isSafeInteger(id) || id <= 0) return [];
    const name = String(game?.gameName ?? "").trim();
    const gameType = game?.gameType == null ? null : String(game.gameType);
    const argument = game?.argument;
    const outcomes: NormalizedOutcome[] = (Array.isArray(game?.outcomes) ? game.outcomes : [])
      .flatMap((outcome: any) => {
        const outcomeId = Number(outcome?.outcomeId);
        if (!Number.isSafeInteger(outcomeId) || outcomeId <= 0) return [];
        return [{
          id: String(outcomeId),
          name: String(outcome?.outcomeName ?? "").trim(),
          odds: normalizeOdds(outcome?.outcomeOdds),
          status: outcome?.status == null ? null : String(outcome.status),
          raw: outcome && typeof outcome === "object" ? outcome : {},
        }];
      });
    return [{
      id: String(id),
      marketTypeId: gameType,
      name,
      label: name,
      kind: gameType,
      specifiers: argument === null || argument === undefined || String(argument).trim() === ""
        ? {} : { line: String(argument) },
      status: game?.status,
      raw: game && typeof game === "object" ? game : {},
      outcomes,
    }];
  });
}

function eventPayload(row: BetfanSyncRow): Row {
  const payload = { ...(row.event ?? {}) };
  delete payload.games;
  return {
    ...payload,
    event_id: String(row.eventId),
    event_name: String(row.event?.eventName ?? row.names.join(" - ")),
    participants: row.names,
    category_id: row.categoryId,
    category_name: row.categoryName ?? null,
    tournament_name: row.tournament ?? null,
    location: row.location ?? null,
  };
}

export async function syncFixture(
  client: Client,
  row: BetfanSyncRow,
  options: MarketCatalogueOptions = {},
): Promise<Row> {
  const names = row.names.map((name) => String(name ?? "").trim()) as [string, string];
  if (!row.eventId || names.length !== 2 || !names[0] || !names[1] ||
      !Number.isFinite(row.start?.getTime()) || names[0].toLocaleLowerCase() === names[1].toLocaleLowerCase()) {
    throw new Error("BETFAN fixture requires an event ID, two distinct participants and a valid start time");
  }

  // Betfan is a downstream provider: it must attach to one STS-seeded canonical
  // event and must never create a second player/event registry.
  const resolved = await resolveCanonicalEventByParticipantNames(client, {
    provider: "betfan",
    providerEventId: String(row.eventId),
    participantNames: names,
    scheduledAt: row.start,
    tournamentName: row.tournament ?? null,
    competitionLabel: row.categoryName ?? null,
    sourcePayload: row,
  });
  if (!resolved) {
    throw new Error("canonical_event_pair_phrase_not_found: BETFAN fixture does not match one canonical event by date and both player names");
  }

  const categoryName = row.categoryName === "WTA_125" ? "WTA" : row.categoryName ?? null;
  const tournamentName = row.tournament ?? row.location ?? null;
  const rawPayload = eventPayload(row);
  const providerEvent = await client.query(
    `INSERT INTO tennis_event_provider_ids
       (event_id,provider,provider_event_id,provider_category_id,mapping_method,confidence,is_verified,raw_payload,first_seen_at,last_seen_at)
     VALUES($1,'betfan',$2,$3,$4,0.900,FALSE,$5::jsonb,now(),now())
     ON CONFLICT(provider,provider_event_id) DO UPDATE SET
       last_seen_at=now(),provider_category_id=EXCLUDED.provider_category_id,
       mapping_method=EXCLUDED.mapping_method,confidence=EXCLUDED.confidence,
       raw_payload=EXCLUDED.raw_payload
     WHERE tennis_event_provider_ids.event_id=EXCLUDED.event_id
     RETURNING id`,
    [resolved.eventId, String(row.eventId), String(row.categoryId), resolved.method, JSON.stringify(rawPayload)],
  );
  if (providerEvent.rowCount !== 1) {
    throw new Error("provider_event_identity_conflict: BETFAN event is already linked to a different canonical event");
  }
  const providerEventId = String(providerEvent.rows[0].id);

  await client.query(
    `UPDATE tennis_events
        SET tournament_name=COALESCE($1,tournament_name),
            competition_label=COALESCE($2,competition_label),
            updated_at=now()
      WHERE id=$3`,
    [tournamentName, categoryName, resolved.eventId],
  );
  await client.query(
    "UPDATE tennis_event_outcomes SET approved_selection=false WHERE market_id IN (SELECT id FROM tennis_event_markets WHERE event_provider_id=$1)",
    [providerEventId],
  );
  await client.query(
    "UPDATE tennis_event_markets SET approved_market_kind=NULL WHERE event_provider_id=$1",
    [providerEventId],
  );

  const fixtureOptions = marketCatalogueOptionsForFixture(options, row.event);
  const markets = normalizeBetfanMarkets(row.event);
  const marketDiagnostics = summarizeMarketCatalogue(markets, fixtureOptions);
  let marketsSaved = 0;
  let outcomesSaved = 0;
  let oddsHistoryRows = 0;
  let pricedOutcomes = 0;

  for (const market of markets) {
    const approvedKind = classifyApprovedMarket(market, fixtureOptions);
    const approvedMarket = filterApprovedMarkets([market], fixtureOptions)[0] as NormalizedMarket | undefined;
    const approvedOutcomeIds = new Set((approvedMarket?.outcomes ?? []).map((outcome) => outcome.id));
    const savedMarket = await client.query(
      `INSERT INTO tennis_event_markets
         (event_provider_id,provider_market_id,market_type_id,market_name,market_type_name,market_kind,
          approved_market_kind,specifiers,raw_payload,updated_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,now())
       ON CONFLICT(event_provider_id,provider_market_id) DO UPDATE SET
         market_type_id=EXCLUDED.market_type_id,market_name=EXCLUDED.market_name,
         market_type_name=EXCLUDED.market_type_name,market_kind=EXCLUDED.market_kind,
         approved_market_kind=EXCLUDED.approved_market_kind,specifiers=EXCLUDED.specifiers,
         raw_payload=EXCLUDED.raw_payload,updated_at=now()
       RETURNING id`,
      [
        providerEventId, market.id, market.marketTypeId, market.name, market.label, market.kind,
        approvedKind, JSON.stringify(market.specifiers), JSON.stringify(marketStoragePayload({
          status: market.status, raw: market.raw,
        })),
      ],
    );
    if (savedMarket.rowCount !== 1) throw new Error("BETFAN market upsert did not return an ID");
    const marketId = String(savedMarket.rows[0].id);
    marketsSaved++;

    for (const outcome of market.outcomes) {
      const previous = await client.query(
        "SELECT id,odds FROM tennis_event_outcomes WHERE market_id=$1 AND provider_outcome_id=$2",
        [marketId, outcome.id],
      );
      const savedOutcome = await client.query(
        `INSERT INTO tennis_event_outcomes
           (market_id,provider_outcome_id,approved_selection,outcome_name,odds,previous_odds,display_status,raw_payload,updated_at)
         VALUES($1,$2,$3,$4,$5,NULL,$6,$7::jsonb,now())
         ON CONFLICT(market_id,provider_outcome_id) DO UPDATE SET
           approved_selection=EXCLUDED.approved_selection,outcome_name=EXCLUDED.outcome_name,
           odds=EXCLUDED.odds,previous_odds=EXCLUDED.previous_odds,
           display_status=EXCLUDED.display_status,raw_payload=EXCLUDED.raw_payload,updated_at=now()
         RETURNING id`,
        [marketId, outcome.id, approvedOutcomeIds.has(outcome.id), outcome.name, outcome.odds, outcome.status, JSON.stringify(outcome.raw)],
      );
      if (savedOutcome.rowCount !== 1) throw new Error("BETFAN outcome upsert did not return an ID");
      outcomesSaved++;
      if (outcome.odds !== null) {
        pricedOutcomes++;
        const oldOdds = previous.rowCount && previous.rows[0].odds != null ? Number(previous.rows[0].odds) : null;
        await client.query(
          `INSERT INTO tennis_event_odds_first_update
             (outcome_id,first_update_odds,first_update_at,first_update_display_status,first_update_approved_selection)
           VALUES($1,$2,now(),$3,$4) ON CONFLICT(outcome_id) DO NOTHING`,
          [savedOutcome.rows[0].id, outcome.odds, outcome.status, approvedOutcomeIds.has(outcome.id)],
        );
        if (oldOdds === null || oldOdds !== outcome.odds) {
          const history = await client.query(
            `INSERT INTO tennis_event_odds_history(outcome_id,odds,observed_at)
             VALUES($1,$2,now()) RETURNING id`,
            [savedOutcome.rows[0].id, outcome.odds],
          );
          oddsHistoryRows += Number(history.rowCount ?? 0);
        }
      }
    }
  }

  return {
    provider: "betfan",
    provider_event_id: String(row.eventId),
    event_id: resolved.eventId,
    mapping_method: resolved.method,
    markets_saved: marketsSaved,
    outcomes_saved: outcomesSaved,
    priced_outcomes: pricedOutcomes,
    odds_history_rows: oddsHistoryRows,
    market_diagnostics: marketDiagnostics,
  };
}

export async function syncFixtures(
  client: Client,
  rows: BetfanSyncRow[],
  options: MarketCatalogueOptions = {},
): Promise<Row> {
  const results: Row[] = [];
  const skipped: Row[] = [];
  for (const row of rows) {
    await client.query("BEGIN");
    try {
      await client.query("SELECT pg_advisory_xact_lock(20261203, 1)");
      results.push(await syncFixture(client, row, options));
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("canonical_event_pair_phrase_not_found")) {
        skipped.push({ provider_event_id: String(row.eventId), reason: "canonical_event_unmatched" });
        continue;
      }
      if (message.includes("canonical_event_name_context_ambiguous")) {
        skipped.push({ provider_event_id: String(row.eventId), reason: "canonical_event_ambiguous" });
        continue;
      }
      if (message.includes("provider_event_identity_conflict")) {
        skipped.push({ provider_event_id: String(row.eventId), reason: "canonical_mapping_conflict" });
        continue;
      }
      throw error;
    }
  }
  return {
    events_saved: results.length,
    markets_saved: results.reduce((sum, item) => sum + Number(item.markets_saved ?? 0), 0),
    outcomes_saved: results.reduce((sum, item) => sum + Number(item.outcomes_saved ?? 0), 0),
    priced_outcomes: results.reduce((sum, item) => sum + Number(item.priced_outcomes ?? 0), 0),
    odds_history_rows: results.reduce((sum, item) => sum + Number(item.odds_history_rows ?? 0), 0),
    canonical_events_matched: results.length,
    canonical_events_unmatched: skipped.filter(item => item.reason === "canonical_event_unmatched").length,
    canonical_events_ambiguous: skipped.filter(item => item.reason === "canonical_event_ambiguous").length,
    canonical_mapping_conflicts: skipped.filter(item => item.reason === "canonical_mapping_conflict").length,
    skipped,
    results,
  };
}
