import { describe, expect, it } from "vitest";
import { findRow, sportFacts, tableId } from "./sport-facts";

const pick: any = { selection_key: "home", line: -8.5, label: "Boston Celtics −8,5", best: { provider: "sts", odds: 1.91 }, books: [{ provider: "sts", open: 2, current: 1.91 }, { provider: "betclic", open: 1.9, current: 1.9 }] };
const offer: any = { sport: "nba", league: "NBA", home: "Boston Celtics", away: "Utah Jazz", home_key: "BOS", away_key: "UTA", start_at: "2026-12-26T00:30:00Z" };
const row = (team: string, o: any = {}) => ({ pos: 1, team, p: 30, w: 22, l: 8, home: "12-2", away: "10-6", diff: 9.1, l10: "10-0", streak: "w10", form: "wwwww", m: ["134:103 Washington Wizards"], ...o });

describe("fakty do analizy poza tenisem", () => {
  it("NBA: bilans i ruch kursu, bez nazwy bukmachera", () => {
    const f = sportFacts(offer, pick, "Handicap", { as_of: "2026-12-23", tables: [{ title: "Wschód", rows: [row("Boston Celtics")] }, { title: "Zachód", rows: [row("Utah Jazz", { pos: 14, streak: "l1" })] }] });
    expect(f.missing).toEqual([]); expect(f.user).toContain("- Boston Celtics: 1. miejsce (Wschód), bilans 22-8, u siebie 12-2, na wyjeździe 10-6."); expect(f.user).toContain("seria 10 wygranych");
    expect(f.user).toContain("spadł u 1, wzrósł u 0 z 2"); expect(f.user).not.toMatch(/sts|betclic|undefined|null/i);
  });
  it("piłka: średnie liczy kod, drużyna po numerze ze źródła", () => {
    const t = { as_of: "2026-12-21", tables: [{ rows: [{ id: "Man City", team: "Manchester City", pos: 2, p: 16, w: 9, d: 4, l: 3, gf: 32, ga: 21, pts: 31, form: "dwddw" }, { id: "Arsenal", team: "Arsenal", pos: 1, p: 16, w: 11, d: 4, l: 1, gf: 28, ga: 14, pts: 37, form: "dddww" }] }] };
    const f = sportFacts({ ...offer, sport: "football", league: "Premier League", home: "Man. City", home_key: "Man City", away: "Arsenal Londyn", away_key: "Arsenal" }, pick, "Zwycięzca meczu", t);
    expect(f.user).toContain("Man. City: średnio 2 gola strzelonego i 1,31 straconego na mecz."); expect(f.user).toContain("ostatnie 5 meczów: 2 wygrane, 3 remisy");
  });
  it("brak pewnego trafienia = brak danych, bez zgadywania", () => {
    expect(findRow([{ team: "Team Spirit" }], ["Team Spirit Academy"])).toBeNull(); expect(findRow([{ team: "A" }, { team: "A" }], ["A"])).toBeNull();
    expect(sportFacts(offer, pick, "Handicap", null).missing).toEqual(["Boston Celtics", "Utah Jazz"]);
    expect(tableId({ sport: "football", league: "Liga Nieznana" })).toBeNull(); expect(tableId({ sport: "cs2", league: "ESL" })).toBe("cs2");
  });
});
