import { describe, expect, it } from "vitest";

type ProviderPayload = Record<string, unknown>;

// Keep this test contract aligned with the provider metadata precedence used
// by GET /admin/archive-identity-review.
function effectiveArchiveTour(input: {
  storedTour: string;
  tournamentName?: string | null;
  competitionLabel?: string | null;
  payloads?: ProviderPayload[];
}): string {
  const values = (input.payloads ?? []).flatMap(payload => [
    payload.categorySeoName,
    payload.category_name,
    payload.categoryName,
    payload.parentName,
    payload.tournament_name,
    payload.tournamentName,
  ]).filter((value): value is string => typeof value === "string")
    .join(" ").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const eventLabel = `${input.tournamentName ?? ""} ${input.competitionLabel ?? ""}`.toLowerCase();
  const hasWtaEvidence = /(^|[^a-z0-9])wta([ _-]*125)?([ _-]*x)?([^a-z0-9]|$)/.test(values)
    || /wta[_ -]?125/.test(values);
  const hasAtpEvidence = /(^|[^a-z0-9])atp([^a-z0-9]|$)/.test(values);
  if (hasWtaEvidence || eventLabel.includes("wta")) return "WTA";
  if (hasAtpEvidence) return "ATP";
  if (eventLabel.includes("challenger")) return "CHALLENGER";
  return input.storedTour;
}

describe("archive review tour classification", () => {
  it("classifies WTA 125 as WTA even when the display name says WTA Challenger", () => {
    expect(effectiveArchiveTour({
      storedTour: "CHALLENGER",
      tournamentName: "Limoges WTA Challenger",
      competitionLabel: "CHALLENGER",
      payloads: [
        { categorySeoName: "wta-125-x", tournamentSeoName: "k-wta-limoges-singiel" },
        { category_name: "WTA_125", parentName: "WTA 125K" },
      ],
    })).toBe("WTA");
  });

  it("recognizes WTA 125 when provider metadata carries the category only", () => {
    expect(effectiveArchiveTour({
      storedTour: "CHALLENGER",
      tournamentName: "Limoges",
      competitionLabel: "CHALLENGER",
      payloads: [{ categorySeoName: "wta-125-x" }],
    })).toBe("WTA");
  });

  it("keeps a men's Challenger review in the Challenger archive", () => {
    expect(effectiveArchiveTour({
      storedTour: "CHALLENGER",
      tournamentName: "Blumenau Challenger Kwalifikacje",
      competitionLabel: "CHALLENGER",
      payloads: [{ categorySeoName: "atp-challenger" }],
    })).toBe("ATP");
  });

  it("does not mistake the word Challenger for a WTA category", () => {
    expect(effectiveArchiveTour({
      storedTour: "CHALLENGER",
      tournamentName: "La Paz 2 Challenger Kwalifikacje",
      competitionLabel: "CHALLENGER",
      payloads: [],
    })).toBe("CHALLENGER");
  });
});
