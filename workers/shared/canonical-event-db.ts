import type { Client } from "pg";
import { normalizeIdentityText, tournamentCompatible } from "./event-identity";

type Row = Record<string, any>;
const EVENT_MATCH_WINDOW_MINUTES = 35;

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

export type CanonicalEventInput = {
  provider: string;
  providerEventId: string;
  playerIds: [string | null, string | null];
  scheduledAt: Date;
  tournamentName: string | null;
  competitionLabel: string | null;
  sourcePayload?: Row;
  allowCreate?: boolean;
};

export async function resolveOrCreateCanonicalEvent(client: Client, input: CanonicalEventInput): Promise<{ eventId: string; method: "provider_id" | "two_player_pair" | "one_player_context" | "created" }> {
  const knownPlayers = input.playerIds.filter((id): id is string => Boolean(id));
  if (!knownPlayers.length || new Set(knownPlayers).size !== knownPlayers.length) {
    throw new Error("canonical_event_requires_at_least_one_distinct_player");
  }
  if (!Number.isFinite(input.scheduledAt.getTime())) throw new Error("canonical_event_requires_valid_start_time");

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
    `SELECT e.id,e.player_a_id,e.player_b_id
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
    return { eventId: String(row.id), method: "provider_id" };
  }

  // First pass: both canonical players. The inclusive 35-minute window
  // accommodates provider start-time offsets while remaining deliberately narrow.
  const exact = await client.query(
    knownPlayers.length === 2
      ? `SELECT id,player_a_id,player_b_id,scheduled_at,tournament_name,competition_label
         FROM tennis_events
         WHERE ((player_a_id=$1 AND player_b_id=$2) OR (player_a_id=$2 AND player_b_id=$1))
           AND scheduled_at BETWEEN $3::timestamptz-interval '${EVENT_MATCH_WINDOW_MINUTES} minutes'
                                AND $3::timestamptz+interval '${EVENT_MATCH_WINDOW_MINUTES} minutes'
         ORDER BY abs(extract(epoch FROM (scheduled_at-$3::timestamptz)))`
      : `SELECT id,player_a_id,player_b_id,scheduled_at,tournament_name,competition_label
         FROM tennis_events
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
    if (knownPlayers.length === 1 && input.tournamentName && row.tournament_name) {
      if (!tournamentCompatible(input.tournamentName, String(row.tournament_name))) return false;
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
