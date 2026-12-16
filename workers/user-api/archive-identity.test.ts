import { describe, expect, it } from "vitest";
import { ARCHIVE_IDENTITY_PROVIDER_SCOPES } from "./archive-identity";

describe("archive identity provider scopes", () => {
  it("supports legacy, ATP-scoped, and WTA-scoped archive IDs", () => {
    expect(ARCHIVE_IDENTITY_PROVIDER_SCOPES).toEqual([
      "predyktor_archive",
      "predyktor_archive:atp",
      "predyktor_archive:wta",
    ]);
  });

  it("does not collapse ATP and WTA into a shared provider namespace", () => {
    expect(new Set(ARCHIVE_IDENTITY_PROVIDER_SCOPES).size).toBe(3);
  });
});
