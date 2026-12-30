import { describe, expect, it } from "vitest";
import { f1Kind, readF1 } from "../shared/f1";
import { betKey, goodPicks, modelProposal } from "../shared/model-rule";
import { playerLines } from "../shared/players";
import { comparePlayers, overAt, type PlayerPrediction } from "./player-models";
import type { Offer } from "./sport-tips";

const m = (name: string, line: unknown, ...o: Array<[string | string[], number | null]>) => ({ name, line, outcomes: o.map(([l, odds]) => ({ labels: ([] as unknown[]).concat(l), odds })) });
describe("linie zawodników NFL i NHL", () => {
  it("trzy firmy, trzy zapisy tej samej linii (30.12.2026, Bengals – Ravens)", () => {
    expect(playerLines([m("Zawodnik - liczba receiving yards (z dogrywką)", "Chase, Ja'Marr-85.5", [["Chase, Ja'Marr - poniżej 85.5", "Poniżej 85.5 receiving yards (z dogrywką)"], 1.88], [["Chase, Ja'Marr - powyżej 85.5", "Powyżej 85.5 receiving yards (z dogrywką)"], 1.9]),
      m("Zawodnik - liczba rushing attempts/carries (z dogrywką)", "x", [["Henry, Derrick - poniżej 17.5"], 1.85], [["Henry, Derrick - powyżej 17.5"], 1.95]), m("Zawodnik - liczba rushing + passing yards (z dogrywką)", "x", [["Burrow, Joe - poniżej 270.5"], 1.85], [["Burrow, Joe - powyżej 270.5"], 1.95])], "nfl"))
      .toEqual({ "chase ja marr|rec_yds": [85.5, 1.9, 1.88], "derrick henry|carries": [17.5, 1.95, 1.85] });
    expect(playerLines([m("Chase, Ja'Marr liczba receiving yards (razem z dogrywką)", null, ["Mniej niż 87.5", 1.82], ["Więcej niż 87.5", 1.82]), m("Burrow, Joe liczba passing touchdowns (razem z dogrywką)", null, ["Więcej niż 1.5", 1.6], ["Mniej niż 1.5", 2.2]), m("Burrow, Joe liczba passing yards (razem z dogrywką)", null, ["Więcej niż 262.5", 1.8], ["Mniej niż 262.5", 1.9])], "nfl"))
      .toEqual({ "chase ja marr|rec_yds": [87.5, 1.82, 1.82], "burrow joe|pass_td": [1.5, 1.6, 2.2], "burrow joe|pass_yds": [262.5, 1.8, 1.9] });
    expect(playerLines([m("(Baltimore Ravens) Mark Andrews Receiving Yards", 25.5, [["Powyżej (25.5)", "over 25.5"], 1.85], [["Poniżej (25.5)", "under 25.5"], 1.85]), m("(Cincinnati Bengals) Samaje Perine Rushing and Receiving Yards", 49.5, ["over 49.5", 1.85], ["under 49.5", 1.85])], "nfl")).toEqual({ "andrews mark|rec_yds": [25.5, 1.85, 1.85] });
  });
  it("drużyny, przedziały i progi „18+” odpadają", () => {
    const ou: Array<[string, number]> = [["Powyżej 5.5", 1.9], ["Poniżej 5.5", 1.8]];
    expect(playerLines([m("Cincinnati Bengals liczba receptions (z dogrywką)", null, ...ou), m("1.połowa - Zawodnik - receiving yards", null, ...ou), m("Zawodnik - rushing yards (z dogrywką)", null, ["Hill, Justice 49+", 2.05], ["Hill, Justice 59+", 2.5]), m("Chase, Ja'Marr - najdłuższe reception yards", null, ...ou)], "nfl")).toEqual({});
  });
  it("hokej: celne strzały, asysty, punkty", () => {
    const ou = (n: number): Array<[string, number]> => [["+" + n, 1.9], ["-" + n, 1.8]];
    expect(playerLines([m("Holmstrom, Simon - liczba celnych strzałów (z dogrywką)", null, ...ou(1.5)), m("Mathew Barzal - liczba asyst zawodnika (z dogrywką)", null, ...ou(0.5)), m("Mathew Barzal - liczba goli zawodnika (z dogrywką)", null, ["1+", 4])], "nhl")).toEqual({ "holmstrom simon|shots": [1.5, 1.9, 1.8], "barzal mathew|assists": [0.5, 1.9, 1.8] });
  });
  it("bilans goli na lodzie to nie gole zawodnika (Superbet, 30.12.2026)", () => {
    const pair: Array<[string, number]> = [["Larsson, Adam - poniżej 0.5", 1.48], ["Larsson, Adam - powyżej 0.5", 2.52]];
    expect(playerLines([m("Bilans goli (+/-) zawodnika na lodzie (z dogrywką)", null, ...pair), m("Zawodnik - liczba punktów w przewadze (z dogrywką)", null, ...pair)], "nhl")).toEqual({});
    expect(playerLines([m("Zawodnik - liczba punktów (z dogrywką)", null, ...pair)], "nhl")).toEqual({ "adam larsson|points": [0.5, 2.52, 1.48] });
  });
});
describe("propozycje na zawodników", () => {
  const pred: PlayerPrediction = { model: "nfl-players-v1", home: "CIN", away: "BAL", start_at: "2027-01-01T01:15:00Z", player: "chase ja marr", stat: "rec_yds", name: "Ja'Marr Chase", team: "CIN", mean: 101.2, x0: 80, step: 5, over_p: [0.7, 0.66, 0.62, 0.58] };
  const offer: Offer = { sport: "nfl", match_key: "CIN|BAL|2026-12-31", league: "NFL", home: "Cincinnati Bengals", away: "Baltimore Ravens", home_key: "CIN", away_key: "BAL", start_at: "2027-01-01T01:15:00.000Z", refs: [{ provider: "superbet", id: "1" }, { provider: "efortuna", id: "2" }, { provider: "lvbet", id: "3" }], markets: [] };
  const row = (provider: string, id: string, line: number, over: number, under: number) => ({ provider, id, open: { "chase ja marr|rec_yds": [line, over + 0.1, under] as [number, number, number] }, current: { "chase ja marr|rec_yds": [line, over, under] as [number, number, number] }, checked_at: "" });
  const rows = [row("superbet", "1", 85.5, 1.9, 1.88), row("efortuna", "2", 87.5, 1.82, 1.82), row("lvbet", "3", 85.5, 1.85, 1.85)];
  it("szansa na dowolnej linii, a poza siatką nic", () => { expect(overAt(pred, 85)).toBeCloseTo(0.66); expect(overAt(pred, 87.5)).toBeCloseTo(0.64); expect(overAt(pred, 95)).toBeCloseTo(0.58); expect(overAt(pred, 96)).toBeNull(); expect(overAt(pred, 70)).toBeNull(); });
  it("różne linie trzech firm, najlepszy zakład, klucz bez linii", () => {
    const all = comparePlayers(offer, rows, [pred]), [c, ...rest] = goodPicks(all); expect(rest).toHaveLength(0); expect(all).toHaveLength(2);
    expect(c).toMatchObject({ market_key: "NFL_PLAYER_REC_YDS", books: 3, selection: { selection_key: "chase ja marr|over", line: 85.5, label: "Ja'Marr Chase powyżej 85,5 jarda po przyjęciu", best: { provider: "superbet", odds: 1.9 } } });
    expect(c!.p_market).toBeGreaterThan(0.48); expect(c!.p_market).toBeLessThan(0.54); expect(betKey(c!)).toBe("nfl:CIN|BAL|2026-12-31:NFL_PLAYER_REC_YDS:chase ja marr|over:"); expect(modelProposal(c!).evidence[0]!.note).toContain("85,5–87,5");
    expect(comparePlayers(offer, rows.slice(0, 2), [pred])).toEqual([]);
  });
});
describe("Formuła 1: nietypowe linie", () => {
  it("top 1-3, top 1-5, pierwsza piątka", () => { expect(["Top 1-3", "Top 1-5", "Top 5", "Miejsce 1-4", "Ukończy wyścig w top 8", "W pierwszej piątce", "Top 7", "Zwycięzca", "Pierwsze okrążenie"].map((n) => f1Kind(n, "race", "driver"))).toEqual(["podium", "top5", "top5", "top4", "top8", "top5", null, "winner", null]); });
  it("pojedynek w kwalifikacjach osobno od wyścigu", () => { const d = (n: string) => readF1([m(n, null, ["Lando Norris", 1.7], ["Oscar Piastri", 2.05])], { kind: "race" }).prices.map((p) => p.market); expect([d("Kto będzie lepszy w kwalifikacjach"), d("Pojedynek kierowców"), d("Pojedynek - sprint")]).toEqual([["quali_duel", "quali_duel"], ["duel", "duel"], []]); });
});
