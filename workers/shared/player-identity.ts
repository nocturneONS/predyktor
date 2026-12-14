import type { Client } from "pg";
import { tournamentCompatible } from "./event-identity";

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

/**
 * Betfan appends country/year disambiguators to otherwise complete player
 * names (for example "Karan (IND) Singh" and "Kenta (2004) Miyoshi").
 * Remove only uppercase 2-3 letter tags and four-digit years, and only for
 * exact identity lookup. The original provider spelling is retained as alias.
 */
const NON_PLAYER_PLACEHOLDER_TOKENS = new Set([
  "typ", "type", "player", "zawodnik", "zawodniczka", "winner", "loser",
]);

export function isGenericPlayerPlaceholder(value: unknown): boolean {
  const tokens = normalizePlayerIdentityName(value).split(" ").filter(Boolean);
  return !tokens.some(token => token.length > 1 && !NON_PLAYER_PLACEHOLDER_TOKENS.has(token));
}

export function normalizeProviderPlayerIdentityName(value: unknown, provider: string): string {
  const source = String(value ?? "");
  const identitySource = provider.trim().toLowerCase() === "betfan"
    ? source.replace(/\s*\((?:[A-Z]{2,3}|\d{4})\)\s*/g, " ")
    : source;
  return normalizePlayerIdentityName(identitySource);
}

