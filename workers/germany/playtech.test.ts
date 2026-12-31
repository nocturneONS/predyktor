import { describe, expect, it } from "vitest";
import { readFootballBook } from "./test-util";
import { unlzma } from "./lzma";
import { files, markets, matches, place, tables, type Found } from "./playtech";
const o = (name: string, odds: number, line = "") => ({ name, odds, line }), mk = (type: string, name: string, ...outcomes: ReturnType<typeof o>[]) => ({ type, name, open: true, outcomes });
const game: Found = { id: "1", path: ["Futebol", "Reino Unido", "Premier League"], start: 1798833600, home: "Leeds United", away: "Everton", open: true, markets: [
  mk("MRES", "Resultado Final (TR)", o("{1}||2|5|", 4.5), o("Empate||X|3|", 3.4), o("{0}||1|1|", 1.74)), mk("HCTG", "Total de golos", o("Mais de|+|O|0|", 1.9, "2.5"), o("Menos de|-|U|1|", 1.67, "2.5")), mk("HCTG", "Total de golos", o("Mais de|+|O|0|", 3.2, "3.5"), o("Menos de|-|U|1|", 1.22, "3.5")), mk("BTSC", "Ambas as equipas marcam", o("Não||N|2|", 1.73), o("Sim||Y|1|", 1.75))] };
describe("Placard i Solverde (31.12.2026)", () => {
  it("rozpakowanie LZMA", () => { const s = new TextDecoder().decode(unlzma(new Uint8Array(Buffer.from("XQAAgADOAwAAAAAAAAAmGWzIcxAQnoZZE8lQ8l3yVcNZn6mMvE9CecNoiC4QtHp8BU7Oz60Oh9q09aScJEo595/+kKgA", "base64")))); expect(s.length).toBe(974); expect(s.endsWith("1,74 3,40 4,50")).toBe(true); expect(() => unlzma(new Uint8Array(20).fill(255))).toThrow(); });
  it("spis plików", () => {
    const m = { repositoryId: 17, baseIndex: 1, fullIndex: 5, upd2fullIndex: 9, partialIndex: 9, fullPartitions: 2, updateToFullPartitions: 1 }; expect(files(m)).toEqual(["17_8_pt_1_0", "17_2_pt_5_0", "17_2_pt_5_1", "17_3_pt_9_0"].map((x) => "/v2/getslice/" + x + ".bin"));
    expect(files({ ...m, upd2fullIndex: 5 })).toHaveLength(3); expect(() => files({ ...m, repositoryId: "../x" as any })).toThrow(); expect(() => tables(new Uint8Array(30))).toThrow();
  });
  it("piłka: siedem kursów, zawieszony mecz bez kursów", () => {
    const [m] = matches([game], "football"); expect(m).toMatchObject({ country: "Anglia", tournament: "Premier League", home: "Leeds United", away: "Everton" });
    expect(readFootballBook(markets(game, "football"), m!)).toEqual({ home: 1.74, draw: 3.4, away: 4.5, over25: 1.9, under25: 1.67, btts_yes: 1.75, btts_no: 1.73 }); expect(matches([{ ...game, open: false }], "football")).toEqual([]);
  });
  it("ligi po dokładnej nazwie", () => {
    expect(place(["Futebol", "Reino Unido", "País de Gales - Premier League"])).toBeNull(); expect(place(["Futebol", "Alemanha", "Bundesliga 2"])).toBeNull(); expect(place(["eSports", "NBA2K", "Battle"])).toBeNull(); expect(place(["Ténis", "UTR Pro Tour", "Boca Raton"])).toBeNull();
    expect(place(["Futebol", "Europa", "Portugal - Primeira Liga"])).toMatchObject({ country: "Portugalia" }); expect(place(["Ténis", "United Cup", "Vencedor do Encontro"])).toBeNull(); expect(place(["Ténis", "United Cup", "Individual Feminino"])).toMatchObject({ kind: "tennis" });
  });
  it("Solverde: inne nazwy tych samych rynków i lig", () => {
    const g: Found = { ...game, home: "Dundee", away: "Dundee United", path: ["Futebol", "Reino Unido", "Escócia - Premiership"], markets: [mk("MRES", "Resultado final (tempo regular)", o("Dundee United||2|5|", 2.1), o("Empate||X|3|", 3.3), o("{0}||1|1|", 2.74)), mk("HCTG", "Total de golos - Mais/Menos", o("Mais|+|O|0|", 1.57, "2.5"), o("Menos|-|U|1|", 2.15, "2.5"))] };
    expect(readFootballBook(markets(g, "football"), matches([g], "football")[0]!)).toEqual({ home: 2.74, draw: 3.3, away: 2.1, over25: 1.57, under25: 2.15 });
    for (const [a, b, c] of [["França", "França - Ligue 1", "Francja"], ["Alemanha", "Alemanha - Bundesliga", "Niemcy"], ["Itália", "Itália - Serie A", "Włochy"], ["Espanha", "Espanha - La Liga", "Hiszpania"]]) expect(place(["Futebol", a!, b!])).toMatchObject({ country: c }); expect(place(["Futebol", "Espanha", "Espanha - La Liga 2"])).toBeNull();
  });
  it("hokej: suma po 60 minutach to inny rynek niż z dogrywką", () => expect(markets({ ...game, markets: [mk("HCTG", "Total de golos (60 min)", o("Mais de|+|O|1|", 2, "6.5"), o("Menos de|-|U|2|", 1.65, "6.5"))] }, "nhl")[0]!.name).toBe("Liczba goli w 60 minutach"));
});
