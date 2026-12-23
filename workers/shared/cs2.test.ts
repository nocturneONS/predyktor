import { describe, expect, it } from "vitest";
import { csNodes } from "../betfan/cs2";
import { csGroups } from "../lvbet/cs2";
import { cs2Kind, cs2Match, isCs2, readCs2, sameMatch, teamKey, validCs2Refs } from "./cs2";

const m = { home: "Vitality", away: "Team Spirit" };
const o = (label: string, odds: number) => ({ labels: [label], odds });
describe("CS2: rozpoznanie", () => {
  it("zna różne nazwy gry, ale nie inne gry", () => {
    for (const n of ["CS2", "CS 2", "Counter-Strike", "Counter Strike 2", "CS:GO: BLAST", "E-sport / Counter-Strike 2 / PGL"]) expect(isCs2(n), n).toBe(true);
    for (const n of ["Valorant", "Dota 2", "League of Legends", "ACS 2 liga"]) expect(isCs2(n), n).toBe(false);
  });
  it("odróżnia rynki meczu od rynków mapy", () => {
    expect(["Zwycięzca meczu", "Mecz", "Handicap (mapy)", "Handicap map -1.5", "Liczba map", "Suma map 2.5"].map(cs2Kind)).toEqual(["winner", "winner", "handicap", "handicap", "total", "total"]);
    for (const n of ["Mapa 1 - zwycięzca", "Zwycięzca mapy 1", "Handicap rund mapa 1", "Liczba rund", "Dokładny wynik", "Liczba map wygranych przez graczy"]) expect(cs2Kind(n), n).toBeNull();
  });
  it("mecz musi mieć grę w ścieżce, przyszły start i dwie drużyny", () => {
    const now = Date.now(), raw = { id: "7", country: "E-sport", tournament: "Counter-Strike: BLAST", start: new Date(now + 3600e3).toISOString(), home: "Vitality (CS2)", away: "Spirit" };
    expect(cs2Match(raw, now)).toMatchObject({ home: "Vitality", away: "Spirit" });
    expect(cs2Match({ ...raw, tournament: "Dota 2: BLAST" }, now)).toBeNull();
    expect(cs2Match({ ...raw, tournament: "Counter-Strike / Winners series 1x1" }, now)).toBeNull();
    expect(cs2Match({ ...raw, start: new Date(now - 1).toISOString() }, now)).toBeNull();
    expect(() => validCs2Refs([{ id: "a b", home: "x", away: "y", tournament: "t", start: raw.start }])).toThrow();
  });
});
describe("CS2: kursy", () => {
  it("czyta zwycięzcę, handicap map i liczbę map", () => {
    const r = readCs2([{ name: "Zwycięzca meczu", outcomes: [o("Vitality", 1.6), o("Team Spirit", 2.3)] }, { name: "Handicap map", outcomes: [o("Vitality (-1.5)", 2.6), o("Team Spirit (+1.5)", 1.45)] },
      { name: "Liczba map", outcomes: [o("Powyżej 2.5", 2), o("Poniżej 2.5", 1.75)] }, { name: "Mapa 1 - zwycięzca", outcomes: [o("Vitality", 1.7), o("Team Spirit", 2.1)] }], m);
    expect(r.prices).toEqual([{ pick: "home", line: null, price: 1.6 }, { pick: "away", line: null, price: 2.3 }, { pick: "hcp_home", line: -1.5, price: 2.6 }, { pick: "hcp_away", line: 1.5, price: 1.45 }, { pick: "over", line: 2.5, price: 2 }, { pick: "under", line: 2.5, price: 1.75 }]);
    expect(r.hints).toEqual([]);
  });
  it("odrzuca pomylone strony, dwie ceny i mecz z remisem", () => {
    expect(readCs2([{ name: "Mecz", outcomes: [o("1", 1.6), o("2", 2.3)] }, { name: "Handicap map", outcomes: [o("1 (-1.5)", 1.45), o("2 (+1.5)", 2.6)] }], m).prices).toHaveLength(2);
    expect(readCs2([{ name: "Mecz", outcomes: [o("1", 2.5), o("X", 3), o("2", 2.6)] }], m).prices).toEqual([]);
    expect(readCs2([{ name: "Mecz", outcomes: [o("1", 1.6), o("2", 2.3)] }, { name: "Zwycięzca meczu", outcomes: [o("1", 1.9), o("2", 2.3)] }], m).prices).toEqual([]);
  });
});
describe("CS2: ten sam mecz u bukmachera i w PandaScore", () => {
  const at = (min: number) => new Date(Date.UTC(2026, 11, 24, 12, min)).toISOString();
  it("nazwy z dopiskami i skrótami", () => { expect(teamKey("Team Vitality")).toBe(teamKey("Vitality")); expect(teamKey("NAVI")).toBe(teamKey("Natus Vincere")); expect(teamKey("Team")).toBe("team"); expect(teamKey("Falcons Esports")).toBe("falcons"); });
  it("łączy, także przy zamienionych stronach i jednej nieznanej nazwie", () => {
    const p = { home: "Vitality", away: "Spirit", start: at(0) };
    expect(sameMatch(p, { home: "Team Vitality", away: "Team Spirit", start: at(50) })).toEqual({ swap: false });
    expect(sameMatch(p, { home: "Spirit", away: "Vitality", start: at(0) })).toEqual({ swap: true });
    expect(sameMatch(p, { home: "Vitality", away: "Spirit Acad.", start: at(10) })).toEqual({ swap: false });
    expect(sameMatch(p, { home: "Vitality", away: "Falcons", start: at(45) })).toBeNull();
    expect(sameMatch(p, { home: "FaZe", away: "MOUZ", start: at(0) })).toBeNull();
  });
});
it("BETFAN i LVBet: najwyższa gałąź z nazwą gry", () => {
  expect(csNodes({ data: { categories: [{ categoryName: "E-sport", categoryId: 1, children: [{ categoryName: "Counter-Strike 2", categoryId: 2, children: [{ categoryName: "CS2 BLAST", categoryId: 3 }] }, { categoryName: "Dota 2", categoryId: 4 }] }] } })).toEqual([{ id: 2, name: "Counter-Strike 2" }]);
  expect(csNodes({ data: { categories: [{ categoryName: "Counter-Strike", categoryId: 70, level: 1, children: [{ categoryName: "BLAST", categoryId: 71, level: 2 }, { categoryName: "PGL", categoryId: 72, level: 2 }] }] } }).map((n) => n.id)).toEqual([71, 72]);
  expect(csGroups([{ sports_group_id: 1, name: "E-sport" }, { sports_group_id: 2, parent_id: 1, name: "CS2" }, { sports_group_id: 3, parent_id: 2, name: "CS2 PGL" }]).ids).toEqual(["2"]);
});
