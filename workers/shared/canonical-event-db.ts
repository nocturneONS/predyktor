import type { Client } from "pg";
import { identityTokenCompatible, normalizeIdentityText, playerNameCompatible, splitPlayerName, tournamentCompatible } from "./event-identity";

type Row = Record<string, any>;
function utcDateOrdinal(value: string | Date): number {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return Number.NEGATIVE_INFINITY;
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 86_400_000;
}

/**
 * Contextual bookmaker matching: a shortened participant name is anchored by
 * any exact, non-particle surname token it shares with the canonical name.
 * Initials and given-name spelling are deliberately not required to agree.
 * This is only used for a complete two-player fixture with date/tournament
 * context and a unique event corroborated by another bookmaker.
 */
function participantNameMatches(observed: string, canonical: string): boolean {
  // Require the complete name evidence, including initials, rather than a
  // surname-only anchor. Common surnames can occur in multiple same-day
  // fixtures in one tournament; surname-only matching creates false ambiguity.
  return normalizeIdentityText(observed) === normalizeIdentityText(canonical) || playerNameCompatible(observed, canonical);
}

/**
 * Resolve a complete provider fixture from both participant names plus event context.
 * This is intentionally pair-scoped: abbreviated names (e.g. "Pieleanu R.T.")
 * are not promoted to global aliases. Both names must independently match the
 * two players of exactly one scheduled event on the same UTC calendar date.
 */
/**
 * Resolve a complete provider fixture from both participant names plus event context.
 * Abbreviated names are never promoted to global aliases. Both names must match
 * the canonical pair on one unique event already corroborated by another provider.
 * An existing provider mapping can be re-homed only when its existing pair also
 * matches the same names/context and the target has no conflicting mapping from that provider.
 */
