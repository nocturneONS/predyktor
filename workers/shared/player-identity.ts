import type { Client } from "pg";

type Row = Record<string, any>;

export function normalizePlayerIdentityName(value: unknown): string {
  const latinVariants: Record<string, string> = {
    "ß": "ss", "æ": "ae", "œ": "oe", "ø": "o", "ł": "l",
    "đ": "dj", "ð": "d", "þ": "th", "ı": "i", "ħ": "h", "ŋ": "n",
  };
  return String(value ?? "")
    .replace(/[ßẞæÆœŒøØłŁđĐðÐþÞıİħĦŋŊ]/g, (char) =>
      latinVariants[char] ?? latinVariants[char.toLowerCase()] ?? char)
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

export function initialSurnameKey(normalized: string): { initial: string; surname: string } | null {
  const parts = normalized.split(" ").filter(Boolean);
  if (parts.length < 2) return null;
  const initials = parts.filter((part) => part.length === 1);
  const full = parts.filter((part) => part.length > 1);
  if (initials.length !== 1 || full.length < 1) return null;
  return { initial: initials[0], surname: full.join(" ") };
}

export function rotations(normalized: string): string[] {
  const parts = normalized.split(" ").filter(Boolean);
  return [...new Set(parts.map((_, i) => [...parts.slice(i), ...parts.slice(0, i)].join(" ")))];
}

export function playerNameMatchScore(observed: string, canonical: string): number {
  const source = observed.split(" ").filter(Boolean);
  const target = canonical.split(" ").filter(Boolean);
  const full = source.filter((part) => part.length > 1);
  const initials = source.filter((part) => part.length === 1);
  if (!full.length || !target.length) return 0;
  const unmatched = [...target];
  for (const token of full) {
    const index = unmatched.indexOf(token);
    if (index < 0) return 0;
    unmatched.splice(index, 1);
  }
  for (const initial of initials) {
    const index = unmatched.findIndex((token) => token.startsWith(initial));
    if (index < 0) return 0;
    unmatched.splice(index, 1);
  }
  return full.length + initials.length === target.length ? 1 : 0;
}

async function candidateIds(client: Client, sql: string, values: unknown[], rejectAbbreviated = false): Promise<string[]> {
  const result = await client.query(sql, values);
  return [...new Set(result.rows
    .filter((row: Row) => !rejectAbbreviated || !String(row.normalized_name ?? "").split(" ").some((token) => token.length === 1))
    .map((row: Row) => String(row.player_id ?? row.id)))];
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
    createIfMissing?: boolean;
  },
): Promise<string> {
  const name = String(input.name ?? "").trim();
  const normalized = normalizePlayerIdentityName(name);
  const provider = String(input.provider ?? "").trim().toLowerCase();
  if (!name || !normalized || !provider) throw new Error("Player identity requires name and provider");
  // An unresolved abbreviated name must never become a canonical/provisional player:
  // a later full-name feed could otherwise create a second record for the same person.
  const hasInitialToken = normalized.split(" ").some((token) => token.length === 1);
  const allowProvisionalCreation = input.createIfMissing !== false && !hasInitialToken;
  // Serialize player lookup/create across all token rotations. This prevents
  // simultaneous feeds using "First Last" and "Last First" from inserting
  // separate canonical rows for the same person. Locks live until transaction end.
  for (const lockKey of rotations(normalized).sort()) {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
      ["canonical-player-resolution", lockKey],
    );
  }

  let playerId: string | null = null;
  let staleProviderPlayerId: string | null = null;
  if (input.providerPlayerId) {
    const linked = await client.query(
      "SELECT pi.player_id,p.normalized_name FROM tennis_player_provider_ids pi JOIN tennis_players p ON p.id=pi.player_id " +
      "WHERE pi.provider=$1 AND pi.provider_player_id=$2 " +
      "AND ($3::boolean OR COALESCE(p.metadata->>'provisional_identity','false') <> 'true')",
      [provider, String(input.providerPlayerId), allowProvisionalCreation],
    );
    if (linked.rowCount) {
      const linkedPlayerId = String(linked.rows[0].player_id);
      const linkedName = normalizePlayerIdentityName(linked.rows[0].normalized_name);
      const linkedIsAbbreviated = linkedName.split(" ").some((token) => token.length === 1);
      const compatible = !linkedIsAbbreviated && playerNameMatchScore(normalized, linkedName) === 1;
      if (compatible) playerId = linkedPlayerId;
      else staleProviderPlayerId = linkedPlayerId;
    }
  }

  let ambiguousCandidates: string[] = [];
  if (!playerId) {
    const exactProviderAliases = await candidateIds(
      client,
      "SELECT DISTINCT a.player_id,p.normalized_name FROM tennis_player_aliases a JOIN tennis_players p ON p.id=a.player_id " +
      "WHERE a.normalized_alias=$1 AND a.provider=$2 AND a.status='confirmed' " +
      "AND ($3::boolean OR COALESCE(p.metadata->>'provisional_identity','false') <> 'true')",
      [normalized, provider, allowProvisionalCreation],
      hasInitialToken,
    );
    if (exactProviderAliases.length === 1) playerId = exactProviderAliases[0];
    else if (exactProviderAliases.length > 1) ambiguousCandidates = exactProviderAliases;
  }

  if (!playerId && !ambiguousCandidates.length) {
    const exactAliases = await candidateIds(
      client,
      "SELECT DISTINCT a.player_id FROM tennis_player_aliases a JOIN tennis_players p ON p.id=a.player_id " +
      "WHERE a.normalized_alias=$1 AND a.status='confirmed' " +
      "AND ($2::boolean OR COALESCE(p.metadata->>'provisional_identity','false') <> 'true')",
      [normalized, allowProvisionalCreation],
      hasInitialToken,
    );
    if (exactAliases.length === 1) playerId = exactAliases[0];
    else if (exactAliases.length > 1) ambiguousCandidates = exactAliases;
  }

  if (!playerId && !ambiguousCandidates.length) {
    const exactPlayers = await candidateIds(
      client,
      "SELECT id,normalized_name FROM tennis_players WHERE normalized_name=$1 " +
      "AND ($2::boolean OR COALESCE(metadata->>'provisional_identity','false') <> 'true')",
      [normalized, allowProvisionalCreation],
      hasInitialToken,
    );
    if (exactPlayers.length === 1) playerId = exactPlayers[0];
    else if (exactPlayers.length > 1) ambiguousCandidates = exactPlayers;
  }

  if (!playerId && !ambiguousCandidates.length) {
    const aliases = await candidateIds(
      client,
      "SELECT DISTINCT a.player_id FROM tennis_player_aliases a JOIN tennis_players p ON p.id=a.player_id " +
      "WHERE a.normalized_alias = ANY($1::text[]) AND a.status='confirmed' " +
      "AND ($2::boolean OR COALESCE(p.metadata->>'provisional_identity','false') <> 'true')",
      [rotations(normalized), allowProvisionalCreation],
      hasInitialToken,
    );
    if (aliases.length === 1) playerId = aliases[0];
    else if (aliases.length > 1) ambiguousCandidates = aliases;
  }

  if (!playerId && !ambiguousCandidates.length) {
    const fullTokens = normalized.split(" ").filter((part) => part.length > 1);
    if (fullTokens.length) {
      const tokenCandidates = await client.query(
        `SELECT id,normalized_name FROM tennis_players
         WHERE regexp_split_to_array(normalized_name,' ') && $1::text[]
           AND ($2::boolean OR COALESCE(metadata->>'provisional_identity','false') <> 'true')
         LIMIT 100`,
        [fullTokens, allowProvisionalCreation],
      );
      const matched = tokenCandidates.rows
        .filter((row: Row) => (!hasInitialToken || !String(row.normalized_name).split(" ").some((token) => token.length === 1))
          && playerNameMatchScore(normalized, String(row.normalized_name)) === 1)
        .map((row: Row) => String(row.id));
      const unique = [...new Set(matched)];
      if (unique.length === 1) playerId = unique[0];
      else if (unique.length > 1) ambiguousCandidates = unique;
    }
  }

  if (!playerId && allowProvisionalCreation) {
    const provisional = await client.query(
      `SELECT id FROM tennis_players
       WHERE normalized_name=$1 AND metadata->>'source'=$2
         AND metadata->>'provisional_identity'='true'
       ORDER BY created_at LIMIT 1`,
      [normalized, provider],
    );
    if (provisional.rowCount) playerId = String(provisional.rows[0].id);
  }

  if (!playerId && !allowProvisionalCreation) {
    const reason = ambiguousCandidates.length
      ? "ambiguous canonical player match"
      : "no canonical player match";
    await client.query(
      `INSERT INTO tennis_player_identity_review
       (observed_name,normalized_name,provider,provider_player_id,candidate_player_ids,source_context)
       SELECT $1,$2,$3,$4,$5::jsonb,$6::jsonb
       WHERE NOT EXISTS (
         SELECT 1 FROM tennis_player_identity_review
         WHERE provider=$3 AND normalized_name=$2 AND status='pending'
       )`,
      [name, normalized, provider, input.providerPlayerId ?? null,
        JSON.stringify(ambiguousCandidates), JSON.stringify({ ...(input.sourceContext ?? {}), reason })],
    );
    throw new Error(`Refusing to create a provisional ${provider} player identity for "${name}": ${reason}`);
  }

  if (staleProviderPlayerId && playerId && staleProviderPlayerId !== playerId) {
    // Re-home aliases belonging to the stale provider identity before updating its provider ID.
    await client.query(
      `INSERT INTO tennis_player_aliases
       (player_id,alias,normalized_alias,provider,alias_type,confidence,status)
       SELECT $1,alias,normalized_alias,provider,alias_type,confidence,status
       FROM tennis_player_aliases WHERE player_id=$2 AND provider=$3
       ON CONFLICT(player_id,provider,normalized_alias,alias_type) DO NOTHING`,
      [playerId, staleProviderPlayerId, provider],
    );
    await client.query(
      "DELETE FROM tennis_player_aliases WHERE player_id=$1 AND provider=$2",
      [staleProviderPlayerId, provider],
    );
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
       ON CONFLICT(provider,provider_player_id) DO UPDATE SET
          player_id=CASE WHEN $7::boolean THEN EXCLUDED.player_id ELSE tennis_player_provider_ids.player_id END,
          last_seen_at=now(),
         provider_name=COALESCE(EXCLUDED.provider_name,tennis_player_provider_ids.provider_name),
         provider_slug=COALESCE(EXCLUDED.provider_slug,tennis_player_provider_ids.provider_slug),
         metadata=CASE WHEN EXCLUDED.metadata='{}'::jsonb THEN tennis_player_provider_ids.metadata ELSE EXCLUDED.metadata END
       RETURNING player_id`,
      [playerId, provider, String(input.providerPlayerId), input.providerName ?? name,
        input.providerSlug ?? null, JSON.stringify(input.sourceContext ?? {}),
         Boolean(staleProviderPlayerId && playerId && staleProviderPlayerId !== playerId)],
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


/**
 * Resolve an observed provider name without turning a reviewable identity miss
 * into a failed fixture. Only the resolver's explicit "no unique identity"
 * outcome becomes null; database and unexpected errors still propagate.
 */
export async function tryResolveCanonicalPlayer(
  client: Client,
  input: Parameters<typeof resolveCanonicalPlayer>[1],
): Promise<string | null> {
  try {
    return await resolveCanonicalPlayer(client, input);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.startsWith("Refusing to create a provisional ")) return null;
    throw error;
  }
}
