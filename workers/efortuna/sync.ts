import type { Client } from "pg";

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

async function upsertPlayerAliases(client: Client, playerId: string, name: string, normalized: string, slug: string | null): Promise<void> {
  await client.query(
    `INSERT INTO tennis_player_aliases(player_id,alias,normalized_alias,provider,alias_type,confidence,status)
     VALUES($1,$2,$3,'efortuna','display_name',0.95,'confirmed')
     ON CONFLICT(player_id,provider,normalized_alias,alias_type) DO NOTHING`,
    [playerId, name, normalized],
  );
  if (slug) {
    const slugNorm = normalizeName(slug.replace(/-/g, " "));
    if (slugNorm) await client.query(
      `INSERT INTO tennis_player_aliases(player_id,alias,normalized_alias,provider,alias_type,confidence,status)
       VALUES($1,$2,$3,'efortuna','slug',0.95,'confirmed')
       ON CONFLICT(player_id,provider,normalized_alias,alias_type) DO NOTHING`,
      [playerId, slug, slugNorm],
    );
  }
}

async function resolvePlayer(client: Client, participant: Participant): Promise<string> {
  const fields = participantFields(participant);
  const normalized = normalizeName(fields.name);
  if (!fields.name || !normalized) throw new Error("Fixture participant has no usable name");

  if (fields.providerId) {
    const linked = await client.query(
      "SELECT player_id FROM tennis_player_provider_ids WHERE provider='efortuna' AND provider_player_id=$1",
      [fields.providerId],
    );
    if (linked.rowCount) {
      const playerId = String(linked.rows[0].player_id);
      await client.query(
        "UPDATE tennis_player_provider_ids SET last_seen_at=now(),provider_name=COALESCE($2,provider_name),provider_slug=COALESCE($3,provider_slug),metadata=CASE WHEN $4::jsonb='{}'::jsonb THEN metadata ELSE $4::jsonb END WHERE provider='efortuna' AND provider_player_id=$1",
        [fields.providerId, fields.name || null, fields.slug, JSON.stringify(participant)],
      );
      await upsertPlayerAliases(client, playerId, fields.name, normalized, fields.slug);
      return playerId;
    }
  }

  const aliases = await client.query(
    "SELECT DISTINCT player_id FROM tennis_player_aliases WHERE normalized_alias=$1 AND status='confirmed'",
    [normalized],
  );
  const candidates = aliases.rows.map((r: Row) => String(r.player_id));
  let playerId: string;
  if (candidates.length === 1) {
    playerId = candidates[0];
  } else {
    const inserted = await client.query(
      "INSERT INTO tennis_players(display_name,normalized_name,metadata) VALUES($1,$2,$3::jsonb) RETURNING id",
      [fields.name, normalized, JSON.stringify({ provisional_identity: candidates.length > 1 })],
    );
    playerId = String(inserted.rows[0].id);
    if (candidates.length > 1) {
      await client.query(
        "INSERT INTO tennis_player_identity_review(observed_name,normalized_name,provider,provider_player_id,candidate_player_ids,source_context) VALUES($1,$2,'efortuna',$3,$4::jsonb,$5::jsonb)",
        [fields.name, normalized, fields.providerId, JSON.stringify(candidates), JSON.stringify(participant)],
      );
    }
  }

  if (fields.providerId) {
    const linked = await client.query(
      `INSERT INTO tennis_player_provider_ids(player_id,provider,provider_player_id,provider_name,provider_slug,metadata)
       VALUES($1,'efortuna',$2,$3,$4,$5::jsonb)
       ON CONFLICT(provider,provider_player_id) DO UPDATE SET last_seen_at=now()
       RETURNING player_id`,
      [playerId, fields.providerId, fields.name, fields.slug, JSON.stringify(participant)],
    );
    playerId = String(linked.rows[0].player_id);
  }
  await upsertPlayerAliases(client, playerId, fields.name, normalized, fields.slug);
  return playerId;
}