export async function resolveCanonicalEventByParticipantNames(
  client: Client,
  input: {
    provider: string;
    providerEventId: string;
    participantNames: [string, string];
    scheduledAt: Date;
    tournamentName: string | null;
    competitionLabel: string | null;
  },
): Promise<{ eventId: string; playerIds: [string, string]; method: "two_player_names_context" | "two_player_names_context_relinked" } | null> {
  const [observedA, observedB] = input.participantNames.map(value => String(value ?? "").trim()) as [string, string];
  if (!observedA || !observedB || !Number.isFinite(input.scheduledAt.getTime()) ||
      !input.tournamentName || observedA.localeCompare(observedB) === 0) return null;

  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
    ["canonical-event-name-context", `${input.provider}:${input.providerEventId}`],
  );

  const candidates = await client.query(
    `SELECT e.id,e.player_a_id,e.player_b_id,e.scheduled_at,e.tournament_name,e.competition_label,
            pa.display_name AS player_a_name,pb.display_name AS player_b_name
       FROM tennis_events e
       JOIN tennis_players pa ON pa.id=e.player_a_id
       JOIN tennis_players pb ON pb.id=e.player_b_id
      WHERE (e.scheduled_at AT TIME ZONE 'UTC')::date =
            ($1::timestamptz AT TIME ZONE 'UTC')::date
        AND COALESCE(e.status,'scheduled')='scheduled'
        AND EXISTS (
          SELECT 1 FROM tennis_event_provider_ids corroborating
           WHERE corroborating.event_id=e.id AND corroborating.provider<>$2
        )`,
    [input.scheduledAt, input.provider],
  );

  const viable = candidates.rows.filter((row: Row) => {
    if (!row.tournament_name || !tournamentCompatible(input.tournamentName!, String(row.tournament_name))) return false;
    // Both participants must independently match by surname. Given names and
    // initials may differ. Date and tournament are checked separately; clock
    // time and category labels do not participate in identity matching.
    const direct = participantNameMatches(observedA, String(row.player_a_name)) &&
      participantNameMatches(observedB, String(row.player_b_name));
    const reversed = participantNameMatches(observedA, String(row.player_b_name)) &&
      participantNameMatches(observedB, String(row.player_a_name));
    return direct || reversed;
  });
  if (!viable.length) return null;
  // Start time is never an identity signal. Multiple canonical matches on the
  // same UTC date are ambiguous and must fail closed rather than pick by time.
  if (viable.length > 1) {
    throw new Error("canonical_event_name_context_ambiguous: multiple shared events match the same fixture date");
  }

  const target = viable[0];
  const targetEventId = String(target.id);
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
    ["canonical-event-name-context-target", targetEventId],
  );

  const existing = await client.query(
    `SELECT e.id,e.player_a_id,e.player_b_id,e.scheduled_at,e.tournament_name,
            pa.display_name AS player_a_name,pb.display_name AS player_b_name,
            EXISTS(SELECT 1 FROM tennis_event_provider_ids other
                    WHERE other.event_id=e.id AND other.provider<>$1) AS has_other_provider_links
       FROM tennis_event_provider_ids own
       JOIN tennis_events e ON e.id=own.event_id
       JOIN tennis_players pa ON pa.id=e.player_a_id
       JOIN tennis_players pb ON pb.id=e.player_b_id
      WHERE own.provider=$1 AND own.provider_event_id=$2`,
    [input.provider, input.providerEventId],
  );

  let method: "two_player_names_context" | "two_player_names_context_relinked" = "two_player_names_context";
  if (existing.rowCount) {
    const current = existing.rows[0];
    if (String(current.id) !== targetEventId) {
      const matchesExistingName = (observed: string, existingName: string) =>
        participantNameMatches(observed, existingName);
      const oldPairMatches =
        (matchesExistingName(observedA, String(current.player_a_name)) && matchesExistingName(observedB, String(current.player_b_name))) ||
        (matchesExistingName(observedA, String(current.player_b_name)) && matchesExistingName(observedB, String(current.player_a_name)));
      const oldDate = new Date(current.scheduled_at);
      const dayDelta = Number.isFinite(oldDate.getTime())
        ? Math.abs(utcDateOrdinal(oldDate) - utcDateOrdinal(input.scheduledAt))
        : Infinity;
      const sameContext = oldPairMatches && dayDelta === 0 && current.tournament_name &&
        tournamentCompatible(input.tournamentName, String(current.tournament_name));
      if (!sameContext || current.has_other_provider_links) {
        throw new Error("provider_event_identity_conflict: existing provider mapping is shared or does not match the abbreviated-name duplicate context");
      }
      const collision = await client.query(
        "SELECT 1 FROM tennis_event_provider_ids WHERE event_id=$1 AND provider=$2 AND provider_event_id<>$3",
        [targetEventId, input.provider, input.providerEventId],
      );
      if (collision.rowCount) {
        throw new Error("canonical_event_name_context_provider_collision: target already has another event from this provider");
      }
      await client.query(
        "UPDATE tennis_events SET scheduled_at=GREATEST(scheduled_at,$2::timestamptz,$3::timestamptz),updated_at=now() WHERE id=$1",
        [targetEventId, input.scheduledAt, current.scheduled_at],
      );
      await client.query(
        "UPDATE tennis_event_provider_ids SET event_id=$1,mapping_method='two_player_names_context_relinked',confidence=0.9 WHERE provider=$2 AND provider_event_id=$3",
        [targetEventId, input.provider, input.providerEventId],
      );
      method = "two_player_names_context_relinked";
    }
  }

  await client.query(
    "UPDATE tennis_events SET scheduled_at=GREATEST(scheduled_at,$2::timestamptz),updated_at=now() WHERE id=$1",
    [targetEventId, input.scheduledAt],
  );

  return {
    eventId: targetEventId,
    playerIds: [String(target.player_a_id), String(target.player_b_id)],
    method,
  };
}

