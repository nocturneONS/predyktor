import type { Client } from "pg";
import { identityTokenCompatible, normalizeIdentityText, tournamentCompatible } from "./event-identity";
import { participantHasSharedNamePhrase, participantPairMatchesByNamePhrases } from "./name-phrase-match";

type Row = Record<string, any>;

/** Extract only fields confirmed to carry cross-bookmaker Sportradar/Betradar event IDs. */
export function extractSharedExternalEventIds(payload: Row | null | undefined): string[] {
  if (!payload || typeof payload !== "object") return [];
  const roots = [payload, payload.raw, payload.event, payload.fixture, payload.sourcePayload]
    .filter((value): value is Row => Boolean(value) && typeof value === "object" && !Array.isArray(value));
  const ids = new Set<string>();
  for (const root of roots) {
    for (const key of ["sid", "betradar_id", "remoteId", "remote_id", "sportradarId"]) {
      const value = root[key];
      if (value !== null && value !== undefined && String(value).trim()) ids.add(String(value).trim());
    }
    for (const value of Array.isArray(root.sportradarIds) ? root.sportradarIds : []) {
      if (value !== null && value !== undefined && String(value).trim()) ids.add(String(value).trim());
    }
  }
  return [...ids];
}
function warsawDateOrdinal(value: string | Date): number {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return Number.NEGATIVE_INFINITY;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date);
  const part = (type: string) => Number(parts.find(item => item.type === type)?.value ?? "0");
  return Date.UTC(part("year"), part("month") - 1, part("day")) / 86_400_000;
}

/**
 * Each participant must contribute at least one complete word/phrase longer
 * than an initial. Both players and the Warsaw calendar date must match;
 * tournament labels and kickoff clock time are deliberately not identity keys.
 */
export function participantNameMatches(observed: string, canonical: string, aliases: unknown = []): boolean {
  const candidates = [canonical, ...(Array.isArray(aliases) ? aliases : [])]
    .map(value => String(value ?? "").trim())
    .filter(Boolean);
  return candidates.some(candidate => {
    const observedTokens = normalizeIdentityText(observed).split(" ").filter(Boolean);
    const canonicalTokens = normalizeIdentityText(candidate).split(" ").filter(Boolean);
    if (normalizeIdentityText(observed) === normalizeIdentityText(candidate)) return true;
    const observedInitials = observedTokens.filter(token => token.length === 1);
    if (!observedInitials.length) return participantHasSharedNamePhrase(observed, candidate);

    // When the provider supplies initials, every observed full token must match
    // and every remaining canonical full token must be accounted for by one
    // matching initial. This prevents a shared surname plus an unrelated initial
    // from resolving to the wrong player.
    const observedWords = observedTokens.filter(token => token.length > 1);
    const remainingCanonical = canonicalTokens.filter(token => token.length > 1);
    if (!observedWords.length || !remainingCanonical.length) return false;
    for (const word of observedWords) {
      const matchIndex = remainingCanonical.findIndex(token => identityTokenCompatible(word, token));
      if (matchIndex < 0) return false;
      remainingCanonical.splice(matchIndex, 1);
    }
    if (remainingCanonical.length !== observedInitials.length) return false;
    const suppliedInitials = [...observedInitials].sort();
    const canonicalInitials = remainingCanonical.map(token => token[0]).sort();
    return suppliedInitials.every((initial, index) => initial === canonicalInitials[index]);
  });
}

function hasMeaningfulTournamentName(value: unknown): boolean {
  const generic = new Set([
    "atp","wta","itf","challenger","chall","tour","tennis","men","women","singles",
    "singiel","korty","court","hard","clay","grass","indoor","outdoor","twarde",
    "ziemne","trawiaste","qualification","qualifications","qualifying","qualifier",
    "qualifiers","kwalifikacje","kwalifikacja","main","draw","live","watch","stream",
  ]);
  return normalizeIdentityText(value).split(" ").some(token => token.length > 1 && !generic.has(token));
}

/**
 * Resolve a complete provider fixture from both participant names plus event context.
 * Abbreviated names are never promoted to global aliases. Both names must match
 * the canonical pair on one unique event already corroborated by another provider.
 * An existing provider mapping can be re-homed only when its existing pair also
 * matches the same names/context and the target has no conflicting mapping from that provider.
 */
