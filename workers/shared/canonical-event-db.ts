import type { Client } from "pg";
import { normalizeIdentityText, playerNameCompatible, splitPlayerName, tournamentCompatible } from "./event-identity";

type Row = Record<string, any>;
const EVENT_MATCH_WINDOW_MINUTES = 35;
const EVENT_MATCH_FALLBACK_WINDOW_HOURS = 4;

/**
 * Contextual bookmaker matching: a shortened participant name is anchored by
 * any exact, non-particle surname token it shares with the canonical name.
 * Initials and given-name spelling are deliberately not required to agree.
 * This is only used for a complete two-player fixture with tournament/time
 * context and a unique event corroborated by another bookmaker.
 */
function participantSurnameAnchorMatches(observed: string, canonical: string): boolean {
  const source = splitPlayerName(observed);
  const target = splitPlayerName(canonical);
  if (!source.fullTokens.length || !target.fullTokens.length) return false;
  const targetTokens = new Set(target.surnameCandidates);
  return source.fullTokens.some(token => targetTokens.has(token));
}

function categoryFamily(value: string): string | null {
  const normalized = normalizeIdentityText(value);
  if (normalized.includes("wta")) return normalized.includes("125") ? "wta_125" : "wta";
  if (normalized.includes("challenger")) return "challenger";
  if (normalized.includes("itf")) return "itf";
  if (normalized.includes("atp")) return "atp";
  // Some providers store a country/region in competition_label rather than
  // a tennis category. Treat that as unknown metadata, not a conflicting tour.
  return null;
}


/**
 * Resolve a complete provider fixture from both participant names plus event context.
 * This is intentionally pair-scoped: abbreviated names (e.g. "Pieleanu R.T.")
 * are not promoted to global aliases. Both names must independently match the
 * two players of exactly one scheduled event within the four-hour tolerance.
 */
