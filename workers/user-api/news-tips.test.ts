import { describe, expect, it } from "vitest";
import { matchTips, mentionsPerson, mentionsTeam, type PostText, type TipRow } from "./news-tips";

const tip = (id: string, sport: string, home: string, away: string, x: Partial<TipRow> = {}): TipRow => ({ id, event_id: null, sport, home, away, market_key: "WINNER", selection_key: "home", label: null, ...x });
const post = (title: string, category: string, x: Partial<PostText> = {}): PostText => ({ title, lead: "", body: "", tags: [], category, event_id: null, ...x });
const ids = (p: PostText, t: TipRow[]) => matchTips(p, t).map((r) => r.id + ":" + r.reason);

describe("nazwy w polskim tekście", () => {
  it("drużyny z odmianą, skrótami i bez pomyłek", () => {
    for (const [text, name] of [["Trener Manchesteru United potwierdza skład", "Manchester United"], ["Kontuzja w Manchesterze United", "Man Utd"], ["Gwiazda Barcelony wraca", "FC Barcelona"], ["Transfer do Realu Madryt? Real Madryt zaprzecza", "Real Madrid"], ["Napastnik PSG", "Paris SG"], ["Bayern bez bramkarza", "Bayern Munchen"], ["Piłkarze Liverpoolu", "Liverpool"], ["Obrońca Arsenalu pauzuje", "Arsenal"], ["Juventusem kieruje", "Juventus"]] as const)
      expect(mentionsTeam(text, name, "football"), text).toBe(true);
    for (const [text, name] of [["Trener Manchesteru City", "Manchester United"], ["Newcastle wygrywa", "Manchester United"], ["Gol w interesującym meczu", "Inter"], ["Dokonali tego w realu", "Real Madrid"], ["Sheffield United awansuje", "Manchester United"]] as const) expect(mentionsTeam(text, name, "football"), text).toBe(false);
  });
  it("NBA i NHL po przydomku", () => {
    expect(mentionsTeam("Kontuzja lidera Lakersów", "Los Angeles Lakers", "nba")).toBe(true); expect(mentionsTeam("Timberwolves bez rozgrywającego", "Minnesota Timberwolves", "nba")).toBe(true);
    expect(mentionsTeam("Clippers wygrywają w Los Angeles", "Los Angeles Lakers", "nba")).toBe(false); expect(mentionsTeam("Maple Leafs tracą bramkarza", "Toronto Maple Leafs", "nhl")).toBe(true); expect(mentionsTeam("Red Bull i Wings", "Detroit Red Wings", "nhl")).toBe(false);
  });
  it("zawodnicy: odmiana, inicjał, inne imię to inna osoba", () => {
    expect(mentionsPerson("Kontuzja Igi Świątek przed startem", "Iga Świątek")).toBe(true); expect(mentionsPerson("Djokovicia czeka operacja", "Novak Djokovic")).toBe(true); expect(mentionsPerson("LeBrona Jamesa zabraknie", "LeBron James")).toBe(true);
    expect(mentionsPerson("Erika Andreeva wycofała się z turnieju", "Mirra Andreeva")).toBe(false); expect(mentionsPerson("Mirra Andreeva wycofała się", "Mirra Andreeva")).toBe(true); expect(mentionsPerson("M. Andreeva wraca", "Mirra Andreeva")).toBe(true);
    expect(mentionsPerson("Derrick Jones Jr. nie zagra", "Derrick Jones Jr.")).toBe(true); expect(mentionsPerson("Wycofał się Draper", "Jack Draper")).toBe(true); expect(mentionsPerson("Mike James odchodzi", "LeBron James")).toBe(false);
  });
});

describe("typ do newsa", () => {
  const man = tip("man", "football", "Manchester United", "Everton"), city = tip("city", "football", "Chelsea", "Manchester City");
  const line = tip("line", "nba", "LA Clippers", "Utah Jazz", { market_key: "NBA_PLAYER_POINTS", selection_key: "derrick jones|over", label: "Derrick Jones Jr. powyżej 7,5 punktu" }), clip = tip("clip", "nba", "LA Clippers", "Utah Jazz");
  it("drużyna: typ na jej mecz, bez drużyn wspomnianych przy okazji", () => {
    expect(ids(post("Manchester United bez kapitana", "football", { body: "Klub gra w niedzielę.\n\nWcześniej grał w Chelsea." }), [man, city])).toEqual(["man:team"]);
    expect(ids(post("Liverpool sprzedaje obrońcę", "football", { body: "Komunikat klubu.\n\nInteresowało się nim Chelsea." }), [man, city])).toEqual([]);
  });
  it("zawodnik: najpierw jego linia, potem mecz drużyny; cudza linia nigdy", () => {
    expect(ids(post("Derrick Jones wraca do składu Clippers", "basketball"), [clip, line])).toEqual(["line:player", "clip:team"]);
    expect(ids(post("James Harden kontuzjowany", "basketball", { body: "Rozgrywający Clippers opuści tydzień." }), [clip, line])).toEqual(["clip:team"]);
  });
  it("dyscyplina musi się zgadzać, wskazany mecz ma pierwszeństwo, najwyżej 3 typy", () => {
    const a = tip("a", "nhl", "New York Rangers", "Boston Bruins"); expect(ids(post("Rangers zmieniają trenera", "football"), [a])).toEqual([]); expect(ids(post("Rangers zmieniają trenera", "hockey"), [a])).toEqual(["a:team"]);
    const t = tip("t", "tennis", "Iga Świątek", "Coco Gauff", { event_id: "e1" }); expect(ids(post("Zmiana godziny meczu", "tennis", { event_id: "e1" }), [t])).toEqual(["t:event"]);
    expect(ids(post("Manchester United w formie", "football"), [1, 2, 3, 4].map((n) => ({ ...man, id: "m" + n })))).toHaveLength(3); expect(ids(post("Zmiany w kalendarzu", "football"), [man, city])).toEqual([]);
    expect(ids(post("Rozgrywający Chiefs nie zagra", "nfl"), [tip("n", "nfl", "Kansas City Chiefs", "Buffalo Bills")])).toEqual(["n:team"]); expect(ids(post("Kontuzja w Zalgirisie", "basketball"), [tip("z", "euroleague", "Zalgiris Kaunas", "Real Madryt")]).length).toBeLessThanOrEqual(1);
  });
});
