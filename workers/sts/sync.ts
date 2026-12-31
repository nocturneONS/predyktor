import type { Client } from "pg";
import { upsertProviderEventMapping } from "../shared/provider-event-mapping";
import { resolveOrCreateCanonicalEvent, resolveCanonicalEventByExternalId, resolveCanonicalEventByParticipantNames, reopenChangedProviderEventReview } from "../shared/canonical-event-db";
import { withAdvisoryXactLock } from "../shared/advisory-lock";
import { tryResolveCanonicalPlayer } from "../shared/player-identity";
import { classifyApprovedMarket, filterApprovedMarkets, marketCatalogueOptionsForFixture, marketStoragePayload, summarizeMarketCatalogue, type MarketCatalogueOptions } from "../shared/market-catalogue";
import { isUnitedCup, nameLookupCandidates, normalizeName, type StsFixture, type StsMarket } from "./normalization";

type Row = Record<string, any>;

async function resolvePlayer(
  client: Client,
  name: string,
  sourceContext: Row,
  providerPlayerId: string | null | undefined,
  context: { opponentId?: string | null; scheduledAt?: Date; tournamentName?: string | null; competitionLabel?: string | null; deferIdentityReview?: boolean } = {},
): Promise<string | null> {
  const tokens = normalizeName(name).split(" ").filter(Boolean);
  if (tokens.length < 2) {
    throw new Error("STS player identity requires at least two name tokens");
  }
  // STS is not a canonical identity source. Exact names and confirmed aliases
  // may resolve to established profiles without archive IDs; contextual
  // fallback requires a known opponent and a unique existing event candidate.
  return tryResolveCanonicalPlayer(client, {
    name, provider: "sts", providerPlayerId: providerPlayerId ?? null,
    providerName: name, sourceContext, createIfMissing: false,
    contextualOpponentId: context.opponentId ?? null,
    scheduledAt: context.scheduledAt ?? null,
    tournamentName: context.tournamentName ?? null,
    competitionLabel: context.competitionLabel ?? null,
    deferIdentityReview: context.deferIdentityReview ?? false,
  });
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

// Provider RLS policies verify ownership of odds rows by joining the persisted
// outcome. Rows inserted earlier in the same statement are invisible to those
// policy subqueries, so outcomes, first odds and odds history are written in
// separate statements inside the fixture transaction.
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
  ")",
  "SELECT u.id,u.odds,e.old_odds,i.display_status,i.approved_selection",
  "FROM upserted u",
  "JOIN existing e ON e.market_id=u.market_id AND e.provider_outcome_id=u.provider_outcome_id",
  "JOIN input i ON i.market_id=u.market_id AND i.provider_outcome_id=u.provider_outcome_id",
].join("\n");

const INSERT_FIRST_ODDS_SQL = [
  "INSERT INTO tennis_event_odds_first_update",
  "  (outcome_id,first_update_odds,first_update_at,first_update_display_status,first_update_approved_selection)",
  "SELECT x.id,x.odds,now(),x.display_status,x.approved_selection",
  "FROM jsonb_to_recordset($1::jsonb) AS x(id bigint, odds numeric, display_status text, approved_selection boolean)",
  "WHERE x.odds > 1",
  "ON CONFLICT(outcome_id) DO NOTHING",
].join("\n");

const INSERT_ODDS_HISTORY_SQL = [
  "INSERT INTO tennis_event_odds_history(outcome_id,odds,observed_at)",
  "SELECT x.id,x.odds,now()",
  "FROM jsonb_to_recordset($1::jsonb) AS x(id bigint, odds numeric, old_odds numeric)",
  "WHERE x.odds > 1 AND (x.old_odds IS NULL OR x.old_odds <> x.odds)",
  "RETURNING outcome_id",
].join("\n");

// Guarded mapping rejections that concern one fixture's identity. They are
// skipped for that fixture (and counted) instead of failing the whole batch.
const MAPPING_GUARD_REJECTIONS = [
  "provider_mapping_event_date_mismatch",
  "provider_mapping_player_pair_mismatch",
  "canonical_event_provider_collision",
  "provider_mapping_relink_source_is_shared",
  "provider_mapping_relink_identity_mismatch",
];