export async function resolveCanonicalEventByExternalId(
  client: Client,
  input: {
    provider: string;
    providerEventId: string;
    externalEventId: string;
    scheduledAt: Date;
    playerIds: [string | null, string | null];
  },
): Promise<{ eventId: string; playerIds: [string, string]; method: "external_event_id" } | null> {
  const externalEventId = String(input.externalEventId ?? "").trim();
  if (!externalEventId || !Number.isFinite(input.scheduledAt.getTime())) return null;

  // Serialize mappings that share a Sportradar/Betradar event ID across providers.
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
    ["canonical-event-external-id", externalEventId],
  );

  const candidates = await client.query(
    `SELECT DISTINCT e.id,e.player_a_id,e.player_b_id
     FROM tennis_event_provider_ids p
     JOIN tennis_events e ON e.id=p.event_id
     WHERE p.provider<>$1
       AND (
         p.raw_payload->>'betradar_id'=$2
         OR p.raw_payload->>'sid'=$2
         OR COALESCE(p.raw_payload->'sportradarIds','[]'::jsonb) ? $2
       )
       AND (e.scheduled_at AT TIME ZONE 'UTC')::date =
               ($3::timestamptz AT TIME ZONE 'UTC')::date
       AND COALESCE(e.status,'scheduled')='scheduled'`,
    [input.provider, externalEventId, input.scheduledAt],
  );
  // External event IDs are not globally trustworthy: providers can reuse or
  // mispublish them for different fixtures. A shared ID is only corroborating
  // evidence; the canonical player pair must match the incoming fixture first.
  const incomingPair = input.playerIds.filter((id): id is string => Boolean(id));
  if (incomingPair.length !== 2 || new Set(incomingPair).size !== 2) return null;
  const incomingSorted = [...incomingPair].sort();
  const matchingCandidates = candidates.rows.filter((row: Row) => {
    const candidatePair = [String(row.player_a_id), String(row.player_b_id)].sort();
    return candidatePair[0] === incomingSorted[0] && candidatePair[1] === incomingSorted[1];
  });
  if (!matchingCandidates.length) return null;
  // External IDs can be reused or stale. Start time must never choose
  // between canonical events; multiple same-day pair matches are ambiguous.
  if (matchingCandidates.length > 1) {
    throw new Error("canonical_event_external_id_ambiguous: multiple same-day events share the external event ID and player pair");
  }

  const candidate = matchingCandidates[0];
  const eventId = String(candidate.id);
  const playerA = String(candidate.player_a_id);
  const playerB = String(candidate.player_b_id);

  const linked = await client.query(
    "SELECT event_id FROM tennis_event_provider_ids WHERE provider=$1 AND provider_event_id=$2",
    [input.provider, input.providerEventId],
  );
  if (linked.rowCount && String(linked.rows[0].event_id) !== eventId) {
    const collision = await client.query(
      "SELECT 1 FROM tennis_event_provider_ids WHERE event_id=$1 AND provider=$2",
      [eventId, input.provider],
    );
    if (collision.rowCount) {
      throw new Error("canonical_event_external_id_provider_collision: target event already has this provider");
    }
    await client.query(
      "UPDATE tennis_event_provider_ids SET event_id=$1,mapping_method='external_event_id' WHERE provider=$2 AND provider_event_id=$3",
      [eventId, input.provider, input.providerEventId],
    );
  }

  await client.query(
    "UPDATE tennis_events SET scheduled_at=GREATEST(scheduled_at,$2::timestamptz),updated_at=now() WHERE id=$1",
    [eventId, input.scheduledAt],
  );

  return { eventId, playerIds: [playerA, playerB], method: "external_event_id" };
}

export type CanonicalEventInput = {
  provider: string;
  providerEventId: string;
  playerIds: [string | null, string | null];
  playerNames?: [string | null, string | null];
  scheduledAt: Date;
  tournamentName: string | null;
  competitionLabel: string | null;
  sourcePayload?: Row;
  allowCreate?: boolean;
};

function comparableNameTokens(value: unknown): string[] {
  return normalizeIdentityText(value).split(" ").filter((token) => token.length > 1);
}