export async function reopenChangedProviderEventReview(
  client: Client,
  input: {
    provider: string;
    providerEventId: string;
    observedFixture: Row;
    candidateEventIds?: string[];
    reason: string;
  },
): Promise<void> {
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
    ["canonical-event-name-context", `${input.provider}:${input.providerEventId}`],
  );
  const fixture = {
    ...input.observedFixture,
    reason: input.reason,
    provider_event_id: input.providerEventId,
  };
  const existing = await client.query(
    `SELECT * FROM admin_event_match_reviews
      WHERE provider=$1 AND provider_event_id=$2 FOR UPDATE`,
    [input.provider, input.providerEventId],
  );
  if (existing.rowCount && !["pending", "deferred"].includes(String(existing.rows[0].status))) {
    await client.query(
      `INSERT INTO admin_event_match_review_history
         (review_id,provider,provider_event_id,previous_status,previous_review,reopen_reason)
       VALUES($1,$2,$3,$4,$5::jsonb,$6)`,
      [existing.rows[0].id, input.provider, input.providerEventId, existing.rows[0].status,
        JSON.stringify(existing.rows[0]), input.reason],
    );
  }
  await client.query(
    `INSERT INTO admin_event_match_reviews
       (provider,provider_event_id,observed_fixture,candidate_event_ids,status)
     VALUES($1,$2,$3::jsonb,$4::jsonb,'pending')
     ON CONFLICT(provider,provider_event_id) DO UPDATE SET
       observed_fixture=EXCLUDED.observed_fixture,
       candidate_event_ids=EXCLUDED.candidate_event_ids,
       status='pending',decision_event_id=NULL,decision_note=EXCLUDED.observed_fixture->>'reason',
       reviewed_by=NULL,reviewed_at=NULL,updated_at=now()`,
    [input.provider, input.providerEventId, JSON.stringify(fixture),
      JSON.stringify(input.candidateEventIds ?? [])],
  );
}

