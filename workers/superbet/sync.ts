import type { Client } from "pg";
import { withAdvisoryXactLock } from "../shared/advisory-lock";
import { normalizeName, type SuperbetFixture, type SuperbetMarket } from "./normalization";

type Row = Record<string, any>;

async function upsertPlayerAlias(client: Client, playerId: string, name: string, normalized: string): Promise<void> {
  await client.query(
    "INSERT INTO tennis_player_aliases(player_id,alias,normalized_alias,provider,alias_type,confidence,status) " +
    "VALUES($1,$2,$3,'superbet','display_name',0.95,'confirmed') " +
    "ON CONFLICT(player_id,provider,normalized_alias,alias_type) DO NOTHING",
    [playerId, name, normalized],
  );
}

async function resolvePlayer(client: Client, name: string, sourceContext: Row): Promise<string> {
  const normalized = normalizeName(name);
  if (!name || !normalized) throw new Error("Superbet fixture participant has no usable name");
  const aliases = await client.query(
    "SELECT DISTINCT player_id FROM tennis_player_aliases WHERE normalized_alias=$1 AND status='confirmed'",
    [normalized],
  );
  const candidates = [...new Set(aliases.rows.map((row: Row) => String(row.player_id)))];
  let playerId: string;
  if (candidates.length === 1) {
    playerId = candidates[0];
  } else {
    const inserted = await client.query(
      "INSERT INTO tennis_players(display_name,normalized_name,metadata) VALUES($1,$2,$3::jsonb) RETURNING id",
      [name, normalized, JSON.stringify({ provisional_identity: candidates.length > 1, source: "superbet" })],
    );
    playerId = String(inserted.rows[0].id);
    if (candidates.length > 1) {
      await client.query(
        "INSERT INTO tennis_player_identity_review " +
        "(observed_name,normalized_name,provider,provider_player_id,candidate_player_ids,source_context) " +
        "VALUES($1,$2,'superbet',NULL,$3::jsonb,$4::jsonb)",
        [name, normalized, JSON.stringify(candidates), JSON.stringify(sourceContext)],
      );
    }
  }
  await upsertPlayerAlias(client, playerId, name, normalized);
  return playerId;
}

const UPSERT_MARKETS_SQL = [
  "WITH input AS (",
  "  SELECT * FROM jsonb_to_recordset($2::jsonb) AS x(",
  "    provider_market_id text, market_type_id text, market_name text,",
  "    market_type_name text, market_kind text, specifiers jsonb, raw_payload jsonb",
  "  )",
  "), upserted AS (",
  "  INSERT INTO tennis_event_markets",
  "    (event_provider_id,provider_market_id,market_type_id,market_name,market_type_name,market_kind,specifiers,raw_payload,updated_at)",
  "  SELECT $1,x.provider_market_id,x.market_type_id,x.market_name,x.market_type_name,x.market_kind,",
  "         COALESCE(x.specifiers,'{}'::jsonb),COALESCE(x.raw_payload,'{}'::jsonb),now()",
  "  FROM input x",
  "  ON CONFLICT(event_provider_id,provider_market_id) DO UPDATE SET",
  "    market_type_id=EXCLUDED.market_type_id,market_name=EXCLUDED.market_name,",
  "    market_type_name=EXCLUDED.market_type_name,market_kind=EXCLUDED.market_kind,",
  "    specifiers=EXCLUDED.specifiers,raw_payload=EXCLUDED.raw_payload,updated_at=now()",
  "  RETURNING id,provider_market_id",
  ")",
  "SELECT id,provider_market_id FROM upserted",
].join("\n");

