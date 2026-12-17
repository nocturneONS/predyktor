import type { Client } from "pg";

type Row = Record<string, unknown>;

export type CanonicalMarketAliasInput = {
  provider: string;
  sourceMarketTypeId?: string | null;
  sourceMarketCode?: string | null;
  sourceMarketNameNormalized?: string | null;
  sourceMarketKind?: string | null;
  /** Contract-defining attributes only. Exclude line and selection values. */
  sourceSpecifierSignature?: Record<string, unknown>;
};

export type CanonicalSelectionAliasInput = {
  provider: string;
  sourceMarketTypeId?: string | null;
  sourceSelectionId?: string | null;
  sourceSelectionNameNormalized?: string | null;
};

export type CanonicalAliasResolution =
  | { status: "resolved"; canonicalId: string; mappingVersion: number }
  | { status: "unmapped"; reason: "missing_source_identity" | "no_approved_alias" }
  | { status: "ambiguous"; reason: "multiple_approved_canonical_ids" };

function hasIdentity(input: CanonicalMarketAliasInput): boolean {
  return Boolean(
    input.sourceMarketTypeId?.trim()
    || input.sourceMarketCode?.trim()
    || input.sourceMarketNameNormalized?.trim(),
  );
}

function resolutionFromAggregate(row: Row | undefined): CanonicalAliasResolution {
  if (!row || Number(row.alias_count) < 1 || Number(row.unresolved_count) > 0) {
    return { status: "unmapped", reason: "no_approved_alias" };
  }
  if (Number(row.canonical_count) > 1) {
    return { status: "ambiguous", reason: "multiple_approved_canonical_ids" };
  }
  const canonicalId = row.canonical_id;
  const mappingVersion = Number(row.mapping_version);
  if (Number(row.canonical_count) !== 1
    || typeof canonicalId !== "string"
    || !canonicalId
    || !Number.isInteger(mappingVersion)
    || mappingVersion < 1) {
    return { status: "unmapped", reason: "no_approved_alias" };
  }
  return { status: "resolved", canonicalId, mappingVersion };
}

/**
 * Resolves only explicitly approved, current provider aliases to an approved
 * canonical market. Exact provider identity + contract signature is required.
 * It never fuzzy-matches labels, chooses the first row, or auto-approves aliases.
 *
 * When a normalized source name is supplied it is an additional exact guard.
 * When it is omitted, every latest alias row for the provider type/code group
 * must be approved and agree on one canonical ID.
 */
export async function resolveCanonicalMarketAlias(
  client: Pick<Client, "query">,
  input: CanonicalMarketAliasInput,
): Promise<CanonicalAliasResolution> {
  if (!input.provider?.trim() || !hasIdentity(input)) {
    return { status: "unmapped", reason: "missing_source_identity" };
  }

  const result = await client.query(
    `WITH ranked_aliases AS (
       SELECT
         a.*,
         row_number() OVER (
           PARTITION BY a.provider,
             COALESCE(a.source_market_type_id, ''),
             COALESCE(a.source_market_code, ''),
             a.source_market_name_normalized,
             COALESCE(a.source_market_kind, ''),
             a.source_specifier_signature
           ORDER BY a.mapping_version DESC, a.updated_at DESC, a.id DESC
         ) AS version_rank
       FROM public.provider_market_aliases a
       WHERE a.provider = $1
         AND a.source_market_kind IS NOT DISTINCT FROM $5
         AND a.source_specifier_signature = $6::jsonb
         AND (
           ($2::text IS NOT NULL AND a.source_market_type_id = $2)
           OR ($2::text IS NULL AND $3::text IS NOT NULL AND a.source_market_code = $3)
           OR ($2::text IS NULL AND $3::text IS NULL
               AND $4::text IS NOT NULL
               AND a.source_market_name_normalized = $4)
         )
         AND ($3::text IS NULL OR a.source_market_code = $3)
         AND ($4::text IS NULL OR a.source_market_name_normalized = $4)
     ),
     current_aliases AS (
       SELECT * FROM ranked_aliases WHERE version_rank = 1
     )
     SELECT
       count(*)::int AS alias_count,
       count(*) FILTER (
         WHERE a.mapping_status <> 'approved' OR cm.status IS DISTINCT FROM 'approved'
       )::int AS unresolved_count,
       count(DISTINCT a.canonical_market_id) FILTER (
         WHERE a.mapping_status = 'approved' AND cm.status = 'approved'
       )::int AS canonical_count,
       min(a.canonical_market_id) FILTER (
         WHERE a.mapping_status = 'approved' AND cm.status = 'approved'
       ) AS canonical_id,
       max(a.mapping_version) FILTER (
         WHERE a.mapping_status = 'approved' AND cm.status = 'approved'
       )::int AS mapping_version
     FROM current_aliases a
     LEFT JOIN public.canonical_markets cm
       ON cm.canonical_market_id = a.canonical_market_id`,
    [
      input.provider,
      input.sourceMarketTypeId ?? null,
      input.sourceMarketCode ?? null,
      input.sourceMarketNameNormalized ?? null,
      input.sourceMarketKind ?? null,
      JSON.stringify(input.sourceSpecifierSignature ?? {}),
    ],
  );

  return resolutionFromAggregate((result.rows as Row[])[0]);
}

