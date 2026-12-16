import type { Client } from "pg";

export type ProviderEventMappingInput = {
  eventId: string;
  providerEventId: string;
  playerIds: Array<string | null | undefined>;
  scheduledAt: Date | string;
  mappingMethod: string;
  confidence?: number;
  isVerified?: boolean;
  updateMappingMetadata?: boolean;
  providerCategoryId?: string | number | null;
  providerTournamentId?: string | number | null;
  providerSlug?: string | null;
  sourceUrl?: string | null;
  rawPayload?: Record<string, unknown> | null;
};

export async function upsertProviderEventMapping(
  client: Client,
  input: ProviderEventMappingInput,
): Promise<string> {
  const playerIds = [...new Set(input.playerIds.filter((value): value is string => Boolean(value)))];
  if (!input.eventId || !input.providerEventId || playerIds.length !== 2) {
    throw new Error("provider_mapping_requires_event_provider_id_and_two_distinct_canonical_player_ids");
  }

  const isRelinked = input.mappingMethod.endsWith("_relinked");
  const isExternalIdMatch = input.mappingMethod === "external_event_id";
  const updateMappingMetadata = input.updateMappingMetadata ?? (isRelinked || isExternalIdMatch || input.mappingMethod === "created");
  const mapping = {
    provider_category_id: input.providerCategoryId == null ? null : String(input.providerCategoryId),
    provider_tournament_id: input.providerTournamentId == null ? null : String(input.providerTournamentId),
    provider_slug: input.providerSlug ?? null,
    source_url: input.sourceUrl ?? null,
    mapping_method: input.mappingMethod,
    confidence: input.confidence ?? (isRelinked ? 0.9 : 1),
    is_verified: input.isVerified ?? isExternalIdMatch,
    update_mapping_metadata: updateMappingMetadata,
    update_is_verified: input.isVerified !== undefined || input.mappingMethod === "external_event_id" || input.mappingMethod === "created",
    raw_payload: input.rawPayload ?? {},
  };

  const result = await client.query(
    "SELECT public.upsert_provider_event_mapping($1::uuid,$2::text,$3::uuid[],$4::timestamptz,$5::jsonb) AS id",
    [input.eventId, input.providerEventId, playerIds, input.scheduledAt, JSON.stringify(mapping)],
  );
  if (!result.rows[0]?.id) throw new Error("provider_mapping_upsert_returned_no_id");
  return String(result.rows[0].id);
}