/** Complete, order-independent name identity. Repetitions are preserved; initials are rejected. */
export function fullNameTokenSignature(value: unknown): string | null {
  const tokens = normalizePlayerIdentityName(value).split(" ").filter(Boolean);
  if (tokens.length < 2 || tokens.some((token) => token.length < 2)) return null;
  return [...tokens].sort().join(" ");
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

/**
 * Context-only name score. Unlike the global matcher, this permits a shorter
 * provider spelling to match a longer canonical name, but only when a known
 * opponent, tournament and start-time window already constrain the candidate.
 */
export function contextualPlayerNameScore(observed: string, canonical: string): number {
  const source = normalizePlayerIdentityName(observed).split(" ").filter(Boolean);
  const target = normalizePlayerIdentityName(canonical).split(" ").filter(Boolean);
  if (source.length < 2 || target.length < 2) return 0;
  const used = new Set<number>();
  for (const token of source) {
    const exact = target.findIndex((candidate, index) => candidate === token && !used.has(index));
    if (exact >= 0) { used.add(exact); continue; }
    const initial = target.findIndex((candidate, index) =>
      !used.has(index) && (token.length === 1 ? candidate.startsWith(token) : candidate.length === 1 && token.startsWith(candidate)));
    if (initial < 0) return 0;
    used.add(initial);
  }
  return source.length / Math.max(source.length, target.length);
}

function sameTourFamily(a: string, b: string): boolean {
  const family = (value: string) => {
    const normalized = normalizePlayerIdentityName(value);
    if (normalized.includes("wta") && normalized.includes("125")) return "wta125";
    if (normalized.includes("wta")) return "wta";
    if (normalized.includes("challenger")) return "challenger";
    if (normalized.includes("itf")) return "itf";
    if (normalized.includes("atp")) return "atp";
    return null;
  };
  const left = family(a), right = family(b);
  return !left || !right || left === right;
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
    contextualOpponentId?: string | null;
    scheduledAt?: string | Date | null;
    tournamentName?: string | null;
    competitionLabel?: string | null;
    deferIdentityReview?: boolean;
  },
): Promise<string> {
  const name = String(input.name ?? "").trim();
  const provider = String(input.provider ?? "").trim().toLowerCase();
  const normalized = normalizeProviderPlayerIdentityName(name, provider);
  if (!name || !normalized || !provider) throw new Error("Player identity requires name and provider");
  if (isGenericPlayerPlaceholder(normalized)) {
    throw new Error("Player identity cannot be resolved from a generic bookmaker placeholder");
  }
  // An unresolved abbreviated name must never become a canonical/provisional player:
  // a later full-name feed could otherwise create a second record for the same person.
  const hasInitialToken = normalized.split(" ").some((token) => token.length === 1);
  const archiveProvider = provider === "predyktor_archive" || provider.startsWith("predyktor_archive:");
  const allowProvisionalCreation = archiveProvider && input.createIfMissing !== false && !hasInitialToken;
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
  let ambiguousCandidates: string[] = [];

  // STS sometimes supplies a complete name with middle initials (for example
  // "Dev S D Prajwal"). Allow an exact, order-independent token-set match to
  // one already provider-backed profile. This does not create or merge profiles.
  // Require two full-name tokens, a different provider's existing ID, and no
  // conflicting STS ID mapping; ambiguous matches remain in manual review.
  if (provider === "sts" && hasInitialToken && input.providerPlayerId &&
      normalized.split(" ").filter(token => token.length > 1).length >= 2) {
    const exactInitialMatch = await client.query(
      `/* exact_middle_initial_provider_match */
       SELECT p.id
         FROM tennis_players p
        WHERE to_jsonb(p)->>'merged_into_player_id' IS NULL
          AND COALESCE(p.metadata->>'provisional_identity','false') <> 'true'
          AND ARRAY(
            SELECT token FROM unnest(string_to_array(p.normalized_name,' ')) AS t(token)
            ORDER BY token
          ) = $1::text[]
          AND EXISTS (
            SELECT 1 FROM tennis_player_provider_ids other
             WHERE other.player_id=p.id AND other.provider<>$2
          )
          AND NOT EXISTS (
            SELECT 1 FROM tennis_player_provider_ids own
             WHERE own.provider=$2 AND own.provider_player_id=$3
               AND own.player_id<>p.id
          )
        ORDER BY p.created_at,p.id`,
      [[...normalized.split(" ")].sort(), provider, String(input.providerPlayerId)],
    );
    const exactInitialIds = [...new Set(exactInitialMatch.rows.map((row: Row) => String(row.id)))];
    if (exactInitialIds.length === 1) playerId = exactInitialIds[0];
    else if (exactInitialIds.length > 1) ambiguousCandidates = exactInitialIds;
  }

  // Permanent invariant: multiple active profiles with the same complete token
  // multiset are reconciled before any provider ID or alias can select one at random.
  // The database function performs the merge transactionally and blocks all
  // biographical/provider/FK/self-match conflicts. If the migration is absent,
  // keep prediction fail-closed and persist the candidates for review.
  const tokenSignature = fullNameTokenSignature(normalized);
  if (tokenSignature) {
    const exactTokenProfiles = await client.query(
      `SELECT p.id
         FROM tennis_players p
        WHERE to_jsonb(p)->>'merged_into_player_id' IS NULL
          AND COALESCE(p.metadata->>'provisional_identity','false') <> 'true'
          AND ARRAY(
            SELECT token
              FROM unnest(string_to_array(p.normalized_name, ' ')) AS t(token)
             ORDER BY token
          ) = $1::text[]
          AND ($2::boolean OR $3::boolean OR public.tennis_player_has_archive_identity(p.id))
        ORDER BY p.created_at, p.id`,
      [tokenSignature.split(" "), allowProvisionalCreation, provider === "sts"],
    );
    const exactTokenIds = [...new Set(exactTokenProfiles.rows.map((row: Row) => String(row.id)))];
    if (exactTokenIds.length > 1) {
      const mergeFunction = await client.query(
        "SELECT to_regprocedure('public.merge_exact_name_player_duplicates(uuid[])') IS NOT NULL AS available",
      );
      if (!mergeFunction.rows[0]?.available) {
        await client.query(
          `INSERT INTO tennis_player_identity_review
           (observed_name,normalized_name,provider,provider_player_id,candidate_player_ids,source_context)
           SELECT $1,$2,$3,$4,$5::jsonb,$6::jsonb
           WHERE NOT EXISTS (
             SELECT 1 FROM tennis_player_identity_review
              WHERE provider=$3 AND normalized_name=$2 AND status='pending'
           )`,
          [name, normalized, provider, input.providerPlayerId ?? null,
            JSON.stringify(exactTokenIds), JSON.stringify({
              ...(input.sourceContext ?? {}),
              reason: "exact_full_name_duplicates_waiting_for_merge_guard_migration",
              rule: "exact_full_name_token_set_v1",
            })],
        );
        throw new Error(
          `Refusing to create a provisional ${provider} player identity: exact full-name duplicate profiles require the merge-guard migration`,
        );
      }
      const merged = await client.query(
        "SELECT public.merge_exact_name_player_duplicates($1::uuid[]) AS player_id",
        [exactTokenIds],
      );
      if (!merged.rows[0]?.player_id) {
        await client.query(
          `INSERT INTO tennis_player_identity_review
           (observed_name,normalized_name,provider,provider_player_id,candidate_player_ids,source_context)
           SELECT $1,$2,$3,$4,$5::jsonb,$6::jsonb
           WHERE NOT EXISTS (
             SELECT 1 FROM tennis_player_identity_review
              WHERE provider=$3 AND normalized_name=$2 AND status='pending'
           )`,
          [name, normalized, provider, input.providerPlayerId ?? null,
            JSON.stringify(exactTokenIds), JSON.stringify({
              ...(input.sourceContext ?? {}),
              reason: "exact_full_name_merge_preflight_blocked",
              rule: "exact_full_name_token_set_v1",
            })],
        );
        throw new Error(
          `Refusing to create a provisional ${provider} player identity: exact full-name duplicate merge preflight was blocked`,
        );
      }
      playerId = String(merged.rows[0].player_id);
    }
  }
  if (input.providerPlayerId && (!hasInitialToken || playerId)) {
    const linked = await client.query(
      "SELECT pi.player_id,p.normalized_name FROM tennis_player_provider_ids pi JOIN tennis_players p ON p.id=pi.player_id " +
      "WHERE pi.provider=$1 AND pi.provider_player_id=$2 " +
      "AND ($3::boolean OR COALESCE(p.metadata->>'provisional_identity','false') <> 'true') " +
      "AND ($3::boolean OR $4::boolean OR public.tennis_player_has_archive_identity(p.id))",
      [provider, String(input.providerPlayerId), allowProvisionalCreation, provider === "sts"],
    );
    if (linked.rowCount) {
      const linkedPlayerId = String(linked.rows[0].player_id);
      const linkedName = normalizePlayerIdentityName(linked.rows[0].normalized_name);
      const linkedIsAbbreviated = linkedName.split(" ").some((token) => token.length === 1);
      const exactMiddleInitialSet = provider === "sts" && hasInitialToken &&
        [...normalized.split(" ")].sort().join(" ") === [...linkedName.split(" ")].sort().join(" ") &&
        normalized.split(" ").filter((token) => token.length > 1).length >= 2;
      const compatible = (!linkedIsAbbreviated && playerNameMatchScore(normalized, linkedName) === 1)
        || exactMiddleInitialSet;
      if (compatible) playerId = linkedPlayerId;
      else if (provider === "sts" && hasInitialToken && playerId && playerId !== linkedPlayerId) {
        ambiguousCandidates = [...new Set([playerId, linkedPlayerId])];
        playerId = null;
      } else staleProviderPlayerId = linkedPlayerId;
    }
  }

  let contextualPlayerId: string | null = null;
  if (!playerId && !hasInitialToken) {
    const exactProviderAliases = await candidateIds(
      client,
      "SELECT DISTINCT a.player_id,p.normalized_name FROM tennis_player_aliases a JOIN tennis_players p ON p.id=a.player_id " +
      "WHERE a.normalized_alias=$1 AND a.provider=$2 AND a.status='confirmed' " +
      "AND to_jsonb(p)->>'merged_into_player_id' IS NULL " +
      "AND COALESCE(p.metadata->>'provisional_identity','false') <> 'true' " +
      "AND ($3::boolean OR $4::boolean OR public.tennis_player_has_archive_identity(p.id))",
      [normalized, provider, allowProvisionalCreation, provider === "sts"],
      hasInitialToken,
    );
    if (exactProviderAliases.length === 1) playerId = exactProviderAliases[0];
    else if (exactProviderAliases.length > 1) ambiguousCandidates = exactProviderAliases;
  }

  if (!playerId && !ambiguousCandidates.length && !hasInitialToken) {
    const exactAliases = await candidateIds(
      client,
      "SELECT DISTINCT a.player_id FROM tennis_player_aliases a JOIN tennis_players p ON p.id=a.player_id " +
      "WHERE a.normalized_alias=$1 AND a.status='confirmed' " +
      "AND ($2::boolean OR COALESCE(p.metadata->>'provisional_identity','false') <> 'true') " +
      "AND ($2::boolean OR $3::boolean OR public.tennis_player_has_archive_identity(p.id))",
      [normalized, allowProvisionalCreation, provider === "sts"],
      hasInitialToken,
    );
    if (exactAliases.length === 1) playerId = exactAliases[0];
    else if (exactAliases.length > 1) ambiguousCandidates = exactAliases;
  }

  if (!playerId && !ambiguousCandidates.length && !hasInitialToken) {
    const exactPlayers = await candidateIds(
      client,
      "SELECT id,normalized_name FROM tennis_players WHERE normalized_name=$1 " +
      "AND ($2::boolean OR COALESCE(metadata->>'provisional_identity','false') <> 'true') " +
      "AND ($2::boolean OR $3::boolean OR public.tennis_player_has_archive_identity(id))",
      [normalized, allowProvisionalCreation, provider === "sts"],
      hasInitialToken,
    );
    if (exactPlayers.length === 1) playerId = exactPlayers[0];
    else if (exactPlayers.length > 1) ambiguousCandidates = exactPlayers;
  }

  if (!playerId && !ambiguousCandidates.length && !hasInitialToken) {
    const aliases = await candidateIds(
      client,
      "SELECT DISTINCT a.player_id FROM tennis_player_aliases a JOIN tennis_players p ON p.id=a.player_id " +
      "WHERE a.normalized_alias = ANY($1::text[]) AND a.status='confirmed' " +
      "AND ($2::boolean OR COALESCE(p.metadata->>'provisional_identity','false') <> 'true') " +
      "AND ($2::boolean OR $3::boolean OR public.tennis_player_has_archive_identity(p.id))",
      [rotations(normalized), allowProvisionalCreation, provider === "sts"],
      hasInitialToken,
    );
    if (aliases.length === 1) playerId = aliases[0];
    else if (aliases.length > 1) ambiguousCandidates = aliases;
  }

  if (!playerId && !ambiguousCandidates.length && !hasInitialToken) {
    const fullTokens = normalized.split(" ").filter((part) => part.length > 1);
    if (fullTokens.length) {
      const tokenCandidates = await client.query(
        `SELECT id,normalized_name FROM tennis_players
         WHERE regexp_split_to_array(normalized_name,' ') && $1::text[]
           AND ($2::boolean OR COALESCE(metadata->>'provisional_identity','false') <> 'true')
           AND ($2::boolean OR $3::boolean OR public.tennis_player_has_archive_identity(id))
         LIMIT 100`,
        [fullTokens, allowProvisionalCreation, provider === "sts"],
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

  // If global identity matching is missing or ambiguous, use the known opponent
  // plus tournament and start-time context to constrain the candidate set. This
  // never creates or globally aliases a player based on partial-name similarity.
  if (!playerId && input.contextualOpponentId && input.scheduledAt && input.tournamentName) {
    const scheduledAt = input.scheduledAt instanceof Date ? input.scheduledAt : new Date(input.scheduledAt);
    if (Number.isFinite(scheduledAt.getTime())) {
      const contextualRows = await client.query(
        `SELECT DISTINCT candidate.id AS player_id,candidate.normalized_name,
                e.tournament_name,e.competition_label
         FROM tennis_events e
         JOIN tennis_players candidate ON candidate.id =
           CASE WHEN e.player_a_id=$1 THEN e.player_b_id ELSE e.player_a_id END
         WHERE (e.player_a_id=$1 OR e.player_b_id=$1)
           AND to_jsonb(candidate)->>'merged_into_player_id' IS NULL
           AND COALESCE(candidate.metadata->>'provisional_identity','false') <> 'true'
           AND e.scheduled_at BETWEEN $2::timestamptz-interval '35 minutes'
                                  AND $2::timestamptz+interval '35 minutes'`,
        [input.contextualOpponentId, scheduledAt],
      );
      const scores = new Map<string, { score: number; completeness: number }>();
      for (const row of contextualRows.rows as Row[]) {
        if (row.tournament_name && !tournamentCompatible(input.tournamentName, String(row.tournament_name))) continue;
        if (input.competitionLabel && row.competition_label && !sameTourFamily(input.competitionLabel, String(row.competition_label))) continue;
        const id = String(row.player_id);
        const candidateName = String(row.normalized_name ?? "");
        const score = contextualPlayerNameScore(normalized, candidateName);
        const tokens = candidateName.split(" ").filter(Boolean);
        const completeness = tokens.length ? tokens.filter((token) => token.length > 1).length / tokens.length : 0;
        const previous = scores.get(id);
        if (!previous || score > previous.score || (score === previous.score && completeness > previous.completeness)) {
          scores.set(id, { score, completeness });
        }
      }
      const ranked = [...scores.entries()]
        .filter(([, value]) => value.score >= 0.70)
        .sort((a, b) => b[1].score - a[1].score || b[1].completeness - a[1].completeness);
      const clearlyBest = ranked.length === 1
        || (ranked.length > 1 && ranked[0][1].score - ranked[1][1].score >= 0.15)
        || (ranked.length > 1 && Math.abs(ranked[0][1].score - ranked[1][1].score) < 0.01
          && ranked[0][1].completeness - ranked[1][1].completeness >= 0.25);
      if (ranked.length && clearlyBest) {
        playerId = ranked[0][0];
        contextualPlayerId = playerId;
        ambiguousCandidates = [];
      } else if (ranked.length) {
        ambiguousCandidates = ranked.filter(([, value]) =>
          ranked[0][1].score - value.score < 0.15
          && ranked[0][1].completeness - value.completeness < 0.25
        ).map(([id]) => id);
      }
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
    if (!input.deferIdentityReview) {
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
    }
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

  // A successful identity resolution supersedes any older pending review for
  // this exact provider ID. Keep the audit row and its decision history intact.
  if (input.providerPlayerId) {
    await client.query(
      `UPDATE tennis_player_identity_review
          SET status='resolved',updated_at=now()
        WHERE provider=$1 AND provider_player_id=$2 AND status='pending'`,
      [provider, String(input.providerPlayerId)],
    );
  }

  // Context-only matches must not become globally reusable aliases: the same
  // short spelling could refer to another player in a different fixture.
  if (!contextualPlayerId && !hasInitialToken) {
    await client.query(
      `INSERT INTO tennis_player_aliases
       (player_id,alias,normalized_alias,provider,alias_type,confidence,status)
       VALUES($1,$2,$3,$4,'display_name',0.95,'confirmed')
       ON CONFLICT(player_id,provider,normalized_alias,alias_type) DO NOTHING`,
      [playerId, name, normalized, provider],
    );
  }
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
