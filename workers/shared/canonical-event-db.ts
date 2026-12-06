import type { Client } from "pg";
import { normalizeIdentityText, tournamentCompatible } from "./event-identity";

type Row = Record<string, any>;

function categoryFamily(value: string): string {
  const normalized = normalizeIdentityText(value);
  if (normalized.includes("wta")) return normalized.includes("125") ? "wta_125" : "wta";
  if (normalized.includes("challenger")) return "challenger";
  if (normalized.includes("itf")) return "itf";
  if (normalized.includes("atp")) return "atp";
  return normalized;
}

export type CanonicalEventInput = {
  provider: string;
  providerEventId: string;
  playerIds: [string, string];
  scheduledAt: Date;
  tournamentName: string | null;
  competitionLabel: string | null;
  sourcePayload?: Row;
};

export async function resolveOrCreateCanonicalEvent(client: Client, input: CanonicalEventInput): Promise<{ eventId: string; method: "provider_id" | "two_player_pair" | "created" }> {
  const [playerA, playerB] = [...input.playerIds].sort();
  if (!playerA || !playerB || playerA === playerB) throw new Error("canonical_event_requires_two_distinct_players");
  if (!Number.isFinite(input.scheduledAt.getTime())) throw new Error("canonical_event_requires_valid_start_time");

  // All provider sync paths call this inside a transaction. Serialize resolution
  // for the same unordered player pair across providers to prevent duplicate event
  // creation when two bookmakers ingest the same fixture concurrently.
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
    ["canonical-event-resolution", [playerA, playerB].join(":")],
  );

  const linked = await client.query(
    `SELECT e.id,e.player_a_id,e.player_b_id
     FROM tennis_event_provider_ids p JOIN tennis_events e ON e.id=p.event_id
     WHERE p.provider=$1 AND p.provider_event_id=$2`,
    [input.provider, input.providerEventId],
  );
  if (linked.rowCount) {
    const row = linked.rows[0];
    const pair = [String(row.player_a_id), String(row.player_b_id)].sort();
    if (pair[0] !== playerA || pair[1] !== playerB) {
      throw new Error("provider_event_identity_conflict: existing provider ID is linked to a different player pair");
    }
    return { eventId: String(row.id), method: "provider_id" };
  }

  // First pass: both canonical players. A narrow time window prevents two editions
  // of the same tournament or a rescheduled fixture from collapsing into one event.
  const exact = await client.query(
    `SELECT id,scheduled_at,tournament_name,competition_label
     FROM tennis_events
     WHERE ((player_a_id=$1 AND player_b_id=$2) OR (player_a_id=$2 AND player_b_id=$1))
       AND scheduled_at BETWEEN $3::timestamptz-interval '30 minutes'
                            AND $3::timestamptz+interval '30 minutes'
     ORDER BY abs(extract(epoch FROM (scheduled_at-$3::timestamptz)))`,
    [playerA, playerB, input.scheduledAt],
  );
  const viable = exact.rows.filter((row: Row) => {
    if (input.competitionLabel && row.competition_label) {
      if (categoryFamily(input.competitionLabel) !== categoryFamily(String(row.competition_label))) return false;
    }
    if (input.tournamentName && row.tournament_name) {
      if (!tournamentCompatible(input.tournamentName, String(row.tournament_name))) return false;
    }
    return true;
  });
  if (viable.length > 1) throw new Error("canonical_event_ambiguous: multiple events share player pair, time and competition context");
  if (viable.length === 1) return { eventId: String(viable[0].id), method: "two_player_pair" };

  const created = await client.query(
    `INSERT INTO tennis_events(player_a_id,player_b_id,scheduled_at,tournament_name,competition_label,status,metadata)
     VALUES($1,$2,$3,$4,$5,'scheduled',$6::jsonb) RETURNING id`,
    [playerA, playerB, input.scheduledAt, input.tournamentName, input.competitionLabel,
      JSON.stringify({ ...(input.sourcePayload ?? {}), canonical_event_created_by: input.provider, provider_event_id: input.providerEventId })],
  );
  return { eventId: String(created.rows[0].id), method: "created" };
}