export async function syncFixture(
  client: Client,
  fixture: StsFixture,
  markets: StsMarket[],
  options: MarketCatalogueOptions = {},
): Promise<Row> {
  if (!fixture?.id || fixture.participants.length !== 2) {
    throw new Error("Only two-participant STS singles fixtures are supported");
  }
  const scheduledAt = new Date(fixture.startDatetime);
const fixtureOptions = marketCatalogueOptionsForFixture(options, fixture);
const marketDiagnostics = summarizeMarketCatalogue(markets, fixtureOptions);
markets = filterApprovedMarkets(markets, fixtureOptions);
  if (!Number.isFinite(scheduledAt.getTime())) throw new Error("STS fixture has invalid date");

  // Resolve participants only against historical archive-backed identities.
  // Keep the full source fixture in both review records so the admin can decide
  // both sides without losing date, tournament or provider-event context.
  const identityContext = {
    ...fixture.raw,
    provider_event_id: String(fixture.id),
    fixture: {
      participant_a_name: fixture.home,
      participant_b_name: fixture.away,
      scheduled_at: scheduledAt.toISOString(),
      tournament_name: fixture.tournamentName ?? null,
      competition_label: fixture.categoryName ?? null,
      provider_event_id: String(fixture.id),
      fixture_name: fixture.name ?? null,
    },
  };
  const homeProviderPlayerId = fixture.raw?.H?.i == null ? null : String(fixture.raw.H.i);
  const awayProviderPlayerId = fixture.raw?.A?.i == null ? null : String(fixture.raw.A.i);
  let homePlayer = await resolvePlayer(client, fixture.home, identityContext, homeProviderPlayerId, { deferIdentityReview: true });
  let awayPlayer = await resolvePlayer(client, fixture.away, identityContext, awayProviderPlayerId, { deferIdentityReview: true });

  // When one participant is already known, resolve the other using the unique
  // canonical event context. This handles full-name ordering and middle-name
  // variants without promoting a partial name to a global alias.
  if (homePlayer && !awayPlayer) {
    awayPlayer = await resolvePlayer(client, fixture.away, identityContext, awayProviderPlayerId, {
      opponentId: homePlayer, scheduledAt, tournamentName: fixture.tournamentName ?? null,
      competitionLabel: fixture.categoryName ?? null,
    });
  } else if (awayPlayer && !homePlayer) {
    homePlayer = await resolvePlayer(client, fixture.home, identityContext, homeProviderPlayerId, {
      opponentId: awayPlayer, scheduledAt, tournamentName: fixture.tournamentName ?? null,
      competitionLabel: fixture.categoryName ?? null,
    });
  } else if (!homePlayer && !awayPlayer) {
    // Persist both unresolved identities only after the non-mutating first pass
    // has confirmed that neither side can be identified.
    homePlayer = await resolvePlayer(client, fixture.home, identityContext, homeProviderPlayerId);
    awayPlayer = await resolvePlayer(client, fixture.away, identityContext, awayProviderPlayerId);
  }
  if (homePlayer && awayPlayer && homePlayer === awayPlayer) {
    throw new Error("STS fixture resolves to the same canonical player twice");
  }

  // United Cup to mecze ATP i WTA w jednym turnieju. Cykl bierzemy z rankingu zawodników; model i rozliczenie czytają go z competition_label.
  if (isUnitedCup(fixture.categoryName) && (homePlayer || awayPlayer)) {
    const tours = (await client.query("SELECT DISTINCT ranking_tour FROM public.tennis_players WHERE id = ANY($1::uuid[]) AND ranking_tour IN ('ATP','WTA')", [[homePlayer, awayPlayer].filter(Boolean)])).rows;
    if (tours.length === 1) fixture = { ...fixture, categoryName: String(tours[0].ranking_tour) };
  }

  let resolvedEvent:
    | Awaited<ReturnType<typeof resolveOrCreateCanonicalEvent>>
    | Awaited<ReturnType<typeof resolveCanonicalEventByExternalId>>
    | Awaited<ReturnType<typeof resolveCanonicalEventByParticipantNames>>
    | null = null;
  try {
    // Event identity is independent from player-profile completeness. When one
    // participant remains unresolved, a unique shared external ID (or a strict
    // two-name + Warsaw-date match) may still attach this provider fixture to an
    // already corroborated canonical event. The unresolved player review stays open.
    if (!homePlayer || !awayPlayer) {
      resolvedEvent = await resolveCanonicalEventByParticipantNames(client, {
        provider: "sts",
        providerEventId: String(fixture.id),
        participantNames: [fixture.home, fixture.away],
        scheduledAt,
        tournamentName: fixture.tournamentName ?? null,
        competitionLabel: fixture.categoryName ?? null,
        sourcePayload: fixture.raw ?? {},
      });
    }

    // Preserve the established two-player path when both identities are known.
    // It may create a canonical event only under the existing STS safeguards.
    if (!resolvedEvent && homePlayer && awayPlayer) {
      const externalEventId = String(fixture.raw?.sid ?? "").trim();
      const externalEvent = externalEventId
        ? await resolveCanonicalEventByExternalId(client, {
            provider: "sts",
            providerEventId: String(fixture.id),
            externalEventId,
            scheduledAt,
            playerIds: [homePlayer, awayPlayer],
            tournamentName: fixture.tournamentName ?? null,
          })
        : null;
      resolvedEvent = externalEvent ?? await resolveOrCreateCanonicalEvent(client, {
        provider: "sts",
        providerEventId: String(fixture.id),
        playerIds: [homePlayer, awayPlayer],
        playerNames: [fixture.home, fixture.away],
        scheduledAt,
        tournamentName: fixture.tournamentName ?? null,
        competitionLabel: fixture.categoryName ?? null,
        sourcePayload: { fixture_name: fixture.name ?? null },
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.startsWith("admin_manual_identity_mapping_conflict") &&
        !message.startsWith("provider_event_identity_conflict")) throw error;
    await reopenChangedProviderEventReview(client, {
      provider: "sts",
      providerEventId: String(fixture.id),
      observedFixture: {
        ...fixture.raw,
        fixture_name: fixture.name ?? null,
        participant_a_name: fixture.home,
        participant_b_name: fixture.away,
        scheduled_at: scheduledAt.toISOString(),
        tournament_name: fixture.tournamentName ?? null,
        competition_label: fixture.categoryName ?? null,
      },
      reason: "provider_event_payload_changed_after_manual_approval",
    });
    return { provider: "sts", provider_event_id: String(fixture.id), event_id: null,
      status: "identity_review_reopened", markets_saved: 0, outcomes_saved: 0, odds_changed: 0 };
  }

  if (!resolvedEvent) {
    return {
      provider: "sts",
      provider_event_id: fixture.id,
      event_id: null,
      status: "unresolved_player_identity",
      unresolved_players: [
        ...(!homePlayer ? [fixture.home] : []),
        ...(!awayPlayer ? [fixture.away] : []),
      ],
      markets_saved: 0,
      outcomes_saved: 0,
      odds_changed: 0,
    };
  }
  const eventId = resolvedEvent.eventId;

  const mappingPlayerIds = "playerIds" in resolvedEvent ? resolvedEvent.playerIds : [homePlayer, awayPlayer];
  let providerEventId: string;
  await client.query("SAVEPOINT sts_provider_mapping");
  try {
    providerEventId = await upsertProviderEventMapping(client, {
      eventId,
      providerEventId: String(fixture.id),
      playerIds: mappingPlayerIds,
      scheduledAt,
      providerCategoryId: fixture.categoryId,
      providerTournamentId: fixture.tournamentId,
      sourceUrl: "https://sts.pl/",
      mappingMethod: resolvedEvent.method,
      confidence: 1,
      isVerified: false,
      rawPayload: { ...fixture.raw, H: { n: fixture.home }, A: { n: fixture.away }, category_id: fixture.categoryId, tournament_id: fixture.tournamentId },
    });
    await client.query("RELEASE SAVEPOINT sts_provider_mapping");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const rejection = MAPPING_GUARD_REJECTIONS.find((code) => message.includes(code));
    if (!rejection) throw error;
    await client.query("ROLLBACK TO SAVEPOINT sts_provider_mapping");
    return { provider: "sts", provider_event_id: String(fixture.id), event_id: eventId,
      status: "canonical_mapping_conflict", reason: rejection,
      markets_saved: 0, outcomes_saved: 0, odds_changed: 0 };
  }
  await client.query("UPDATE tennis_event_outcomes SET approved_selection=false WHERE market_id IN (SELECT id FROM tennis_event_markets WHERE event_provider_id=$1)", [providerEventId]);

  await client.query(
    "SELECT public.update_provider_event_metadata($1,$2,$3,$4)",
    [eventId, scheduledAt, fixture.tournamentName ?? null, fixture.categoryName ?? null],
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
  const savedMarkets = marketRows.length
    ? await client.query(UPSERT_MARKETS_SQL, [providerEventId, JSON.stringify(marketRows)])
    : { rows: [] as Row[] };

  const marketIds = new Map<string, string>(
    savedMarkets.rows.map((row: Row) => [String(row.provider_market_id), String(row.id)] as [string, string]),
  );
  const outcomeRows: Row[] = [];
  for (const market of markets) {
    const marketId = marketIds.get(market.id);
    if (!marketId) throw new Error("STS market upsert did not return id for " + market.id);
    for (const outcome of market.outcomes) {
      outcomeRows.push({
        market_id: marketId,
        approved_selection: true,
        provider_outcome_id: outcome.id,
        outcome_name: outcome.name,
        odds: outcome.odds !== null && outcome.odds > 1 ? outcome.odds : null,
        previous_odds: outcome.previousOdds !== null && outcome.previousOdds > 1 ? outcome.previousOdds : null,
        display_status: outcome.status,
        raw_payload: outcome.raw,
      });
    }
  }

  const uniqueOutcomes = [...new Map(
    outcomeRows.map((row) => [String(row.market_id) + ":" + String(row.provider_outcome_id), row]),
  ).values()];
  let oddsChanged = 0;
  if (uniqueOutcomes.length) {
    const saved = await client.query(UPSERT_OUTCOMES_SQL, [JSON.stringify(uniqueOutcomes)]);
    const savedRows = JSON.stringify(saved.rows ?? []);
    await client.query(INSERT_FIRST_ODDS_SQL, [savedRows]);
    const history = await client.query(INSERT_ODDS_HISTORY_SQL, [savedRows]);
    oddsChanged = Number(history.rowCount ?? 0);
  }

  return {
    provider: "sts",
    provider_event_id: fixture.id,
    event_id: eventId,
    market_diagnostics: marketDiagnostics,

    markets_saved: marketRows.length,
    outcomes_saved: uniqueOutcomes.length,
    odds_changed: oddsChanged,
  };
}

export async function syncFixtures(
  client: Client,
  fixtures: Array<{ fixture: StsFixture; markets: StsMarket[] }>,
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