/**
 * Resolves a selection inside its source market-type context. Provider selection
 * IDs are preferred; exact normalized labels are fallback only. Latest mapping
 * versions take precedence, so an older approved mapping cannot override a
 * newer pending/rejected/deprecated review.
 */
export async function resolveCanonicalSelectionAlias(
  client: Pick<Client, "query">,
  input: CanonicalSelectionAliasInput,
): Promise<CanonicalAliasResolution> {
  if (!input.provider?.trim()
    || !input.sourceMarketTypeId?.trim()
    || !(input.sourceSelectionId?.trim() || input.sourceSelectionNameNormalized?.trim())) {
    return { status: "unmapped", reason: "missing_source_identity" };
  }

  const result = await client.query(
    `WITH ranked_aliases AS (
       SELECT
         a.*,
         row_number() OVER (
           PARTITION BY a.provider,
             COALESCE(a.source_market_type_id, ''),
             COALESCE(a.source_selection_id, ''),
             a.source_selection_name_normalized
           ORDER BY a.mapping_version DESC, a.updated_at DESC, a.id DESC
         ) AS version_rank
       FROM public.provider_selection_aliases a
       WHERE a.provider = $1
         AND a.source_market_type_id = $2
         AND (
           ($3::text IS NOT NULL AND a.source_selection_id = $3)
           OR ($3::text IS NULL AND a.source_selection_name_normalized = $4)
         )
         AND ($4::text IS NULL OR a.source_selection_name_normalized = $4)
     ),
     current_aliases AS (
       SELECT * FROM ranked_aliases WHERE version_rank = 1
     )
     SELECT
       count(*)::int AS alias_count,
       count(*) FILTER (
         WHERE a.mapping_status <> 'approved' OR cs.status IS DISTINCT FROM 'approved'
       )::int AS unresolved_count,
       count(DISTINCT a.canonical_selection_id) FILTER (
         WHERE a.mapping_status = 'approved' AND cs.status = 'approved'
       )::int AS canonical_count,
       min(a.canonical_selection_id) FILTER (
         WHERE a.mapping_status = 'approved' AND cs.status = 'approved'
       ) AS canonical_id,
       max(a.mapping_version) FILTER (
         WHERE a.mapping_status = 'approved' AND cs.status = 'approved'
       )::int AS mapping_version
     FROM current_aliases a
     LEFT JOIN public.canonical_selections cs
       ON cs.canonical_selection_id = a.canonical_selection_id`,
    [
      input.provider,
      input.sourceMarketTypeId,
      input.sourceSelectionId ?? null,
      input.sourceSelectionNameNormalized ?? null,
    ],
  );

  return resolutionFromAggregate((result.rows as Row[])[0]);
}