export async function resolveCanonicalEventByParticipantNames(
  client: Client,
  input: {
    provider: string;
    providerEventId: string;
    participantNames: [string, string];
    scheduledAt: Date;
    tournamentName: string | null;
    competitionLabel: string | null;
    fixtureName?: string | null;
    sourcePayload?: Row;
  },
): Promise<{ eventId: string; playerIds: [string, string]; method: "external_event_id" | "two_player_names_context" | "two_player_names_external_id" | "two_player_names_context_relinked" | "admin_manual_identity_review" } | null> {
  const [observedA, observedB] = input.participantNames.map(value => String(value ?? "").trim()) as [string, string];
  if (!observedA || !observedB || !Number.isFinite(input.scheduledAt.getTime()) ||
      observedA.localeCompare(observedB) === 0) return null;

  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
    ["canonical-event-name-context", `${input.provider}:${input.providerEventId}`],
  );

  // An explicitly approved provider-event mapping is durable. Reuse it only
  // when the same provider event ID still carries the exact approved participant
  // pair and Warsaw date; a changed payload must be reviewed again.
  const manualMapping = await client.query(
    `SELECT e.id,e.player_a_id,e.player_b_id,e.scheduled_at,e.tournament_name,
            ep.raw_payload->>'participant_a_name' AS approved_participant_a_name,
            ep.raw_payload->>'participant_b_name' AS approved_participant_b_name
       FROM tennis_event_provider_ids ep
       JOIN tennis_events e ON e.id=ep.event_id
      WHERE ep.provider=$1 AND ep.provider_event_id=$2
        AND ep.mapping_method='admin_manual_identity_review' AND ep.is_verified=true`,
    [input.provider, input.providerEventId],
  );
  if (manualMapping.rowCount) {
    const approved = manualMapping.rows[0];
    const approvedPair = [
      normalizeIdentityText(approved.approved_participant_a_name),
      normalizeIdentityText(approved.approved_participant_b_name),
    ].sort();
    const observedPair = [normalizeIdentityText(observedA), normalizeIdentityText(observedB)].sort();
    const sameDate = warsawDateOrdinal(new Date(approved.scheduled_at)) === warsawDateOrdinal(input.scheduledAt);
    if (!approvedPair[0] || !approvedPair[1] || approvedPair[0] !== observedPair[0]
      || approvedPair[1] !== observedPair[1] || !sameDate) {
      throw new Error("admin_manual_identity_mapping_conflict: provider event payload changed after manual approval");
    }
    return {
      eventId: String(approved.id),
      playerIds: [String(approved.player_a_id), String(approved.player_b_id)],
      method: "admin_manual_identity_review",
    };
  }

  const recordUnresolved = async (reason: string, ids: string[]) => {
    const observedFixture = {
      ...(input.sourcePayload ?? {}),
      fixture_name: input.fixtureName ?? input.sourcePayload?.name ?? input.sourcePayload?.event_name ?? null,
      participant_a_name: observedA,
      participant_b_name: observedB,
      scheduled_at: input.scheduledAt.toISOString(),
      tournament_name: input.tournamentName,
      competition_label: input.competitionLabel,
      reason,
    };
    await client.query(
      `INSERT INTO admin_event_match_reviews
         (provider,provider_event_id,observed_fixture,candidate_event_ids,status)
       VALUES($1,$2,$3::jsonb,$4::jsonb,'pending')
       ON CONFLICT(provider,provider_event_id) DO UPDATE SET
         observed_fixture=EXCLUDED.observed_fixture,
         candidate_event_ids=EXCLUDED.candidate_event_ids,
         updated_at=now()
       WHERE admin_event_match_reviews.status IN ('pending','deferred')`,
      [input.provider, input.providerEventId, JSON.stringify(observedFixture), JSON.stringify(ids)],
    );
  };

  // Shared Sportradar/Betradar identity is the primary cross-provider key.
  // Player display names, tournament labels/slugs and kickoff times are not
  // required when a unique, corroborated external event ID exists.
  const externalEventIds = extractSharedExternalEventIds(input.sourcePayload);
  if (externalEventIds.length) {
    const externalMatches = await client.query(
      `SELECT e.id,e.player_a_id,e.player_b_id,e.status,
              bool_or(p.provider='sts') AS has_sts_mapping,
              array_agg(DISTINCT p.provider) AS matching_providers
         FROM tennis_event_provider_ids p
         JOIN tennis_events e ON e.id=p.event_id
        WHERE p.provider<>$1
          AND (
            p.raw_payload->>'sid'=ANY($2::text[])
            OR p.raw_payload->>'betradar_id'=ANY($2::text[])
            OR p.raw_payload->>'remoteId'=ANY($2::text[])
            OR p.raw_payload->>'remote_id'=ANY($2::text[])
            OR p.raw_payload->>'sportradarId'=ANY($2::text[])
            OR COALESCE(p.raw_payload->'sportradarIds','[]'::jsonb) ?| $2::text[]
          )
        GROUP BY e.id,e.player_a_id,e.player_b_id,e.status`,
      [input.provider, externalEventIds],
    );
    let target = externalMatches.rows.length === 1 ? externalMatches.rows[0] : null;
    if (externalMatches.rows.length > 1) {
      // Prefer the STS-seeded canonical event only when exactly one exists.
      const stsCandidates = externalMatches.rows.filter((row: Row) => row.has_sts_mapping === true || row.has_sts_mapping === "t");
      if (stsCandidates.length === 1) target = stsCandidates[0];
      else {
        await recordUnresolved("shared_external_event_id_collision", externalMatches.rows.map((row: Row) => String(row.id)));
        return null;
      }
    }
    if (target) {
      const targetEventId = String(target.id);
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
        ["canonical-event-external-id-target", targetEventId],
      );
      const linked = await client.query(
        `SELECT ep.event_id,ep.mapping_method
           FROM tennis_event_provider_ids ep
          WHERE ep.provider=$1 AND ep.provider_event_id=$2
          FOR UPDATE`,
        [input.provider, input.providerEventId],
      );
      if (linked.rowCount && linked.rows[0].mapping_method === "admin_manual_identity_review"
          && String(linked.rows[0].event_id) !== targetEventId) {
        await recordUnresolved("shared_external_id_conflicts_with_manual_mapping", [targetEventId, String(linked.rows[0].event_id)]);
        return null;
      }
      if (linked.rowCount && String(linked.rows[0].event_id) !== targetEventId) {
        const providerCollision = await client.query(
          "SELECT 1 FROM tennis_event_provider_ids WHERE event_id=$1 AND provider=$2 AND provider_event_id<>$3",
          [targetEventId, input.provider, input.providerEventId],
        );
        if (providerCollision.rowCount) {
          await recordUnresolved("shared_external_id_provider_mapping_collision", [targetEventId, String(linked.rows[0].event_id)]);
          return null;
        }
        // Move only the provider mapping row: its markets and odds remain attached.
        await client.query(
          `UPDATE tennis_event_provider_ids
              SET event_id=$1,mapping_method='external_event_id',confidence=1.0,is_verified=true
            WHERE provider=$2 AND provider_event_id=$3`,
          [targetEventId, input.provider, input.providerEventId],
        );
      }
      await client.query(
        `UPDATE admin_event_match_reviews
            SET status='approved',decision_event_id=$3,
                decision_note='Automatically resolved by shared Sportradar/Betradar event ID; player names and tournament labels are non-primary metadata',
                reviewed_by=NULL,reviewed_at=now(),updated_at=now()
          WHERE provider=$1 AND provider_event_id=$2 AND status IN ('pending','deferred')`,
        [input.provider, input.providerEventId, targetEventId],
      );
      return {
        eventId: targetEventId,
        playerIds: [String(target.player_a_id), String(target.player_b_id)],
        method: "external_event_id",
      };
    }
  }

  const candidates = await client.query(
    `SELECT e.id,e.player_a_id,e.player_b_id,e.scheduled_at,e.tournament_name,e.competition_label,
            pa.display_name AS player_a_name,pb.display_name AS player_b_name,
            COALESCE((
              SELECT array_agg(DISTINCT a.alias)
                FROM tennis_player_aliases a
               WHERE a.player_id=pa.id AND a.status='confirmed'
                 AND NOT EXISTS (
                   SELECT 1
                     FROM tennis_player_aliases conflicting_alias
                     JOIN tennis_players conflicting_player ON conflicting_player.id=conflicting_alias.player_id
                    WHERE conflicting_alias.normalized_alias=a.normalized_alias
                      AND conflicting_alias.status='confirmed'
                      AND conflicting_alias.player_id<>a.player_id
                      AND to_jsonb(conflicting_player)->>'merged_into_player_id' IS NULL
                 )
            ), ARRAY[]::text[]) AS player_a_aliases,
            COALESCE((
              SELECT array_agg(DISTINCT a.alias)
                FROM tennis_player_aliases a
               WHERE a.player_id=pb.id AND a.status='confirmed'
                 AND NOT EXISTS (
                   SELECT 1
                     FROM tennis_player_aliases conflicting_alias
                     JOIN tennis_players conflicting_player ON conflicting_player.id=conflicting_alias.player_id
                    WHERE conflicting_alias.normalized_alias=a.normalized_alias
                      AND conflicting_alias.status='confirmed'
                      AND conflicting_alias.player_id<>a.player_id
                      AND to_jsonb(conflicting_player)->>'merged_into_player_id' IS NULL
                 )
            ), ARRAY[]::text[]) AS player_b_aliases
       FROM tennis_events e
       JOIN tennis_players pa ON pa.id=e.player_a_id
       JOIN tennis_players pb ON pb.id=e.player_b_id
      WHERE (e.scheduled_at AT TIME ZONE 'Europe/Warsaw')::date =
            ($1::timestamptz AT TIME ZONE 'Europe/Warsaw')::date
        AND COALESCE(e.status,'scheduled')='scheduled'
        AND EXISTS (
          SELECT 1 FROM tennis_event_provider_ids corroborating
           WHERE corroborating.event_id=e.id AND corroborating.provider<>$2
        )`,
    [input.scheduledAt, input.provider],
  );

  const pairNameMatches = (row: Row) => {
    // Both participants independently need one shared complete word/phrase.
    // The pair is unordered; neither a shared surname alone nor an initial is enough.
    const direct = participantNameMatches(observedA, String(row.player_a_name), row.player_a_aliases) &&
      participantNameMatches(observedB, String(row.player_b_name), row.player_b_aliases);
    const reversed = participantNameMatches(observedA, String(row.player_b_name), row.player_b_aliases) &&
      participantNameMatches(observedB, String(row.player_a_name), row.player_a_aliases);
    return direct || reversed;
  };
  const pairNameCandidates = candidates.rows.filter(pairNameMatches);
  // Without a shared external ID, both player names plus Warsaw date are the fallback.
  // Tournament labels and slugs are deliberately excluded from identity matching.
  const viable = pairNameCandidates;
  const candidateEventIds = [...new Set(candidates.rows
    .filter((row: Row) => {
      const firstMatches = participantNameMatches(observedA, String(row.player_a_name), row.player_a_aliases)
        || participantNameMatches(observedA, String(row.player_b_name), row.player_b_aliases);
      const secondMatches = participantNameMatches(observedB, String(row.player_a_name), row.player_a_aliases)
        || participantNameMatches(observedB, String(row.player_b_name), row.player_b_aliases);
      return firstMatches || secondMatches;
    })
    .map((row: Row) => String(row.id)))];

  const recordUnresolved = async (reason: string, ids: string[]) => {
    const observedFixture = {
      ...(input.sourcePayload ?? {}),
      fixture_name: input.fixtureName ?? input.sourcePayload?.name ?? input.sourcePayload?.event_name ?? null,
      participant_a_name: observedA,
      participant_b_name: observedB,
      scheduled_at: input.scheduledAt.toISOString(),
      tournament_name: input.tournamentName,
      competition_label: input.competitionLabel,
      reason,
    };
    await client.query(
      `INSERT INTO admin_event_match_reviews
         (provider,provider_event_id,observed_fixture,candidate_event_ids,status)
       VALUES($1,$2,$3::jsonb,$4::jsonb,'pending')
       ON CONFLICT(provider,provider_event_id) DO UPDATE SET
         observed_fixture=EXCLUDED.observed_fixture,
         candidate_event_ids=EXCLUDED.candidate_event_ids,
         updated_at=now()
       WHERE admin_event_match_reviews.status IN ('pending','deferred')`,
      [input.provider, input.providerEventId, JSON.stringify(observedFixture), JSON.stringify(ids)],
    );
  };

  // Start time is never an identity signal. Multiple canonical matches on the
  // same Europe/Warsaw date are ambiguous and must fail closed rather than pick by time.
  if (viable.length > 1) {
    await recordUnresolved("multiple_same_day_pair_matches", viable.map((row: Row) => String(row.id)));
    throw new Error("canonical_event_name_context_ambiguous: multiple shared events match the same fixture date");
  }
  if (!viable.length) {
    const reason = candidateEventIds.length ? "no_two_sided_name_match" : "no_corroborated_event_candidates";
    await recordUnresolved(reason, candidateEventIds);
    return null;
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
            COALESCE((
              SELECT array_agg(DISTINCT a.alias)
                FROM tennis_player_aliases a
               WHERE a.player_id=pa.id AND a.status='confirmed'
                 AND NOT EXISTS (
                   SELECT 1 FROM tennis_player_aliases ca
                   JOIN tennis_players cp ON cp.id=ca.player_id
                   WHERE ca.normalized_alias=a.normalized_alias AND ca.status='confirmed'
                     AND ca.player_id<>a.player_id
                     AND to_jsonb(cp)->>'merged_into_player_id' IS NULL
                 )
            ), ARRAY[]::text[]) AS player_a_aliases,
            COALESCE((
              SELECT array_agg(DISTINCT a.alias)
                FROM tennis_player_aliases a
               WHERE a.player_id=pb.id AND a.status='confirmed'
                 AND NOT EXISTS (
                   SELECT 1 FROM tennis_player_aliases ca
                   JOIN tennis_players cp ON cp.id=ca.player_id
                   WHERE ca.normalized_alias=a.normalized_alias AND ca.status='confirmed'
                     AND ca.player_id<>a.player_id
                     AND to_jsonb(cp)->>'merged_into_player_id' IS NULL
                 )
            ), ARRAY[]::text[]) AS player_b_aliases,
            EXISTS(SELECT 1 FROM tennis_event_provider_ids other
                    WHERE other.event_id=e.id AND other.provider<>$1) AS has_other_provider_links
       FROM tennis_event_provider_ids own
       JOIN tennis_events e ON e.id=own.event_id
       JOIN tennis_players pa ON pa.id=e.player_a_id
       JOIN tennis_players pb ON pb.id=e.player_b_id
      WHERE own.provider=$1 AND own.provider_event_id=$2`,
    [input.provider, input.providerEventId],
  );

  let method: "two_player_names_context" | "two_player_names_external_id" | "two_player_names_context_relinked" =
    target.has_shared_external_id === true || target.has_shared_external_id === "t"
      ? "two_player_names_external_id"
      : "two_player_names_context";
  if (existing.rowCount) {
    const current = existing.rows[0];
    if (String(current.id) !== targetEventId) {
      const oldPairMatches =
        (participantNameMatches(observedA, String(current.player_a_name), current.player_a_aliases) &&
          participantNameMatches(observedB, String(current.player_b_name), current.player_b_aliases)) ||
        (participantNameMatches(observedA, String(current.player_b_name), current.player_b_aliases) &&
          participantNameMatches(observedB, String(current.player_a_name), current.player_a_aliases));
      const oldDate = new Date(current.scheduled_at);
      const dayDelta = Number.isFinite(oldDate.getTime())
        ? Math.abs(warsawDateOrdinal(oldDate) - warsawDateOrdinal(input.scheduledAt))
        : Infinity;
      const sameContext = oldPairMatches && dayDelta === 0;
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

  const providerCollision = await client.query(
    "SELECT 1 FROM tennis_event_provider_ids WHERE event_id=$1 AND provider=$2 AND provider_event_id<>$3",
    [targetEventId, input.provider, input.providerEventId],
  );
  if (providerCollision.rowCount) {
    throw new Error("canonical_event_name_context_provider_collision: target already has another event from this provider");
  }

  await client.query(
    "UPDATE tennis_events SET scheduled_at=GREATEST(scheduled_at,$2::timestamptz),updated_at=now() WHERE id=$1",
    [targetEventId, input.scheduledAt],
  );

  // A deferred review can become safe automatically after both player aliases
  // are confirmed. Only close it after all provider-mapping collision checks pass.
  await client.query(
    `UPDATE admin_event_match_reviews
        SET status='approved',decision_event_id=$3,
            decision_note='Automatically resolved using both confirmed player identities, Warsaw date and compatible tournament context',
            reviewed_by=NULL,reviewed_at=now(),updated_at=now()
      WHERE provider=$1 AND provider_event_id=$2 AND status IN ('pending','deferred')`,
    [input.provider, input.providerEventId, targetEventId],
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
    tournamentName?: string | null;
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
    `SELECT ep.event_id,ep.mapping_method,e.player_a_id,e.player_b_id,e.scheduled_at
       FROM tennis_event_provider_ids ep
       JOIN tennis_events e ON e.id=ep.event_id
      WHERE ep.provider=$1 AND ep.provider_event_id=$2`,
    [input.provider, input.providerEventId],
  );
  if (linked.rowCount && linked.rows[0].mapping_method === "admin_manual_identity_review") {
    const current = linked.rows[0];
    const currentPair = [String(current.player_a_id), String(current.player_b_id)].sort();
    const incomingPair = [...incomingSorted];
    const samePair = currentPair[0] === incomingPair[0] && currentPair[1] === incomingPair[1];
    const sameDate = warsawDateOrdinal(new Date(current.scheduled_at)) === warsawDateOrdinal(input.scheduledAt);
    const sameTournament = !input.tournamentName || !current.tournament_name ||
      tournamentCompatible(input.tournamentName, String(current.tournament_name));
    if (!samePair || !sameDate || !sameTournament || String(current.event_id) !== eventId) {
      throw new Error("admin_manual_identity_mapping_conflict: external event evidence cannot override an approved provider mapping");
    }
  }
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

function singleEditApart(a: string, b: string): boolean {
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else { i++; j++; }
  }
  if (i < a.length || j < b.length) edits++;
  return edits === 1;
}

function mappedNameMatches(observed: string, canonical: string): boolean {
  if (participantHasSharedNamePhrase(observed, canonical)) return true;
  const source = comparableNameTokens(observed);
  const target = comparableNameTokens(canonical);
  const unmatchedSource = source.filter(token => !target.some(other => identityTokenCompatible(token, other)));
  const unmatchedTarget = target.filter(token => !source.some(other => identityTokenCompatible(token, other)));
  const overlap = source.length - unmatchedSource.length;
  // This exception is deliberately limited to an already-linked provider
  // fixture: require at least two shared full tokens and a single one-edit
  // spelling difference (e.g. Conner/Connor). It cannot accept a shared
  // surname alone or materially different first names.
  return overlap >= 2
    && overlap / Math.max(source.length, target.length) >= 0.5
    && unmatchedSource.length === 1
    && unmatchedTarget.length === 1
    && singleEditApart(unmatchedSource[0], unmatchedTarget[0]);
}

function mappedParticipantPairMatches(
  observed: [string | null, string | null],
  canonical: [string | null, string | null],
): boolean {
  if (!observed[0] || !observed[1] || !canonical[0] || !canonical[1]) return false;
  return (
    mappedNameMatches(observed[0], canonical[0]) &&
    mappedNameMatches(observed[1], canonical[1])
  ) || (
    mappedNameMatches(observed[0], canonical[1]) &&
    mappedNameMatches(observed[1], canonical[0])
  );
}

export async function resolveOrCreateCanonicalEvent(client: Client, input: CanonicalEventInput): Promise<{ eventId: string; method: "provider_id" | "two_player_pair" | "two_player_pair_extended_time" | "two_player_pair_extended_time_relinked" | "external_event_id" | "two_player_names_context" | "two_player_names_external_id" | "two_player_names_context_relinked" | "admin_manual_identity_review" | "one_player_context" | "created" }> {
  if (!Number.isFinite(input.scheduledAt.getTime())) throw new Error("canonical_event_requires_valid_start_time");

  // Non-STS providers can only reuse an STS-seeded event when both complete
  // participant phrases and the Europe/Warsaw calendar date identify one event.
  if (input.provider !== "sts" && input.playerNames?.[0] && input.playerNames?.[1]) {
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
            p.mapping_method,pa.display_name AS player_a_name,pb.display_name AS player_b_name,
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
    if (row.mapping_method === "admin_manual_identity_review") {
      const currentPair = [...pair].sort();
      const incomingPair = [...knownPlayers].sort();
      const samePair = currentPair[0] === incomingPair[0] && currentPair[1] === incomingPair[1];
      const sameDate = warsawDateOrdinal(new Date(row.scheduled_at)) === warsawDateOrdinal(input.scheduledAt);
      const sameTournament = !input.tournamentName || !row.tournament_name ||
        tournamentCompatible(input.tournamentName, String(row.tournament_name));
      if (!samePair || !sameDate || !sameTournament) {
        throw new Error("admin_manual_identity_mapping_conflict: provider event payload changed after manual approval");
      }
      return { eventId: String(row.id), method: "admin_manual_identity_review" };
    }
    if (!knownPlayers.every(id => pair.includes(id))) {
      const sameProviderFixture = input.playerNames?.[0] && input.playerNames?.[1]
        && warsawDateOrdinal(new Date(row.scheduled_at)) === warsawDateOrdinal(input.scheduledAt)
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
           AND (e.scheduled_at AT TIME ZONE 'Europe/Warsaw')::date =
                   ($4::timestamptz AT TIME ZONE 'Europe/Warsaw')::date
           AND COALESCE(e.status,'scheduled')='scheduled'
           AND EXISTS(SELECT 1 FROM tennis_event_provider_ids other WHERE other.event_id=e.id AND other.provider<>$5)`,
        [playerA, playerB, String(row.id), input.scheduledAt, input.provider],
      );
      const compatible = alternatives.rows.filter((candidate: Row) => {
        const linkedDate = new Date(row.scheduled_at);
        const candidateDate = new Date(candidate.scheduled_at);
        const dayDelta = Number.isFinite(linkedDate.getTime()) && Number.isFinite(candidateDate.getTime())
          ? Math.abs(warsawDateOrdinal(linkedDate) - warsawDateOrdinal(candidateDate))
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
           AND (scheduled_at AT TIME ZONE 'Europe/Warsaw')::date =
                   ($3::timestamptz AT TIME ZONE 'Europe/Warsaw')::date`
      : `SELECT e.id,e.player_a_id,e.player_b_id,e.scheduled_at,e.tournament_name,e.competition_label,
                pa.display_name AS player_a_name,pb.display_name AS player_b_name
         FROM tennis_events e
         LEFT JOIN tennis_players pa ON pa.id=e.player_a_id
         LEFT JOIN tennis_players pb ON pb.id=e.player_b_id
         WHERE (player_a_id=$1 OR player_b_id=$1)
           AND (scheduled_at AT TIME ZONE 'Europe/Warsaw')::date =
                   ($2::timestamptz AT TIME ZONE 'Europe/Warsaw')::date`,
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
    throw new Error("canonical_event_ambiguous: multiple events share the same player pair and tournament Europe/Warsaw date");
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
