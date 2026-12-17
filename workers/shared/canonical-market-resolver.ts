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

/**
 * Resolves only explicitly approved, versioned provider aliases to an approved
 * canonical market. Exact provider identity + contract signature is required.
 * It never fuzzy-matches labels, chooses the first row, or auto-approves aliases.
 */
export async function resolveCanonicalMarketAlias(
  client: Pick<Client, "query">,
  input: CanonicalMarketAliasInput,
): Promise<CanonicalAliasResolution> {
  if (!input.provider?.trim() || !hasIdentity(input)) {
    return { status: "unmapped", reason: "missing_source_identity" };
  }

  const result = await client.query(
    `SELECT
       a.canonical_market_id,
       max(a.mapping_version)::int AS mapping_version
     FROM public.provider_market_aliases a
     JOIN public.canonical_markets cm
       ON cm.canonical_market_id = a.canonical_market_id
      AND cm.status = 'approved'
     WHERE a.provider = $1
       AND a.mapping_status = 'approved'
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
     GROUP BY a.canonical_market_id
     ORDER BY a.canonical_market_id
     LIMIT 2`,
    [
      input.provider,
      input.sourceMarketTypeId ?? null,
      input.sourceMarketCode ?? null,
      input.sourceMarketNameNormalized ?? null,
      input.sourceMarketKind ?? null,
      JSON.stringify(input.sourceSpecifierSignature ?? {}),
    ],
  );

  const rows = result.rows as Row[];
  if (rows.length === 0) return { status: "unmapped", reason: "no_approved_alias" };
  if (rows.length > 1) return { status: "ambiguous", reason: "multiple_approved_canonical_ids" };

  const canonicalId = rows[0].canonical_market_id;
  const mappingVersion = Number(rows[0].mapping_version);
  if (typeof canonicalId !== "string" || !canonicalId || !Number.isInteger(mappingVersion) || mappingVersion < 1) {
    return { status: "unmapped", reason: "no_approved_alias" };
  }
  return { status: "resolved", canonicalId, mappingVersion };
}

/**
 * Resolves a selection inside its source market context. Provider selection IDs
 * are preferred when present; exact normalized labels are fallback only.
 * Dynamic participant names and score values remain separate data dimensions.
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
    `SELECT
       a.canonical_selection_id,
       max(a.mapping_version)::int AS mapping_version
     FROM public.provider_selection_aliases a
     JOIN public.canonical_selections cs
       ON cs.canonical_selection_id = a.canonical_selection_id
      AND cs.status = 'approved'
     WHERE a.provider = $1
       AND a.source_market_type_id = $2
       AND a.mapping_status = 'approved'
       AND (
         ($3::text IS NOT NULL AND a.source_selection_id = $3)
         OR ($3::text IS NULL AND a.source_selection_name_normalized = $4)
       )
     GROUP BY a.canonical_selection_id
     ORDER BY a.canonical_selection_id
     LIMIT 2`,
    [
      input.provider,
      input.sourceMarketTypeId,
      input.sourceSelectionId ?? null,
      input.sourceSelectionNameNormalized ?? null,
    ],
  );

  const rows = result.rows as Row[];
  if (rows.length === 0) return { status: "unmapped", reason: "no_approved_alias" };
  if (rows.length > 1) return { status: "ambiguous", reason: "multiple_approved_canonical_ids" };

  const canonicalId = rows[0].canonical_selection_id;
  const mappingVersion = Number(rows[0].mapping_version);
  if (typeof canonicalId !== "string" || !canonicalId || !Number.isInteger(mappingVersion) || mappingVersion < 1) {
    return { status: "unmapped", reason: "no_approved_alias" };
  }
  return { status: "resolved", canonicalId, mappingVersion };
}
