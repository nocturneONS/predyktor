import type { Client } from "pg";

type Row = Record<string, any>;

export function normalizePlayerIdentityName(value: unknown): string {
  return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

export function initialSurnameKey(normalized: string): { initial: string; surname: string } | null {
  const parts = normalized.split(" ").filter(Boolean);
  if (parts.length !== 2) return null;
  if (parts[0].length === 1 && parts[1].length > 1) return { initial: parts[0], surname: parts[1] };
  if (parts[1].length === 1 && parts[0].length > 1) return { initial: parts[1], surname: parts[0] };
  return null;
}

export function rotations(normalized: string): string[] {
  const parts = normalized.split(" ").filter(Boolean);
  return [...new Set(parts.map((_, i) => [...parts.slice(i), ...parts.slice(0, i)].join(" ")))];
}

async function candidateIds(client: Client, sql: string, values: unknown[]): Promise<string[]> {
  const result = await client.query(sql, values);
  return [...new Set(result.rows.map((row: Row) => String(row.player_id ?? row.id)))];
}

export async function resolveCanonicalPlayer(
  client: Client,
  input: {
    name: string;
    provider: string;
    providerPlayerId?: string | null;
    providerName?: string | null;
    providerSlug?: string | null;
    sourceContext?: Row;
  },
): Promise<string> {
  const name = String(input.name ?? "").trim();
  const normalized = normalizePlayerIdentityName(name);
  const provider = String(input.provider ?? "").trim().toLowerCase();
  if (!name || !normalized || !provider) throw new Error("Player identity requires name and provider");

  let playerId: string | null = null;
  if (input.providerPlayerId) {
    const linked = await client.query(
      "SELECT player_id FROM tennis_player_provider_ids WHERE provider=$1 AND provider_player_id=$2",
      [provider, String(input.providerPlayerId)],
    );
    if (linked.rowCount) playerId = String(linked.rows[0].player_id);
  }

  let ambiguousCandidates: string[] = [];
  if (!playerId) {
    const key = initialSurnameKey(normalized);
    if (key) {
      const initials = await candidateIds(
        client,
        `SELECT id FROM tennis_players
         WHERE split_part(normalized_name,' ',array_length(string_to_array(normalized_name,' '),1))=$1
           AND left(split_part(normalized_name,' ',1),1)=$2`,
        [key.surname, key.initial],
      );
      if (initials.length === 1) playerId = initials[0];
      else if (initials.length > 1) ambiguousCandidates = initials;
    }
  }

  if (!playerId && !initialSurnameKey(normalized)) {
    const exact = await candidateIds(
      client,
      "SELECT DISTINCT player_id FROM tennis_player_aliases WHERE normalized_alias=$1 AND status='confirmed'",
      [normalized],
    );
    if (exact.length === 1) playerId = exact[0];
    else if (exact.length > 1) {
      ambiguousCandidates = exact;
      for (const candidate of rotations(normalized).slice(1)) {
        const rotated = await candidateIds(
          client,
          "SELECT DISTINCT player_id FROM tennis_player_aliases WHERE normalized_alias=$1 AND status='confirmed'",
          [candidate],
        );
        if (rotated.length === 1) { playerId = rotated[0]; ambiguousCandidates = []; break; }
        if (rotated.length > 1 && !ambiguousCandidates.length) ambiguousCandidates = rotated;
      }
    }
  }

  if (!playerId && !initialSurnameKey(normalized)) {
    const exactPlayers = await candidateIds(
      client, "SELECT id FROM tennis_players WHERE normalized_name=$1", [normalized],
    );
    if (exactPlayers.length === 1) playerId = exactPlayers[0];
    else if (exactPlayers.length > 1) ambiguousCandidates = exactPlayers;
  }

  if (!playerId) {
    const provisional = await client.query(
      `SELECT id FROM tennis_players
       WHERE normalized_name=$1 AND metadata->>'source'=$2
         AND metadata->>'provisional_identity'='true'
       ORDER BY created_at LIMIT 1`,
      [normalized, provider],
    );
    if (provisional.rowCount) playerId = String(provisional.rows[0].id);
  }

  if (!playerId) {
    const inserted = await client.query(
      "INSERT INTO tennis_players(display_name,normalized_name,metadata) VALUES($1,$2,$3::jsonb) RETURNING id",
      [name, normalized, JSON.stringify({
        provisional_identity: ambiguousCandidates.length > 0,
        source: provider,
      })],
    );
    playerId = String(inserted.rows[0].id);
  }

  if (ambiguousCandidates.length) {
    await client.query(
      `INSERT INTO tennis_player_identity_review
       (observed_name,normalized_name,provider,provider_player_id,candidate_player_ids,source_context)
       SELECT $1,$2,$3,$4,$5::jsonb,$6::jsonb
       WHERE NOT EXISTS (
         SELECT 1 FROM tennis_player_identity_review
         WHERE provider=$3 AND normalized_name=$2 AND status='pending'
       )`,
      [name, normalized, provider, input.providerPlayerId ?? null,
        JSON.stringify(ambiguousCandidates), JSON.stringify(input.sourceContext ?? {})],
    );
  }

  if (input.providerPlayerId) {
    const linked = await client.query(
      `INSERT INTO tennis_player_provider_ids
       (player_id,provider,provider_player_id,provider_name,provider_slug,metadata,first_seen_at,last_seen_at)
       VALUES($1,$2,$3,$4,$5,$6::jsonb,now(),now())
       ON CONFLICT(provider,provider_player_id) DO UPDATE SET last_seen_at=now(),
         provider_name=COALESCE(EXCLUDED.provider_name,tennis_player_provider_ids.provider_name),
         provider_slug=COALESCE(EXCLUDED.provider_slug,tennis_player_provider_ids.provider_slug),
         metadata=CASE WHEN EXCLUDED.metadata='{}'::jsonb THEN tennis_player_provider_ids.metadata ELSE EXCLUDED.metadata END
       RETURNING player_id`,
      [playerId, provider, String(input.providerPlayerId), input.providerName ?? name,
        input.providerSlug ?? null, JSON.stringify(input.sourceContext ?? {})],
    );
    if (linked.rowCount) playerId = String(linked.rows[0].player_id);
  }

  await client.query(
    `INSERT INTO tennis_player_aliases
     (player_id,alias,normalized_alias,provider,alias_type,confidence,status)
     VALUES($1,$2,$3,$4,'display_name',0.95,'confirmed')
     ON CONFLICT(player_id,provider,normalized_alias,alias_type) DO NOTHING`,
    [playerId, name, normalized, provider],
  );
  if (input.providerSlug) {
    const slug = String(input.providerSlug);
    const slugNormalized = normalizePlayerIdentityName(slug.replace(/-/g, " "));
    if (slugNormalized) await client.query(
      `INSERT INTO tennis_player_aliases
       (player_id,alias,normalized_alias,provider,alias_type,confidence,status)
       VALUES($1,$2,$3,$4,'slug',0.95,'confirmed')
       ON CONFLICT(player_id,provider,normalized_alias,alias_type) DO NOTHING`,
      [playerId, slug, slugNormalized, provider],
    );
  }
  return playerId;
}
