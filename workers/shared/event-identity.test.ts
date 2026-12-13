import { describe, expect, it } from "vitest";
import { identityTokenCompatible, normalizeIdentityText, playerNameCompatible, resolveFixtureAgainstEvents, splitPlayerName, tournamentCompatible, type CanonicalFixture, type ProviderFixture } from "./event-identity";

const event: CanonicalFixture = {
  eventId: "event-1",
  scheduledAt: "2026-12-06T10:00:00.000Z",
  tournament: "ATP Challenger Soma Bay",
  category: "ATP Challenger",
  playerIds: ["player-a", "player-b"],
};
const fixture = (overrides: Partial<ProviderFixture> = {}): ProviderFixture => ({
  provider: "betclic",
  providerEventId: "bc-1",
  scheduledAt: "2026-12-06T10:02:00.000Z",
  tournament: "Soma Bay Challenger",
  category: "ATP Challenger",
  participants: [{ name: "McHugh A.", playerId: "player-a" }, { name: "Filip Moroni" }],
  ...overrides,
});

describe("cross-bookmaker event identity", () => {
  it("normalizes diacritics and punctuation", () => {
    expect(normalizeIdentityText("Jiří Lehečka")).toBe("jiri lehecka");
  });
  it("supports German umlaut transliterations conservatively", () => {
    expect(normalizeIdentityText("Möller")).toBe("moeller");
    expect(normalizeIdentityText("Schäfer")).toBe("schaefer");
    expect(normalizeIdentityText("Müller")).toBe("mueller");
    expect(identityTokenCompatible("moeller", "moller")).toBe(true);
    expect(identityTokenCompatible("schwarzler", "schwaerzler")).toBe(true);
    expect(identityTokenCompatible("mueller", "muller")).toBe(true);
    expect(playerNameCompatible("Max Moeller", "Max Moller")).toBe(true);
    expect(playerNameCompatible("Max Möller", "Max Moller")).toBe(true);
    expect(playerNameCompatible("Joel Josef Schwarzler", "Joel Schwaerzler")).toBe(true);
    expect(playerNameCompatible("Talajka Tomas", "Tomas Lanik")).toBe(false);
    expect(playerNameCompatible("Joaquin Aguilar Cardozo", "Federico Aguilar Cardozo")).toBe(false);
    expect(identityTokenCompatible("bo", "b")).toBe(false);
    expect(identityTokenCompatible("moeller", "miller")).toBe(false);
    expect(identityTokenCompatible("meyer", "mayer")).toBe(false);
  });
  it("handles given-name-first, surname-first and initials in either direction", () => {
    for (const [a, b] of [
      ["Aidan McHugh", "McHugh A."],
      ["McHugh A.", "Aidan McHugh"],
      ["A. McHugh", "Aidan McHugh"],
      ["McHugh, Aidan", "Aidan McHugh"],
      ["Aidan de Minaur", "de Minaur A."],
    ]) expect(playerNameCompatible(a, b), `${a} vs ${b}`).toBe(true);
    expect(playerNameCompatible("Aidan McHugh", "Andrew McHugh")).toBe(false);
    expect(splitPlayerName("de Minaur A.").fullTokens).toEqual(["de", "minaur"]);
  });
  it("tolerates provider tournament naming differences", () => {
    expect(tournamentCompatible("ATP Challenger Soma Bay", "Soma Bay Challenger")).toBe(true);
    expect(tournamentCompatible("ATP Challenger Soma Bay - korty twarde (Oglądaj na żywo!)", "m-atp-chall-soma-bay-singiel")).toBe(true);
    expect(tournamentCompatible("m-atp-chall-trnava-singiel", "ATP Challenger Trnava - korty twarde")).toBe(true);
    expect(tournamentCompatible("m-atp-chall-monastir-singiel", "Monastir 3 Challenger Kwalifikacje")).toBe(true);
    expect(tournamentCompatible("k-wta-angers-singiel", "WTA Angers - korty twarde")).toBe(true);
    expect(tournamentCompatible("m-atp-chall-hersonissos-5-singiel", "ATP Challenger Hersonissos - korty twarde (Oglądaj na żywo!)")).toBe(true);
  });
  it("treats French Open and Roland Garros as the same tournament", () => {
    expect(tournamentCompatible("French Open", "Roland Garros")).toBe(true);
    expect(tournamentCompatible("WTA French Open", "Roland-Garros")).toBe(true);
  });
  it("matches major-event names with tour labels and sponsor/location suffixes", () => {
    expect(tournamentCompatible("Australian Open", "ATP Australian Open Melbourne")).toBe(true);
    expect(tournamentCompatible("Nitto ATP Finals", "ATP Finals")).toBe(true);
    expect(tournamentCompatible("WTA Finals Riyadh", "WTA Finals")).toBe(true);
  });
  it("infers the second participant only from one unique event with a known opponent", () => {
    expect(resolveFixtureAgainstEvents(fixture(), [event])).toMatchObject({
      status: "matched", eventId: "event-1", method: "one_player_context", inferredPlayerId: "player-b",
    });
  });
  it("matches a complete pair independent of provider participant order", () => {
    expect(resolveFixtureAgainstEvents(fixture({
      participants: [{ name: "Filip Moroni", playerId: "player-b" }, { name: "Aidan McHugh", playerId: "player-a" }],
    }), [event])).toMatchObject({ status: "matched", method: "two_player_ids" });
  });
  it("does not infer when more than one event shares the evidence", () => {
    const second = { ...event, eventId: "event-2" };
    expect(resolveFixtureAgainstEvents(fixture(), [event, second])).toMatchObject({ status: "ambiguous" });
  });
  it("ignores tournament/category labels and uses the Warsaw calendar date for fallback", () => {
    expect(resolveFixtureAgainstEvents(fixture({
      scheduledAt: "2026-12-06T14:00:00Z",
      tournament: "WTA Auckland",
      category: "WTA",
    }), [event])).toMatchObject({ status: "matched", eventId: "event-1", method: "one_player_context" });
    // These timestamps are on different UTC dates but the same Warsaw date.
    expect(resolveFixtureAgainstEvents(fixture({ scheduledAt: "2026-12-05T23:30:00Z" }), [
      { ...event, scheduledAt: "2026-12-06T00:30:00Z" },
    ]).status).toBe("matched");
    // A different Warsaw date must remain unmatched.
    expect(resolveFixtureAgainstEvents(fixture({ scheduledAt: "2026-12-07T23:30:00Z" }), [event]).status).toBe("unmatched");
  });
  it("does not accept duplicate player IDs", () => {
    expect(resolveFixtureAgainstEvents(fixture({
      participants: [{ name: "Aidan McHugh", playerId: "player-a" }, { name: "Other", playerId: "player-a" }],
    }), [event])).toMatchObject({ status: "unmatched", reason: "duplicate_participant_identity" });
  });
  it("requires at least one resolved player identity", () => {
    expect(resolveFixtureAgainstEvents(fixture({
      participants: [{ name: "Aidan McHugh" }, { name: "Filip Moroni" }],
    }), [event])).toMatchObject({ status: "unmatched", reason: "no_confirmed_player_identity" });
  });
});