const UPSERT_OUTCOMES_SQL = [
  "WITH input AS (",
  "  SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(",
  "    market_id bigint, provider_outcome_id text, outcome_name text, odds numeric,",
  "    previous_odds numeric, display_status text, raw_payload jsonb",
  "  )",
  "), existing AS (",
  "  SELECT i.market_id,i.provider_outcome_id,o.odds AS old_odds",
  "  FROM input i",
  "  LEFT JOIN tennis_event_outcomes o",
  "    ON o.market_id=i.market_id AND o.provider_outcome_id=i.provider_outcome_id",
  "), upserted AS (",
  "  INSERT INTO tennis_event_outcomes",
  "    (market_id,provider_outcome_id,outcome_name,odds,previous_odds,display_status,raw_payload,updated_at)",
  "  SELECT market_id,provider_outcome_id,outcome_name,odds,previous_odds,display_status,",
  "         COALESCE(raw_payload,'{}'::jsonb),now()",
  "  FROM input",
  "  ON CONFLICT(market_id,provider_outcome_id) DO UPDATE SET",
  "    outcome_name=EXCLUDED.outcome_name,odds=EXCLUDED.odds,previous_odds=EXCLUDED.previous_odds,",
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

export async function syncFixture(
  client: Client,
  fixture: SuperbetFixture,
  markets: SuperbetMarket[],
): Promise<Row> {
  if (!fixture?.id || fixture.participants.length !== 2) {
    throw new Error("Only two-participant Superbet singles fixtures are supported");
  }
  const scheduledAt = new Date(fixture.startDatetime);
  if (!Number.isFinite(scheduledAt.getTime())) throw new Error("Superbet fixture has invalid date");

  const homePlayer = await resolvePlayer(client, fixture.home, fixture.raw);
  const awayPlayer = await resolvePlayer(client, fixture.away, fixture.raw);
  if (homePlayer === awayPlayer) throw new Error("Superbet fixture resolves to the same canonical player twice");
  const [playerA, playerB] = [homePlayer, awayPlayer].sort();

  const existing = await client.query(
    "SELECT event_id FROM tennis_event_provider_ids WHERE provider='superbet' AND provider_event_id=$1",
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
    if (candidates.rowCount === 1) {
      eventId = String(candidates.rows[0].id);
    } else {
      const created = await client.query(
        "INSERT INTO tennis_events(player_a_id,player_b_id,scheduled_at,tournament_name,competition_label,status,metadata) " +
        "VALUES($1,$2,$3,$4,$5,'scheduled',$6::jsonb) RETURNING id",
        [playerA, playerB, scheduledAt, fixture.tournamentName, fixture.categoryName,
          JSON.stringify({ source: "superbet", event_name: fixture.name })],
      );
      eventId = String(created.rows[0].id);
    }
  }

  const providerEvent = await client.query(
    "INSERT INTO tennis_event_provider_ids " +
    "(event_id,provider,provider_event_id,provider_category_id,provider_tournament_id,source_url,mapping_method,confidence,is_verified,raw_payload,last_seen_at) " +
    "VALUES($1,'superbet',$2,$3,$4,'https://superbet.pl/','player_pair_time',1.0,false,$5::jsonb,now()) " +
    "ON CONFLICT(provider,provider_event_id) DO UPDATE SET " +
    "last_seen_at=now(),provider_category_id=EXCLUDED.provider_category_id," +
    "provider_tournament_id=EXCLUDED.provider_tournament_id,source_url=EXCLUDED.source_url," +
    "raw_payload=EXCLUDED.raw_payload RETURNING id",
    [eventId, fixture.id, fixture.categoryId, fixture.tournamentId, JSON.stringify(fixture.raw)],
  );
  const providerEventId = String(providerEvent.rows[0].id);

  await client.query(
    "UPDATE tennis_events SET scheduled_at=$1,tournament_name=COALESCE($2,tournament_name)," +
    "competition_label=COALESCE($3,competition_label),updated_at=now() WHERE id=$4",
    [scheduledAt, fixture.tournamentName, fixture.categoryName, eventId],
  );

  const marketRows = markets.map((market) => ({
    provider_market_id: market.id,
    market_type_id: market.marketTypeId,
    market_name: market.name,
    market_type_name: market.label,
    market_kind: market.kind,
    specifiers: market.specifiers,
    raw_payload: market.raw,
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
    if (!marketId) throw new Error("Superbet market upsert did not return id for " + market.id);
    for (const outcome of market.outcomes) {
      outcomeRows.push({
        market_id: marketId,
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
  const history = uniqueOutcomes.length
    ? await client.query(UPSERT_OUTCOMES_SQL, [JSON.stringify(uniqueOutcomes)])
    : { rowCount: 0 };

  return {
    provider: "superbet",
    provider_event_id: fixture.id,
    event_id: eventId,
    markets_saved: marketRows.length,
    outcomes_saved: uniqueOutcomes.length,
    odds_changed: Number(history.rowCount ?? 0),
  };
}

export async function syncFixtures(
  client: Client,
  fixtures: Array<{ fixture: SuperbetFixture; markets: SuperbetMarket[] }>,
,
  lockKey?: readonly [number, number],
): Promise<Row[]> {
  const results: Row[] = [];
  for (const item of fixtures) {
    if (lockKey) {
      const locked = await withAdvisoryXactLock(client, lockKey[0], lockKey[1], async () => syncFixture(client, item.fixture, item.markets));
      if (!locked.locked) throw new Error("sync_lock_busy");
      results.push(locked.value as Row);
      continue;
    }
    await client.query("BEGIN");
    try {
      results.push(await syncFixture(client, item.fixture, item.markets));
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
  return results;
}