/**
 * Resolve a complete provider fixture from both participant names plus event context.
 * Abbreviated names are never promoted to global aliases. Both names must match
 * the canonical pair on one unique event already corroborated by another provider.
 * A provider-only event can be re-homed only when its existing pair also matches
 * the same names/context and the target has no conflicting mapping from that provider.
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
      WHERE e.scheduled_at BETWEEN $1::timestamptz-interval '4 hours'
                               AND $1::timestamptz+interval '4 hours'
        AND COALESCE(e.status,'scheduled')='scheduled'
        AND EXISTS (
          SELECT 1 FROM tennis_event_provider_ids corroborating
           WHERE corroborating.event_id=e.id AND corroborating.provider<>$2
        )`,
    [input.scheduledAt, input.provider],
  );

  const viable = candidates.rows.filter((row: Row) => {
    if (!row.tournament_name || !tournamentCompatible(input.tournamentName!, String(row.tournament_name))) return false;
    if (input.competitionLabel && row.competition_label) {
      const incomingFamily = categoryFamily(input.competitionLabel);
      const existingFamily = categoryFamily(String(row.competition_label));
      if (incomingFamily && existingFamily && incomingFamily !== existingFamily) return false;
    }
    // A matching surname token is sufficient for each participant. Given names
    // and initials vary between bookmakers; uniqueness comes from requiring
    // both players, tournament, tour family, start time and corroboration.
    const direct = participantSurnameAnchorMatches(observedA, String(row.player_a_name)) &&
      participantSurnameAnchorMatches(observedB, String(row.player_b_name));
    const reversed = participantSurnameAnchorMatches(observedA, String(row.player_b_name)) &&
      participantSurnameAnchorMatches(observedB, String(row.player_a_name));
    return direct || reversed;
  });
  if (viable.length > 1) {
    throw new Error("canonical_event_name_context_ambiguous: multiple shared events match both participant names and tournament");
  }
  if (!viable.length) return null;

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
        normalizeIdentityText(observed) === normalizeIdentityText(existingName) ||
        playerNameCompatible(observed, existingName);
      const oldPairMatches =
        (matchesExistingName(observedA, String(current.player_a_name)) && matchesExistingName(observedB, String(current.player_b_name))) ||
        (matchesExistingName(observedA, String(current.player_b_name)) && matchesExistingName(observedB, String(current.player_a_name)));
      const oldTime = new Date(current.scheduled_at).getTime();
      const sameContext = oldPairMatches && Number.isFinite(oldTime) &&
        Math.abs(oldTime - input.scheduledAt.getTime()) <= EVENT_MATCH_FALLBACK_WINDOW_HOURS * 60 * 60_000 &&
        current.tournament_name && tournamentCompatible(input.tournamentName, String(current.tournament_name));
      if (!sameContext || current.has_other_provider_links) {
        throw new Error("provider_event_identity_conflict: existing provider mapping is not a provider-only abbreviated-name duplicate");
      }
      const collision = await client.query(
        "SELECT 1 FROM tennis_event_provider_ids WHERE event_id=$1 AND provider=$2 AND provider_event_id<>$3",
        [targetEventId, input.provider, input.providerEventId],
      );
      if (collision.rowCount) {
        throw new Error("canonical_event_name_context_provider_collision: target already has another event from this provider");
      }
      await client.query(
        "UPDATE tennis_event_provider_ids SET event_id=$1,mapping_method='two_player_names_context_relinked',confidence=0.9 WHERE provider=$2 AND provider_event_id=$3",
        [targetEventId, input.provider, input.providerEventId],
      );
      method = "two_player_names_context_relinked";
    }
  }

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
       AND e.scheduled_at BETWEEN $3::timestamptz-interval '35 minutes'
                              AND $3::timestamptz+interval '35 minutes'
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
  if (matchingCandidates.length > 1) {
    throw new Error("canonical_event_external_id_ambiguous: multiple events share the same external event ID and player pair");
  }
  if (!matchingCandidates.length) return null;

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
  return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/)
    .filter((token) => token.length > 1);
}

function opponentNameMatches(sourceName: unknown, candidateName: unknown): boolean {
  const source = comparableNameTokens(sourceName);
  const candidate = comparableNameTokens(candidateName);
  if (!source.length || !candidate.length) return false;
  const candidateSet = new Set(candidate);
  const overlap = new Set(source.filter((token) => candidateSet.has(token))).size;
  return overlap >= 2 && overlap / Math.max(source.length, candidate.length) >= 0.5;
}

export async function resolveOrCreateCanonicalEvent(client: Client, input: CanonicalEventInput): Promise<{ eventId: string; method: "provider_id" | "two_player_pair" | "two_player_pair_extended_time" | "two_player_pair_extended_time_relinked" | "two_player_names_context" | "two_player_names_context_relinked" | "one_player_context" | "created" }> {
  if (!Number.isFinite(input.scheduledAt.getTime())) throw new Error("canonical_event_requires_valid_start_time");

  // Shared pair-context fallback applies to every provider. It is intentionally
  // stricter than player-name lookup: both participants, tournament, tour family,
  // narrow start-time window and one corroborating bookmaker must agree.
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
            EXISTS(SELECT 1 FROM tennis_event_provider_ids other
                   WHERE other.event_id=e.id AND other.provider<>p.provider) AS has_other_provider_links
     FROM tennis_event_provider_ids p JOIN tennis_events e ON e.id=p.event_id
     WHERE p.provider=$1 AND p.provider_event_id=$2`,
    [input.provider, input.providerEventId],
  );
  if (linked.rowCount) {
    const row = linked.rows[0];
    const pair = [String(row.player_a_id), String(row.player_b_id)];
    if (!knownPlayers.every(id => pair.includes(id))) {
      throw new Error("provider_event_identity_conflict: existing provider ID is linked to a different player");
    }

    // Existing mappings normally remain authoritative. The exception is a
    // provider-only event outside the narrow window: it may be re-homed when
    // one already-shared canonical event has the exact same player pair,
    // compatible tournament and category within four hours.
    const linkedTime = new Date(row.scheduled_at).getTime();
    if (knownPlayers.length === 2 && !row.has_other_provider_links) {
      const alternatives = await client.query(
        `SELECT e.id,e.scheduled_at,e.tournament_name,e.competition_label
         FROM tennis_events e
         WHERE e.id<>$3
           AND ((e.player_a_id=$1 AND e.player_b_id=$2) OR (e.player_a_id=$2 AND e.player_b_id=$1))
           AND e.scheduled_at BETWEEN $4::timestamptz-interval '${EVENT_MATCH_FALLBACK_WINDOW_HOURS} hours'
                                  AND $4::timestamptz+interval '${EVENT_MATCH_FALLBACK_WINDOW_HOURS} hours'
           AND EXISTS(SELECT 1 FROM tennis_event_provider_ids other
                      WHERE other.event_id=e.id AND other.provider<>$5)
         ORDER BY abs(extract(epoch FROM (e.scheduled_at-$4::timestamptz)))`,
        [playerA, playerB, String(row.id), input.scheduledAt, input.provider],
      );
      const compatible = alternatives.rows.filter((candidate: Row) => {
        const candidateTime = new Date(candidate.scheduled_at).getTime();
        if (Number.isFinite(linkedTime) && Number.isFinite(candidateTime) &&
            Math.abs(candidateTime - linkedTime) <= EVENT_MATCH_WINDOW_MINUTES * 60_000) return false;
        if (!input.tournamentName || !candidate.tournament_name ||
            !tournamentCompatible(input.tournamentName, String(candidate.tournament_name))) return false;
        if (input.competitionLabel && candidate.competition_label) {
          const incomingFamily = categoryFamily(input.competitionLabel);
          const existingFamily = categoryFamily(String(candidate.competition_label));
          if (incomingFamily && existingFamily && incomingFamily !== existingFamily) return false;
        }
        return true;
      });
      if (compatible.length > 1) {
        throw new Error("canonical_event_ambiguous_extended_time_relink: multiple shared events match the existing provider mapping");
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
          "UPDATE tennis_event_provider_ids SET event_id=$1,mapping_method='two_player_pair_extended_time_relinked',confidence=0.9 WHERE provider=$2 AND provider_event_id=$3",
          [targetEventId, input.provider, input.providerEventId],
        );
        return { eventId: targetEventId, method: "two_player_pair_extended_time_relinked" };
      }
    }
    return { eventId: String(row.id), method: "provider_id" };
  }

  // First pass: both canonical players. The inclusive 35-minute window
  // accommodates provider start-time offsets while remaining deliberately narrow.
  const exact = await client.query(
    knownPlayers.length === 2
      ? `SELECT e.id,e.player_a_id,e.player_b_id,e.scheduled_at,e.tournament_name,e.competition_label,
                pa.display_name AS player_a_name,pb.display_name AS player_b_name
         FROM tennis_events e
         LEFT JOIN tennis_players pa ON pa.id=e.player_a_id
         LEFT JOIN tennis_players pb ON pb.id=e.player_b_id
         WHERE ((player_a_id=$1 AND player_b_id=$2) OR (player_a_id=$2 AND player_b_id=$1))
           AND scheduled_at BETWEEN $3::timestamptz-interval '${EVENT_MATCH_WINDOW_MINUTES} minutes'
                                AND $3::timestamptz+interval '${EVENT_MATCH_WINDOW_MINUTES} minutes'
         ORDER BY abs(extract(epoch FROM (scheduled_at-$3::timestamptz)))`
      : `SELECT e.id,e.player_a_id,e.player_b_id,e.scheduled_at,e.tournament_name,e.competition_label,
                pa.display_name AS player_a_name,pb.display_name AS player_b_name
         FROM tennis_events e
         LEFT JOIN tennis_players pa ON pa.id=e.player_a_id
         LEFT JOIN tennis_players pb ON pb.id=e.player_b_id
         WHERE (player_a_id=$1 OR player_b_id=$1)
           AND scheduled_at BETWEEN $2::timestamptz-interval '${EVENT_MATCH_WINDOW_MINUTES} minutes'
                                AND $2::timestamptz+interval '${EVENT_MATCH_WINDOW_MINUTES} minutes'
         ORDER BY abs(extract(epoch FROM (scheduled_at-$2::timestamptz)))`,
    knownPlayers.length === 2 ? [playerA, playerB, input.scheduledAt] : [playerA, input.scheduledAt],
  );
  const viable = exact.rows.filter((row: Row) => {
    if (input.competitionLabel && row.competition_label) {
      const incomingFamily = categoryFamily(input.competitionLabel);
      const existingFamily = categoryFamily(String(row.competition_label));
      if (incomingFamily && existingFamily && incomingFamily !== existingFamily) return false;
    }
    // With both player IDs known, player pair + narrow time window is the
    // primary identity. Tournament labels vary heavily by provider and locale
    // (Trnava/Trnawa, Copenhagen/Kopenhaga, Monastir/Monastyr), so use them
    // to rank multiple candidates, not to reject a unique two-player match.
    // With only one known player, tournament context remains mandatory before
    // inferring the opponent.
    if (knownPlayers.length === 1) {
      if (input.tournamentName && row.tournament_name &&
          !tournamentCompatible(input.tournamentName, String(row.tournament_name))) return false;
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
  const tournamentMatches = viable.filter((row: Row) =>
    Boolean(input.tournamentName && row.tournament_name &&
      tournamentCompatible(input.tournamentName, String(row.tournament_name)))
  );
  const ranked = tournamentMatches.length ? tournamentMatches : viable;
  if (ranked.length > 1) throw new Error("canonical_event_ambiguous: multiple events share player pair, time and competition context");
  if (ranked.length === 1) {
    if (knownPlayers.length === 1) {
      const row = ranked[0];
      const inferred = String(row.player_a_id) === playerA ? String(row.player_b_id) : String(row.player_a_id);
      if (!inferred || inferred === playerA) throw new Error("canonical_event_cannot_infer_opponent");
      return { eventId: String(row.id), method: "one_player_context" };
    }
    return { eventId: String(ranked[0].id), method: "two_player_pair" };
  }

  // Controlled fallback: only a fully resolved two-player pair may use the
  // wider window. Unlike the primary pass, the fallback requires a compatible
  // tournament name as well as a non-conflicting competition family. This
  // avoids joining another round/match involving the same player pair context.
  // One-player inference deliberately remains limited to the narrow window.
  if (knownPlayers.length === 2) {
    const extended = await client.query(
      `SELECT e.id,e.player_a_id,e.player_b_id,e.scheduled_at,e.tournament_name,e.competition_label
       FROM tennis_events e
       WHERE ((player_a_id=$1 AND player_b_id=$2) OR (player_a_id=$2 AND player_b_id=$1))
         AND scheduled_at BETWEEN $3::timestamptz-interval '${EVENT_MATCH_FALLBACK_WINDOW_HOURS} hours'
                              AND $3::timestamptz+interval '${EVENT_MATCH_FALLBACK_WINDOW_HOURS} hours'
       ORDER BY abs(extract(epoch FROM (scheduled_at-$3::timestamptz)))`,
      [playerA, playerB, input.scheduledAt],
    );
    const extendedViable = extended.rows.filter((row: Row) => {
      if (!input.tournamentName || !row.tournament_name ||
          !tournamentCompatible(input.tournamentName, String(row.tournament_name))) return false;
      if (input.competitionLabel && row.competition_label) {
        const incomingFamily = categoryFamily(input.competitionLabel);
        const existingFamily = categoryFamily(String(row.competition_label));
        if (incomingFamily && existingFamily && incomingFamily !== existingFamily) return false;
      }
      return true;
    });
    if (extendedViable.length > 1) {
      throw new Error("canonical_event_ambiguous_extended_time: multiple events share player pair and tournament within four hours");
    }
    if (extendedViable.length === 1) {
      return { eventId: String(extendedViable[0].id), method: "two_player_pair_extended_time" };
    }
  }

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