function opponentNameMatches(sourceName: unknown, candidateName: unknown): boolean {
  const source = comparableNameTokens(sourceName);
  const candidate = comparableNameTokens(candidateName);
  if (!source.length || !candidate.length) return false;
  const overlap = new Set(source.filter((token) => candidate.some(other => identityTokenCompatible(token, other)))).size;
  return overlap >= 2 && overlap / Math.max(source.length, candidate.length) >= 0.5;
}

function mappedParticipantPairMatches(
  observed: [string | null, string | null],
  canonical: [string | null, string | null],
): boolean {
  const matches = (source: string | null, target: string | null) => {
    if (!source || !target) return false;
    return normalizeIdentityText(source) === normalizeIdentityText(target)
      || playerNameCompatible(source, target)
      || opponentNameMatches(source, target);
  };
  return (matches(observed[0], canonical[0]) && matches(observed[1], canonical[1]))
    || (matches(observed[0], canonical[1]) && matches(observed[1], canonical[0]));
}

export async function resolveOrCreateCanonicalEvent(client: Client, input: CanonicalEventInput): Promise<{ eventId: string; method: "provider_id" | "two_player_pair" | "two_player_pair_extended_time" | "two_player_pair_extended_time_relinked" | "two_player_names_context" | "two_player_names_context_relinked" | "one_player_context" | "created" }> {
  if (!Number.isFinite(input.scheduledAt.getTime())) throw new Error("canonical_event_requires_valid_start_time");

  // Shared pair-context fallback applies to every provider: both surnames,
  // tournament, UTC calendar date and one corroborating bookmaker
  // must agree. Clock time and category labels are not identity criteria.
  if (input.playerNames?.[0] && input.playerNames?.[1] && input.tournamentName) {
    const contextual = await resolveCanonicalEventByParticipantNames(client, {
      provider: input.provider,
      providerEventId: input.providerEventId,
      participantNames: [input.playerNames[0], input.playerNames[1]],
      scheduledAt: input.scheduledAt,
      tournamentName: input.tournamentName,
      competitionLabel: input.competitionLabel,
    });
    if (contextual) return { eventId: contextual.eventId, method: contextual.method };
  }

  const knownPlayers = input.playerIds.filter((id): id is string => Boolean(id));
  if (!knownPlayers.length || new Set(knownPlayers).size !== knownPlayers.length) {
    throw new Error("canonical_event_requires_at_least_one_distinct_player");
  }

  // Serialize all resolutions sharing a known player. This also protects the
  // one-player inference path, where the opponent is learned from one unique event.
  for (const playerId of [...knownPlayers].sort()) {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
      ["canonical-event-resolution", playerId],
    );
  }
  const [playerA, playerB] = [...knownPlayers].sort();

  const linked = await client.query(
    `SELECT e.id,e.player_a_id,e.player_b_id,e.scheduled_at,e.tournament_name,e.competition_label,
            pa.display_name AS player_a_name,pb.display_name AS player_b_name,
            EXISTS(SELECT 1 FROM tennis_event_provider_ids other
                   WHERE other.event_id=e.id AND other.provider<>p.provider) AS has_other_provider_links
     FROM tennis_event_provider_ids p
     JOIN tennis_events e ON e.id=p.event_id
     JOIN tennis_players pa ON pa.id=e.player_a_id
     JOIN tennis_players pb ON pb.id=e.player_b_id
     WHERE p.provider=$1 AND p.provider_event_id=$2`,
    [input.provider, input.providerEventId],
  );
  if (linked.rowCount) {
    const row = linked.rows[0];
    const pair = [String(row.player_a_id), String(row.player_b_id)];
    if (!knownPlayers.every(id => pair.includes(id))) {
      const sameProviderFixture = input.playerNames?.[0] && input.playerNames?.[1]
        && utcDateOrdinal(new Date(row.scheduled_at)) === utcDateOrdinal(input.scheduledAt)
        && Boolean(input.tournamentName && row.tournament_name
          && tournamentCompatible(input.tournamentName, String(row.tournament_name)))
        && mappedParticipantPairMatches(
          input.playerNames,
          [String(row.player_a_name ?? ""), String(row.player_b_name ?? "")],
        );
      if (sameProviderFixture) {
        // A provider event ID plus matching date, tournament and both participant
        // names is stronger evidence than a duplicate abbreviated player profile.
        // Keep the existing canonical event link; do not rewrite player identities.
        return { eventId: String(row.id), method: "provider_id" };
      }
      throw new Error("provider_event_identity_conflict: existing provider ID is linked to a different player");
    }

    // Existing mappings remain authoritative unless another corroborated
    // canonical event represents the same pair/tournament on a later date.
    // In that case only this provider mapping is re-homed; its market/odds rows
    // remain attached to the mapping ID.
    if (knownPlayers.length === 2 && !row.has_other_provider_links) {
      const alternatives = await client.query(
        `SELECT e.id,e.scheduled_at,e.tournament_name,e.competition_label
         FROM tennis_events e
         WHERE e.id<>$3
           AND ((e.player_a_id=$1 AND e.player_b_id=$2) OR (e.player_a_id=$2 AND e.player_b_id=$1))
           AND (e.scheduled_at AT TIME ZONE 'UTC')::date =
                   ($4::timestamptz AT TIME ZONE 'UTC')::date
           AND COALESCE(e.status,'scheduled')='scheduled'
           AND EXISTS(SELECT 1 FROM tennis_event_provider_ids other WHERE other.event_id=e.id AND other.provider<>$5)`,
        [playerA, playerB, String(row.id), input.scheduledAt, input.provider],
      );
      const compatible = alternatives.rows.filter((candidate: Row) => {
        const linkedDate = new Date(row.scheduled_at);
        const candidateDate = new Date(candidate.scheduled_at);
        const dayDelta = Number.isFinite(linkedDate.getTime()) && Number.isFinite(candidateDate.getTime())
          ? Math.abs(utcDateOrdinal(linkedDate) - utcDateOrdinal(candidateDate))
          : Infinity;
        if (dayDelta !== 0 || !input.tournamentName || !candidate.tournament_name ||
            !tournamentCompatible(input.tournamentName, String(candidate.tournament_name))) return false;
        return true;
      });
      if (compatible.length > 1) {
        throw new Error("canonical_event_ambiguous_same_day_relink: multiple shared events match the same fixture date");
      }
      if (compatible.length === 1) {
        const targetEventId = String(compatible[0].id);
        const collision = await client.query(
          "SELECT 1 FROM tennis_event_provider_ids WHERE event_id=$1 AND provider=$2 AND provider_event_id<>$3",
          [targetEventId, input.provider, input.providerEventId],
        );
        if (collision.rowCount) {
          throw new Error("canonical_event_extended_time_provider_collision: target event already has another event from this provider");
        }
        await client.query(
          "UPDATE tennis_events SET scheduled_at=GREATEST(scheduled_at,$2::timestamptz,$3::timestamptz),updated_at=now() WHERE id=$1",
          [targetEventId, input.scheduledAt, row.scheduled_at],
        );
        await client.query(
          "UPDATE tennis_event_provider_ids SET event_id=$1,mapping_method='two_player_pair_extended_time_relinked',confidence=0.9 WHERE provider=$2 AND provider_event_id=$3",
          [targetEventId, input.provider, input.providerEventId],
        );
        return { eventId: targetEventId, method: "two_player_pair_extended_time_relinked" };
      }
    }
    await client.query(
      "UPDATE tennis_events SET scheduled_at=GREATEST(scheduled_at,$2::timestamptz),updated_at=now() WHERE id=$1",
      [String(row.id), input.scheduledAt],
    );
    return { eventId: String(row.id), method: "provider_id" };
  }

  // Match by unordered player pair, compatible tournament and exact UTC date;
  // clock time is not part of event identity.
  const exact = await client.query(
    knownPlayers.length === 2
      ? `SELECT e.id,e.player_a_id,e.player_b_id,e.scheduled_at,e.tournament_name,e.competition_label,
                pa.display_name AS player_a_name,pb.display_name AS player_b_name
         FROM tennis_events e
         LEFT JOIN tennis_players pa ON pa.id=e.player_a_id
         LEFT JOIN tennis_players pb ON pb.id=e.player_b_id
         WHERE ((player_a_id=$1 AND player_b_id=$2) OR (player_a_id=$2 AND player_b_id=$1))
           AND (scheduled_at AT TIME ZONE 'UTC')::date =
                   ($3::timestamptz AT TIME ZONE 'UTC')::date`
      : `SELECT e.id,e.player_a_id,e.player_b_id,e.scheduled_at,e.tournament_name,e.competition_label,
                pa.display_name AS player_a_name,pb.display_name AS player_b_name
         FROM tennis_events e
         LEFT JOIN tennis_players pa ON pa.id=e.player_a_id
         LEFT JOIN tennis_players pb ON pb.id=e.player_b_id
         WHERE (player_a_id=$1 OR player_b_id=$1)
           AND (scheduled_at AT TIME ZONE 'UTC')::date =
                   ($2::timestamptz AT TIME ZONE 'UTC')::date`,
    knownPlayers.length === 2 ? [playerA, playerB, input.scheduledAt] : [playerA, input.scheduledAt],
  );
  const viable = exact.rows.filter((row: Row) => {
    if (!input.tournamentName || !row.tournament_name ||
        !tournamentCompatible(input.tournamentName, String(row.tournament_name))) return false;
    if (knownPlayers.length === 1) {
      const knownInputIndex = input.playerIds[0] ? 0 : 1;
      const sourceOpponentName = input.playerNames?.[1 - knownInputIndex] ?? null;
      const candidateOpponentName = String(row.player_a_id) === playerA
        ? row.player_b_name
        : row.player_a_name;
      // A shared known player and tournament/time are not enough: the unknown
      // opponent must independently match the candidate event's other player.
      if (!opponentNameMatches(sourceOpponentName, candidateOpponentName)) return false;
    }
    return true;
  });
  if (viable.length > 1) {
    throw new Error("canonical_event_ambiguous: multiple events share the same player pair and tournament UTC date");
  }
  if (viable.length === 1) {
    await client.query(
      "UPDATE tennis_events SET scheduled_at=GREATEST(scheduled_at,$2::timestamptz),updated_at=now() WHERE id=$1",
      [String(viable[0].id), input.scheduledAt],
    );
    if (knownPlayers.length === 1) {
      const row = viable[0];
      const inferred = String(row.player_a_id) === playerA ? String(row.player_b_id) : String(row.player_a_id);
      if (!inferred || inferred === playerA) throw new Error("canonical_event_cannot_infer_opponent");
      return { eventId: String(row.id), method: "one_player_context" };
    }
    return { eventId: String(viable[0].id), method: "two_player_pair" };
  }

  // No clock-time fallback: date, tournament and player identity must select one event.

  if (knownPlayers.length === 1) {
    throw new Error("canonical_event_insufficient_identity: one player is known but no unique existing event provides the opponent");
  }

  if (input.allowCreate === false) throw new Error("canonical_event_not_found: creation disabled for this provider");

  const created = await client.query(
    `INSERT INTO tennis_events(player_a_id,player_b_id,scheduled_at,tournament_name,competition_label,status,metadata)
     VALUES($1,$2,$3,$4,$5,'scheduled',$6::jsonb) RETURNING id`,
    [playerA, playerB, input.scheduledAt, input.tournamentName, input.competitionLabel,
      JSON.stringify({ ...(input.sourcePayload ?? {}), canonical_event_created_by: input.provider, provider_event_id: input.providerEventId })],
  );
  return { eventId: String(created.rows[0].id), method: "created" };
}
