import { describe, expect, it } from "vitest";
import { WORDS } from "../shared/server-text";
import { appLang, LANGS, langOf, line, readerOf, sayBet, when, words } from "./lang";
import { DEFAULT_PREFS, dropDigest, prefsSummary, tipDigest } from "./lib";

const tip = (label: string, market_key = "NFL_PLAYER_REC", more = {}) => ({ key: "t", tip: { id: "1", community: false, label, market_key, tournament_name: "NFL", event_start: "2027-01-03T01:00:00Z", home_player: "LA Chargers", away_player: "Denver", odds: 2, ...more } });
describe("języki bota (31.12.2026, 20:39)", () => {
  it("język z ustawień, bez wyboru angielski; strefa z ustawień, przy „auto” z urządzenia", () => {
    expect(["de", "us", "en", "pl", "pl-PL", undefined].map(langOf)).toEqual(["de", "us", "us", "pl", "us", "us"]);
    expect([readerOf("us", "Europe/Warsaw"), readerOf("us", "auto", "America/Chicago"), readerOf("us", "auto"), readerOf("de", undefined, "auto")]).toEqual([{ lang: "us", zone: "Europe/Warsaw" }, { lang: "us", zone: "America/Chicago" }, { lang: "us", zone: "America/New_York", label: "ET" }, { lang: "de", zone: "Europe/Berlin" }]);
    expect([appLang("pt-BR"), appLang("en-GB"), appLang("fr"), appLang(undefined)]).toEqual(["pt", "us", "us", "us"]);
  });
  it("typ w każdym języku, z godziną w strefie odbiorcy", () => {
    const say = (lang: (typeof LANGS)[number]) => tipDigest([tip("Ladd McConkey poniżej 4,5 przyjęcia")], 0, readerOf(lang));
    expect(say("pl")).toBe("<b>LA Chargers – Denver</b>\nNFL · 03.01, 02:00\n<b>Ladd McConkey poniżej 4,5 przyjęcia</b>\nKurs: <b>2.00</b>");
    expect(say("us")).toBe("<b>LA Chargers – Denver</b>\nNFL · 01/02, 8:00 PM ET\n<b>Ladd McConkey under 4.5 receptions</b>\nOdds: <b>2.00</b>");
    const cs = (tournament_name: string) => tipDigest([tip("FaZe wygra", "CS2_WINNER", { tournament_name })], 0).split("\n")[1]; expect([cs("Asian Champions League · Challenger season 1 2027 Playoffs"), cs("CCT South America · Series 8 2026"), cs("Nieznany Bardzo Długi Turniej Championship · 2027")]).toEqual(["ACL · 03.01, 02:00", "CCT SA · 03.01, 02:00", "Nieznany Bardzo · 03.01, 02:00"]); // krótkie nazwy CS2 (31.12.2026, 22:02)
    for (const l of LANGS) if (l !== "pl") expect(say(l), l).not.toMatch(/poniżej|przyjęcia|Kurs:/); expect(say("de")).toContain("Quote: <b>2.00</b>");
    expect(when("2027-01-03T01:00:00Z", readerOf("us", "America/Los_Angeles"))).toBe("01/02, 5:00 PM"); expect(readerOf("de", "Zla/Strefa").zone).toBe("Europe/Berlin");
  });
  it("żaden zakład nie zostaje po polsku", () => {
    const bets: [string, string][] = [["Lincoln City wygra", "FOOTBALL_1X2"], ["Powyżej 2,5 gola", "FOOTBALL_TOTAL_GOALS"], ["Obie drużyny strzelą", "FOOTBALL_BTTS"], ["Nie strzelą obie drużyny", "FOOTBALL_BTTS"], ["Poniżej 22.5 gemów", "TENNIS_MATCH_TOTAL_GAMES"], ["Powyżej 2,5 seta", "TENNIS_MATCH_TOTAL_SETS"], ["Dokładny wynik 0:2 (Lizette Cabrera – Kristina Liutova)", "TENNIS_MATCH_SET_SCORE"], ["Derrick Jones Jr. powyżej 7,5 punktu", "NBA_PLAYER_POINTS"], ["Philadelphia 76ers −0,5 w 1. kwarcie", "NBA_Q1_HANDICAP"], ["Dallas wygra w 60 minutach", "NHL_WINNER_60"], ["Boston Celtics wygra i powyżej 210,5 punktu", "NBA_WINNER_TOTAL"], ["Lando Norris wygra wyścig", "F1_WINNER"], ["Lando Norris na podium", "F1_PODIUM"], ["Lando Norris w pierwszej szóstce", "F1_TOP6"], ["Lando Norris przed Max Verstappen w kwalifikacjach", "F1_QUALI_DUEL"], ["McLaren mistrzem świata", "F1_TEAM_CHAMPION"]];
    for (const l of LANGS) if (l !== "pl") for (const [b, m] of bets) expect(sayBet(b, m, l), l + ": " + b).not.toMatch(/[ąćęłńśźż]|wygra|punktu|gola|gem[óa]|seta|strzel|kwarcie|podium$|szóst|przed /i);
    expect([sayBet("Lando Norris na podium", "F1_PODIUM", "us"), sayBet("Poniżej 22.5 gemów", "x", "us"), sayBet("Poniżej 22.5 gemów", "x", "pl")]).toEqual(["Podium finish: Lando Norris", "Under 22.5 games", "Poniżej 22.5 gemów"]);
  });
  it("spadek i ustawienia w języku odbiorcy, komplet tekstów", () => {
    const drop = { key: "k", event: { home_player: "A", away_player: "B", tournament_name: "G1", event_start: "2027-01-03T01:00:00Z" }, drop: { market: { canonical_market_id: "FOOTBALL_GOALS", canonical_line: 2.5 }, selection: "over25", best_drop: { drop_pct: 12 } } } as any;
    expect(dropDigest([drop], 3, readerOf("us"))).toBe("<b>A – B</b>\nSuper League (Greece) · 01/02, 8:00 PM ET\nTotal goals: Over 2.5\nOdds drop: <b>−12%</b>\n\n+3 more on Owltips.");
    for (const l of LANGS) { expect(Object.values(words(l)).every(Boolean), l).toBe(true); expect(line(l, "help")).not.toMatch(/\{/); if (l !== "pl") expect(prefsSummary(DEFAULT_PREFS, true, l) + line(l, "help") + dropDigest([drop], 1, readerOf(l)), l).not.toMatch(/włączone|Ustawienia|Spadek|Powyżej|[ąęłńśźż]/); }
    expect(new Set(Object.values(WORDS).map((w) => Object.keys(w.exact).sort().join())).size).toBe(1);
  });
});