export async function syncFixture(client: Client, fixture: Fixture, markets: Market[]): Promise<Row> {
  if (!fixture?.id || !Array.isArray(fixture.participants) || fixture.participants.length !== 2) {
    throw new Error("Only two-participant singles fixtures are supported");
  }
  const scheduledAt = startDate(fixture.startDatetime);
  const resolved: string[] = [];
  for (const participant of fixture.participants) resolved.push(await resolvePlayer(client, participant));
  if (resolved[0] === resolved[1]) throw new Error("Fixture resolves to the same canonical player twice");
  const [playerA, playerB] = [...resolved].sort();

  const existing = await client.query(
    "SELECT event_id FROM tennis_event_provider_ids WHERE provider='efortuna' AND provider_event_id=$1",
    [String(fixture.id)],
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
        [playerA, playerB, scheduledAt, fixture.tournamentSeoName ?? null, fixture.categorySeoName ?? null,
          JSON.stringify({ source: "efortuna", fixture_name: fixture.name ?? null })],
      );
      eventId = String(created.rows[0].id);
    }
  }

  const providerEvent = await client.query(
    `INSERT INTO tennis_event_provider_ids(event_id,provider,provider_event_id,provider_category_id,provider_tournament_id,provider_slug,source_url,mapping_method,confidence,is_verified,raw_payload,last_seen_at)
     VALUES($1,'efortuna',$2,$3,$4,$5,$6,'player_pair_time',1.0,false,$7::jsonb,now())
     ON CONFLICT(provider,provider_event_id) DO UPDATE SET
       last_seen_at=now(),provider_category_id=EXCLUDED.provider_category_id,
       provider_tournament_id=EXCLUDED.provider_tournament_id,provider_slug=EXCLUDED.provider_slug,
       source_url=EXCLUDED.source_url,raw_payload=EXCLUDED.raw_payload
     RETURNING id`,
    [eventId, String(fixture.id), fixture.categoryId == null ? null : String(fixture.categoryId),
      fixture.tournamentId == null ? null : String(fixture.tournamentId), fixture.seoName ?? null,
      `https://www.efortuna.pl/zaklady-bukmacherskie/tenis`, JSON.stringify(fixture)],
  );
  const providerEventId = String(providerEvent.rows[0].id);
  await client.query(
    `UPDATE tennis_events SET scheduled_at=$1,tournament_name=COALESCE($2,tournament_name),
     competition_label=COALESCE($3,competition_label),updated_at=now() WHERE id=$4`,
    [scheduledAt, fixture.tournamentSeoName ?? null, fixture.categorySeoName ?? null, eventId],
  );

  let marketsSaved = 0, outcomesSaved = 0, oddsChanged = 0;
  for (const market of markets) {
    if (market?.id == null) continue;
    const savedMarket = await client.query(
      `INSERT INTO tennis_event_markets(event_provider_id,provider_market_id,market_type_id,market_name,market_type_name,market_kind,specifiers,raw_payload,updated_at)
       VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,now())
       ON CONFLICT(event_provider_id,provider_market_id) DO UPDATE SET market_type_id=EXCLUDED.market_type_id,
       market_name=EXCLUDED.market_name,market_type_name=EXCLUDED.market_type_name,market_kind=EXCLUDED.market_kind,
       specifiers=EXCLUDED.specifiers,raw_payload=EXCLUDED.raw_payload,updated_at=now() RETURNING id`,
      [providerEventId, String(market.id), market.marketTypeId == null ? null : String(market.marketTypeId),
        market.name ?? null, market.marketTypeName ?? null, market.kind ?? null,
        JSON.stringify(market.specifiers ?? {}), JSON.stringify(market)],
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
        `INSERT INTO tennis_event_outcomes(market_id,provider_outcome_id,outcome_name,odds,previous_odds,display_status,raw_payload,updated_at)
         VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,now())
         ON CONFLICT(market_id,provider_outcome_id) DO UPDATE SET outcome_name=EXCLUDED.outcome_name,odds=EXCLUDED.odds,
         previous_odds=EXCLUDED.previous_odds,display_status=EXCLUDED.display_status,raw_payload=EXCLUDED.raw_payload,updated_at=now()
         RETURNING id`,
        [marketId, String(outcome.id), String(outcome.name ?? outcome.longName ?? ""), odds, previousOdds,
          outcome.displayType == null ? null : String(outcome.displayType), JSON.stringify(outcome)],
      );
      const outcomeId = String(savedOutcome.rows[0].id);
      outcomesSaved++;
      const oldOdds = old.rowCount && old.rows[0].odds != null ? Number(old.rows[0].odds) : null;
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
        `SELECT id FROM tennis_events WHERE player_a_id=$1 AND player_b_id=$2
         AND scheduled_at BETWEEN $3::timestamptz-interval '12 hours' AND $3::timestamptz+interval '12 hours'`,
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

export async function syncFixtures(client: Client, fixtures: Fixture[], marketsByFixture: Map<string, Market[]>): Promise<Row[]> {
  const results: Row[] = [];
  // Shared PostgreSQL advisory lock: BETFAN and eFortuna must not write Neon concurrently.
  await client.query("SELECT pg_advisory_lock(20261203, 1)");
  try {
    for (const fixture of fixtures) {
      await client.query("BEGIN");
      try {
        results.push(await syncFixture(client, fixture, marketsByFixture.get(String(fixture.id)) ?? []));
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
    return results;
  } finally {
    await client.query("SELECT pg_advisory_unlock(20261203, 1)");
  }
}
