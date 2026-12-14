import type { Client } from "pg";
import { resolveCanonicalEventByParticipantNames, reopenChangedProviderEventReview } from "../shared/canonical-event-db";
import { isGenericPlayerPlaceholder, tryResolveCanonicalPlayer } from "../shared/player-identity";
import { classifyApprovedMarket, filterApprovedMarkets, marketCatalogueOptionsForFixture, marketStoragePayload, summarizeMarketCatalogue, type MarketCatalogueOptions } from "../shared/market-catalogue";

type Row = Record<string, any>;
type Participant = string | Row;
type Fixture = Row & { id: string; participants: Participant[] };
type Market = Row & { id: string; outcomes?: Row[] };

export function normalizeName(value: unknown): string {
  return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}
function participantFields(value: Participant): { name: string; providerId: string | null; slug: string | null } {
  if (typeof value === "string") return { name: value.trim(), providerId: null, slug: null };
  const name = String(value.participantName ?? value.name ?? value.displayName ?? value.title ?? "").trim();
  const rawId = value.participantId ?? value.playerId ?? value.competitorId ?? value.id;
  return { name, providerId: rawId == null || String(rawId).trim() === "" ? null : String(rawId), slug: value.slug ?? value.seoName ?? value.urlSlug ?? null };
}
export function startDate(value: unknown): Date {
  const numeric = Number(value);
  const date = Number.isFinite(numeric)
    ? new Date(Math.abs(numeric) > 10_000_000_000 ? numeric : numeric * 1000)
    : new Date(String(value));
  if (!Number.isFinite(date.getTime())) throw new Error("Fixture has invalid startDatetime");
  return date;
}
export function numericOdds(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export async function syncFixture(client: Client, fixture: Fixture, markets: Market[], options: MarketCatalogueOptions = {}): Promise<Row> {
  if (!fixture?.id || !Array.isArray(fixture.participants) || fixture.participants.length !== 2) {
    throw new Error("Only two-participant singles fixtures are supported");
  }
  const scheduledAt = startDate(fixture.startDatetime);
  if (scheduledAt.getTime() <= Date.now()) throw new Error("eFortuna fixture is not upcoming");
  const fixtureOptions = marketCatalogueOptionsForFixture(options, fixture);
const marketDiagnostics = summarizeMarketCatalogue(markets, fixtureOptions);
  markets = filterApprovedMarkets(markets, fixtureOptions);
  const participantDetails = fixture.participants.map(participantFields) as [
    ReturnType<typeof participantFields>, ReturnType<typeof participantFields>
  ];
  const participantNames = participantDetails.map(participant => participant.name) as [string, string];
  const sharedExternalIds = [
    ...(Array.isArray(fixture.sportradarIds) ? fixture.sportradarIds : []),
    ...((fixture as Row).raw && Array.isArray((fixture as Row).raw.sportradarIds)
      ? (fixture as Row).raw.sportradarIds : []),
  ].filter((value: unknown) => value != null && String(value).trim()).map(String);
  const eventIdentityPayload = {
    ...fixture,
    ...(sharedExternalIds.length ? { sportradarIds: sharedExternalIds } : {}),
  };
  // Bookmaker feeds may attach IDs/names only to an existing canonical profile.
  // Never create a player from eFortuna data; initials remain review-only.
  const identityContext = {
    provider_event_id: String(fixture.id),
    scheduled_at: scheduledAt.toISOString(),
    tournament_name: fixture.tournamentSeoName ?? fixture.tournamentName ?? null,
    competition_label: fixture.categorySeoName ?? fixture.categoryName ?? null,
    participant_names: participantNames,
  };
  const resolvedPlayers = await Promise.all(participantDetails.map(participant => {
    // Placeholder labels are valid event participants for Sportradar matching,
    // but must never be sent to the player identity resolver.
    if (isGenericPlayerPlaceholder(participant.name)) return Promise.resolve(null);
    return tryResolveCanonicalPlayer(client, {
      name: participant.name,
      provider: "efortuna",
      providerPlayerId: participant.providerId,
      providerName: participant.name,
      providerSlug: participant.slug,
      sourceContext: identityContext,
      createIfMissing: false,
      scheduledAt,
      tournamentName: fixture.tournamentSeoName ?? fixture.tournamentName ?? null,
      competitionLabel: fixture.categorySeoName ?? fixture.categoryName ?? null,
      deferIdentityReview: true,
    });
  }));
  let contextualEvent: Awaited<ReturnType<typeof resolveCanonicalEventByParticipantNames>>;
  try {
    contextualEvent = await resolveCanonicalEventByParticipantNames(client, {
      provider: "efortuna",
      providerEventId: String(fixture.id),
      participantNames,
      scheduledAt,
      tournamentName: fixture.tournamentSeoName ?? fixture.tournamentName ?? null,
      competitionLabel: fixture.categorySeoName ?? fixture.categoryName ?? null,
      sourcePayload: eventIdentityPayload,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.startsWith("admin_manual_identity_mapping_conflict") &&
        !message.startsWith("provider_event_identity_conflict")) throw error;
    await reopenChangedProviderEventReview(client, {
      provider: "efortuna",
      providerEventId: String(fixture.id),
      observedFixture: {
        ...fixture,
        participant_a_name: participantNames[0],
        participant_b_name: participantNames[1],
        scheduled_at: scheduledAt.toISOString(),
        tournament_name: fixture.tournamentSeoName ?? fixture.tournamentName ?? null,
        competition_label: fixture.categorySeoName ?? fixture.categoryName ?? null,
      },
      reason: "provider_event_payload_changed_after_manual_approval",
    });
    return { provider: "efortuna", provider_event_id: String(fixture.id), event_id: null,
      status: "identity_review_reopened", markets_saved: 0, outcomes_saved: 0, odds_changed: 0 };
  }
  if (!contextualEvent) {
    return { provider: "efortuna", provider_event_id: String(fixture.id), event_id: null,
      status: "unresolved_fixture_identity", resolved_player_ids: resolvedPlayers,
      markets_saved: 0, outcomes_saved: 0, odds_changed: 0 };
  }
  const resolvedEvent = contextualEvent;
  const eventId = resolvedEvent.eventId;

  const providerEvent = await client.query(
    `INSERT INTO tennis_event_provider_ids(event_id,provider,provider_event_id,provider_category_id,provider_tournament_id,provider_slug,source_url,mapping_method,confidence,is_verified,raw_payload,last_seen_at)
     VALUES($1,'efortuna',$2,$3,$4,$5,$6,$7,1.0,false,$8::jsonb,now())
     ON CONFLICT(provider,provider_event_id) DO UPDATE SET
       last_seen_at=now(),provider_category_id=EXCLUDED.provider_category_id,
       provider_tournament_id=EXCLUDED.provider_tournament_id,provider_slug=EXCLUDED.provider_slug,
       source_url=EXCLUDED.source_url,raw_payload=EXCLUDED.raw_payload
     RETURNING id`,
    [eventId, String(fixture.id), fixture.categoryId == null ? null : String(fixture.categoryId),
      fixture.tournamentId == null ? null : String(fixture.tournamentId), fixture.seoName ?? null,
      `https://www.efortuna.pl/zaklady-bukmacherskie/tenis`, resolvedEvent.method, JSON.stringify(fixture)],
  );
  const providerEventId = String(providerEvent.rows[0].id);
  await client.query("UPDATE tennis_event_outcomes SET approved_selection=false WHERE market_id IN (SELECT id FROM tennis_event_markets WHERE event_provider_id=$1)", [providerEventId]);
  await client.query(
    `UPDATE tennis_events SET tournament_name=COALESCE($1,tournament_name),
     competition_label=COALESCE($2,competition_label),updated_at=now() WHERE id=$3`,
    [fixture.tournamentSeoName ?? null, fixture.categorySeoName ?? null, eventId],
  );

  await client.query("UPDATE tennis_event_markets SET approved_market_kind=NULL WHERE event_provider_id=$1", [providerEventId]);

  let marketsSaved = 0, outcomesSaved = 0, oddsChanged = 0;
  for (const market of markets) {
    if (market?.id == null) continue;
    const savedMarket = await client.query(
      `INSERT INTO tennis_event_markets(event_provider_id,provider_market_id,market_type_id,market_name,market_type_name,market_kind,approved_market_kind,specifiers,raw_payload,updated_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,now())
       ON CONFLICT(event_provider_id,provider_market_id) DO UPDATE SET market_type_id=EXCLUDED.market_type_id,
       market_name=EXCLUDED.market_name,market_type_name=EXCLUDED.market_type_name,market_kind=EXCLUDED.market_kind,approved_market_kind=EXCLUDED.approved_market_kind,
       specifiers=EXCLUDED.specifiers,raw_payload=EXCLUDED.raw_payload,updated_at=now() RETURNING id`,
      [providerEventId, String(market.id), market.marketTypeId == null ? null : String(market.marketTypeId),
        market.name ?? null, market.marketTypeName ?? null, market.kind ?? null, classifyApprovedMarket(market, fixtureOptions),
        JSON.stringify(market.specifiers ?? {}), JSON.stringify(marketStoragePayload(market))],
    );
    const marketId = String(savedMarket.rows[0].id);
    marketsSaved++;
    for (const outcome of market.outcomes ?? []) {
      if (outcome?.id == null) continue;
      const odds = numericOdds(outcome.odds);
      const previousOdds = numericOdds(outcome.previousOdds);
      const old = await client.query(
        "SELECT odds FROM tennis_event_outcomes WHERE market_id=$1 AND provider_outcome_id=$2",
        [marketId, String(outcome.id)],
      );
      const savedOutcome = await client.query(
        `INSERT INTO tennis_event_outcomes(market_id,provider_outcome_id,approved_selection,outcome_name,odds,previous_odds,display_status,raw_payload,updated_at)
         VALUES($1,$2,true,$3,$4,$5,$6,$7::jsonb,now())
         ON CONFLICT(market_id,provider_outcome_id) DO UPDATE SET approved_selection=true,outcome_name=EXCLUDED.outcome_name,odds=EXCLUDED.odds,
         previous_odds=EXCLUDED.previous_odds,display_status=EXCLUDED.display_status,raw_payload=EXCLUDED.raw_payload,updated_at=now()
         RETURNING id`,
        [marketId, String(outcome.id), String(outcome.name ?? outcome.longName ?? ""), odds, previousOdds,
          outcome.displayType == null ? null : String(outcome.displayType), JSON.stringify(outcome)],
      );
      const outcomeId = String(savedOutcome.rows[0].id);
      outcomesSaved++;
      const oldOdds = old.rowCount && old.rows[0].odds != null ? Number(old.rows[0].odds) : null;
      if (odds != null && odds > 1) {
        await client.query(
          `INSERT INTO tennis_event_odds_first_update
             (outcome_id,first_update_odds,first_update_at,first_update_display_status,first_update_approved_selection)
           VALUES($1,$2,now(),$3,true) ON CONFLICT(outcome_id) DO NOTHING`,
          [outcomeId, odds, outcome.displayType == null ? null : String(outcome.displayType)],
        );
      }
      if (odds != null && odds > 1 && (oldOdds == null || oldOdds !== odds)) {
        await client.query(
          "INSERT INTO tennis_event_odds_history(outcome_id,odds,observed_at) VALUES($1,$2,now())",
          [outcomeId, odds],
        );
        oddsChanged++;
      }
    }
  }
  return { provider: "efortuna", provider_event_id: String(fixture.id), event_id: eventId,
    market_diagnostics: marketDiagnostics,

    markets_saved: marketsSaved, outcomes_saved: outcomesSaved, odds_changed: oddsChanged };
}


export async function planSyncFixtures(client: Client, fixtures: Fixture[], marketsByFixture: Map<string, Market[]>): Promise<Row[]> {
  const plans: Row[] = [];
  for (const fixture of fixtures) {
    const scheduledAt = startDate(fixture.startDatetime);
    const playerPlans: Row[] = [];
    const playerIds: string[] = [];
    for (const participant of fixture.participants) {
      const fields = participantFields(participant);
      const normalized = normalizeName(fields.name);
      let playerId: string | null = null;
      let resolution = "new_player";
      if (fields.providerId) {
        const linked = await client.query(
          "SELECT player_id FROM tennis_player_provider_ids WHERE provider='efortuna' AND provider_player_id=$1",
          [fields.providerId],
        );
        if (linked.rowCount) {
          playerId = String(linked.rows[0].player_id);
          resolution = "provider_id";
        }
      }
      if (!playerId) {
        const aliases = await client.query(
          "SELECT DISTINCT player_id FROM tennis_player_aliases WHERE normalized_alias=$1 AND status='confirmed'",
          [normalized],
        );
        const ids = [...new Set(aliases.rows.map((r: Row) => String(r.player_id)))];
        if (ids.length === 1) {
          playerId = ids[0];
          resolution = "exact_alias";
        } else if (ids.length > 1) {
          resolution = "ambiguous_new_player_review";
        }
      }
      playerPlans.push({ name: fields.name, resolution, existing_player_id: playerId });
      if (playerId) playerIds.push(playerId);
    }
    const providerEvent = await client.query(
      "SELECT id,event_id FROM tennis_event_provider_ids WHERE provider='efortuna' AND provider_event_id=$1",
      [String(fixture.id)],
    );
    let eventId: string | null = providerEvent.rowCount ? String(providerEvent.rows[0].event_id) : null;
    let eventAction = eventId ? "update_existing_provider_event" : "find_or_create_event";
    if (!eventId && playerIds.length === 2 && playerIds[0] !== playerIds[1]) {
      const [a,b] = [...playerIds].sort();
      const candidates = await client.query(
        `SELECT id FROM tennis_events
         WHERE ((player_a_id=$1 AND player_b_id=$2) OR (player_a_id=$2 AND player_b_id=$1))
           AND (scheduled_at AT TIME ZONE 'UTC')::date =
               ($3::timestamptz AT TIME ZONE 'UTC')::date`,
        [a,b,scheduledAt],
      );
      if (candidates.rowCount === 1) {
        eventId = String(candidates.rows[0].id);
        eventAction = "reuse_matching_event";
      } else {
        eventAction = candidates.rows.length > 1 ? "create_event_ambiguous_match" : "create_event";
      }
    }
    const providerEventId = providerEvent.rowCount ? String(providerEvent.rows[0].id) : null;
    let marketsInsert = 0, marketsUpdate = 0, outcomesInsert = 0, outcomesUpdate = 0, oddsHistoryInsert = 0;
    for (const market of marketsByFixture.get(String(fixture.id)) ?? []) {
      if (market?.id == null) continue;
      let marketId: string | null = null;
      if (providerEventId) {
        const existingMarket = await client.query(
          "SELECT id FROM tennis_event_markets WHERE event_provider_id=$1 AND provider_market_id=$2",
          [providerEventId, String(market.id)],
        );
        if (existingMarket.rowCount) marketId = String(existingMarket.rows[0].id);
      }
      if (marketId) marketsUpdate++; else marketsInsert++;
      for (const outcome of market.outcomes ?? []) {
        if (outcome?.id == null) continue;
        const odds = numericOdds(outcome.odds);
        let oldOdds: number | null = null;
        if (marketId) {
          const old = await client.query(
            "SELECT odds FROM tennis_event_outcomes WHERE market_id=$1 AND provider_outcome_id=$2",
            [marketId, String(outcome.id)],
          );
          if (old.rowCount) {
            outcomesUpdate++;
            oldOdds = old.rows[0].odds == null ? null : Number(old.rows[0].odds);
          } else outcomesInsert++;
        } else outcomesInsert++;
        if (odds != null && odds > 1 && (oldOdds == null || oldOdds !== odds)) oddsHistoryInsert++;
      }
    }
    plans.push({
      provider_event_id: String(fixture.id),
      fixture_name: fixture.name ?? null,
      scheduled_at: scheduledAt.toISOString(),
      players: playerPlans,
      event_action: eventAction,
      existing_event_id: eventId,
      markets: { insert: marketsInsert, update: marketsUpdate },
      outcomes: { insert: outcomesInsert, update: outcomesUpdate },
      odds_history_rows_to_insert: oddsHistoryInsert,
    });
  }
  return plans;
}

export async function syncFixtures(client: Client, fixtures: Fixture[], marketsByFixture: Map<string, Market[]>, options: MarketCatalogueOptions = {}): Promise<Row[]> {
  const results: Row[] = [];
  for (const fixture of fixtures) {
    await client.query("BEGIN");
    try {
      results.push(await syncFixture(client, fixture, marketsByFixture.get(String(fixture.id)) ?? [], options));
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
  return results;
}
