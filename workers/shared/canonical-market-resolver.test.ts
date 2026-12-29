import { describe, expect, it, vi } from "vitest";
import type { Client } from "pg";
import {
  resolveCanonicalMarketAlias,
  resolveCanonicalSelectionAlias,
} from "./canonical-market-resolver";

function fakeClient(rows: Array<Record<string, unknown>>) {
  const query = vi.fn().mockResolvedValue({ rows });
  return { client: { query } as unknown as Pick<Client, "query">, query };
}

describe("canonical market alias resolver", () => {
  it("resolves only one approved canonical market and preserves mapping version", async () => {
    const { client, query } = fakeClient([
      { alias_count: 1, unresolved_count: 0, canonical_count: 1, canonical_id: "MATCH_TOTAL_GAMES", mapping_version: 3 },
    ]);
    const result = await resolveCanonicalMarketAlias(client, {
      provider: "betclic",
      sourceMarketTypeId: "total_games",
      sourceMarketKind: "total",
      sourceMarketNameNormalized: "laczna liczba gemow",
      sourceSpecifierSignature: {},
    });

    expect(result).toEqual({
      status: "resolved",
      canonicalId: "MATCH_TOTAL_GAMES",
      mappingVersion: 3,
    });
    expect(query).toHaveBeenCalledOnce();
    const [sql, params] = (query.mock.calls as unknown as Array<[string, unknown[]]>)[0];
    expect(sql).toContain("a.mapping_status = 'approved'");
    expect(sql).toContain("cm.status = 'approved'");
    expect(sql).toContain("a.source_market_type_id = $2");
    expect(sql).toContain("a.source_specifier_signature = $6::jsonb");
    expect(sql).toContain("row_number() OVER");
    expect(sql).toContain("ORDER BY a.mapping_version DESC");
    expect(sql).toContain("a.source_market_name_normalized = $4");
    expect(sql).not.toMatch(/ILIKE|similarity\s*\(/i);
    expect(params).toEqual(["betclic", "total_games", null, "laczna liczba gemow", "total", "{}"]);
  });

  it("does not resolve pending or absent aliases", async () => {
    const { client, query } = fakeClient([{ alias_count: 1, unresolved_count: 1, canonical_count: 0, canonical_id: null, mapping_version: null }]);
    await expect(resolveCanonicalMarketAlias(client, {
      provider: "betclic",
      sourceMarketTypeId: "total_games",
      sourceMarketKind: "total",
    })).resolves.toEqual({ status: "unmapped", reason: "no_approved_alias" });
    expect(query).toHaveBeenCalledOnce();
  });

  it("returns ambiguous instead of choosing one of multiple canonical markets", async () => {
    const { client } = fakeClient([
      { alias_count: 2, unresolved_count: 0, canonical_count: 2, canonical_id: null, mapping_version: null },
    ]);
    await expect(resolveCanonicalMarketAlias(client, {
      provider: "betclic",
      sourceMarketTypeId: "shared-source-type",
      sourceMarketKind: "total",
    })).resolves.toEqual({ status: "ambiguous", reason: "multiple_approved_canonical_ids" });
  });

  it("uses exact normalized name only when no provider type/code exists", async () => {
    const { client, query } = fakeClient([
      { alias_count: 1, unresolved_count: 0, canonical_count: 1, canonical_id: "MATCH_WINNER", mapping_version: 2 },
    ]);
    await resolveCanonicalMarketAlias(client, {
      provider: "sts",
      sourceMarketNameNormalized: "zwyciezca meczu",
      sourceMarketKind: null,
    });
    const [sql, params] = (query.mock.calls as unknown as Array<[string, unknown[]]>)[0];
    expect(sql).toContain("a.source_market_name_normalized = $4");
    expect(params).toEqual(["sts", null, null, "zwyciezca meczu", null, "{}"]);
  });

  it("fails closed when the provider identity is incomplete", async () => {
    const { client, query } = fakeClient([]);
    await expect(resolveCanonicalMarketAlias(client, {
      provider: " ",
      sourceMarketNameNormalized: "zwyciezca meczu",
    })).resolves.toEqual({ status: "unmapped", reason: "missing_source_identity" });
    expect(query).not.toHaveBeenCalled();
  });
});

describe("canonical selection alias resolver", () => {
  it("resolves selections within the exact provider market-type context", async () => {
    const { client, query } = fakeClient([
      { alias_count: 1, unresolved_count: 0, canonical_count: 1, canonical_id: "OVER", mapping_version: 4 },
    ]);
    await expect(resolveCanonicalSelectionAlias(client, {
      provider: "betfan",
      sourceMarketTypeId: "47",
      sourceSelectionId: "over",
      sourceSelectionNameNormalized: "powyzej",
    })).resolves.toEqual({ status: "resolved", canonicalId: "OVER", mappingVersion: 4 });

    const [sql, params] = (query.mock.calls as unknown as Array<[string, unknown[]]>)[0];
    expect(sql).toContain("a.source_market_type_id = $2");
    expect(sql).toContain("a.mapping_status = 'approved'");
    expect(sql).toContain("cs.status = 'approved'");
    expect(params).toEqual(["betfan", "47", "over", "powyzej"]);
  });

  it("uses exact normalized selection label only when source selection ID is absent", async () => {
    const { client, query } = fakeClient([
      { alias_count: 1, unresolved_count: 0, canonical_count: 1, canonical_id: "UNDER", mapping_version: 1 },
    ]);
    await resolveCanonicalSelectionAlias(client, {
      provider: "sts",
      sourceMarketTypeId: "268",
      sourceSelectionNameNormalized: "ponizej",
    });
    const [sql, params] = (query.mock.calls as unknown as Array<[string, unknown[]]>)[0];
    expect(sql).toContain("a.source_selection_name_normalized = $4");
    expect(params).toEqual(["sts", "268", null, "ponizej"]);
  });

  it("returns ambiguous when one source selection maps to multiple canonical selections", async () => {
    const { client } = fakeClient([
      { alias_count: 2, unresolved_count: 0, canonical_count: 2, canonical_id: null, mapping_version: null },
    ]);
    await expect(resolveCanonicalSelectionAlias(client, {
      provider: "betfan",
      sourceMarketTypeId: "47",
      sourceSelectionId: "same-source-id",
    })).resolves.toEqual({ status: "ambiguous", reason: "multiple_approved_canonical_ids" });
  });

  it("fails closed without a source market context", async () => {
    const { client, query } = fakeClient([]);
    await expect(resolveCanonicalSelectionAlias(client, {
      provider: "betfan",
      sourceSelectionId: "over",
    })).resolves.toEqual({ status: "unmapped", reason: "missing_source_identity" });
    expect(query).not.toHaveBeenCalled();
  });
});
