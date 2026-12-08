import { describe, expect, it } from "vitest";
import { participantHasSharedNamePhrase, participantPairMatchesByNamePhrases } from "./name-phrase-match";

describe("strict date + two-player phrase identity evidence", () => {
  it("matches full words when the provider abbreviates given names", () => {
    expect(participantHasSharedNamePhrase("C. Alcaraz", "Carlos Alcaraz Garfia")).toBe(true);
    expect(participantHasSharedNamePhrase("H. Hurkacz", "Hubert Hurkacz")).toBe(true);
    expect(participantHasSharedNamePhrase("Alcaraz C.G.", "Carlos Alcaraz Garfia")).toBe(true);
  });

  it("does not treat initials as valid phrases", () => {
    expect(participantHasSharedNamePhrase("C.G.", "Carlos Garfia")).toBe(false);
    expect(participantHasSharedNamePhrase("H.", "Hubert Hurkacz")).toBe(false);
    expect(participantHasSharedNamePhrase("Alc.", "Alcaraz")).toBe(false);
    expect(participantHasSharedNamePhrase("S.Tsitsipas", "Stefanos Tsitsipas")).toBe(true);
    expect(participantHasSharedNamePhrase("Alc. C.G.", "Carlos Alcaraz Garfia")).toBe(false);
  });

  it("supports hyphenated compound surnames and spaced equivalents", () => {
    expect(participantHasSharedNamePhrase("Moutet-Carreno", "Corentin Moutet Carreno")).toBe(true);
    expect(participantHasSharedNamePhrase("Corentin Moutet Carreno", "Moutet-Carreno")).toBe(true);
  });

  it("matches German umlaut transliterations without broad fuzzy matching", () => {
    expect(participantHasSharedNamePhrase("Moeller", "Moller")).toBe(true);
    expect(participantHasSharedNamePhrase("Schwarzler", "Schwaerzler")).toBe(true);
    expect(participantHasSharedNamePhrase("Moeller Elmer", "Elmer Moller")).toBe(true);
    expect(participantHasSharedNamePhrase("Joel Josef Schwarzler", "Joel Schwaerzler")).toBe(true);
    expect(participantHasSharedNamePhrase("Muller", "Müller")).toBe(true);
    expect(participantHasSharedNamePhrase("Meyer", "Mayer")).toBe(false);
  });

  it("rejects one-token overlap between fully specified different players", () => {
    expect(participantHasSharedNamePhrase("Talajka Tomas", "Tomas Lanik")).toBe(false);
    expect(participantHasSharedNamePhrase("Joaquin Aguilar Cardozo", "Federico Aguilar Cardozo")).toBe(false);
  });

  it("matches the unordered pair only when both participants independently match", () => {
    expect(participantPairMatchesByNamePhrases(
      ["S. Tsitsipas", "K. Kozlow"],
      ["Stefanos Tsitsipas", "Kozlow K."],
    )).toBe(true);
    expect(participantPairMatchesByNamePhrases(
      ["P. Tsitsipas", "H. Hurkacz"],
      ["Stefanos Tsitsipas", "Kozlow K."],
    )).toBe(false);
    expect(participantPairMatchesByNamePhrases(
      ["H. Hurkacz", "C. Alcaraz"],
      ["Carlos Alcaraz Garfia", "Hubert Hurkacz"],
    )).toBe(true);
  });

  it("uses the opponent phrase to distinguish same-surname fixtures", () => {
    const incoming: readonly [unknown, unknown] = ["P. Tsitsipas", "H. Hurkacz"];
    const first = ["Stefanos Tsitsipas", "K. Kozlow"] as const;
    const second = ["Petros Tsitsipas", "Hubert Hurkacz"] as const;
    expect(participantPairMatchesByNamePhrases(incoming, first)).toBe(false);
    expect(participantPairMatchesByNamePhrases(incoming, second)).toBe(true);
  });

  it("rejects generic bookmaker placeholders such as Typ A and Player B", () => {
    expect(participantHasSharedNamePhrase("Typ A", "Typ Alpha")).toBe(false);
    expect(participantHasSharedNamePhrase("Player B", "Player Brown")).toBe(false);
    expect(participantPairMatchesByNamePhrases(
      ["Typ A", "Player B"],
      ["Typ Alpha", "Player Brown"],
    )).toBe(false);
  });
});
