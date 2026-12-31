import { describe, expect, it } from "vitest";
import { namesOf, newsFor, parseTips, playerOf, tipBody, type NewsRow, type TipIn } from "./tip-editor";
const now = Date.parse("2026-12-30T10:00:00Z");
const row = (title: string, x: Partial<NewsRow> = {}): NewsRow => ({ sport: "football", title, title_pl: null, description: null, source: "BBC", url: "https://x/" + title, at: new Date(now - 3600e3).toISOString(), trust: "single", fetched: now, ...x });
const tip = (x: Partial<TipIn> = {}): TipIn => ({ id: "a", sport: "football", home: "Manchester City", away: "Leeds United", league: "Premier League", label: "Leeds United wygra", start_at: "2026-12-31T15:00:00Z", odds: 4.2, hours_to_start: 29, signals: [{ rule: "Piłka 1", open: 5, now: 4.2, drop_pct: 16, books: 4 }], model_pct: 18.2, same_match: [], ...x });
describe("GPT przy typach", () => {
  it("nazwy: miasto kilku klubów i zwykłe słowa nie wystarczą", () => {
    expect(namesOf("Manchester City", "football")).not.toContain("manchester"); expect(namesOf("Manchester City", "football")).toContain("man city");
    expect(namesOf("Leeds United", "football")).toContain("leeds"); expect(namesOf("West Ham United", "football")).toContain("west ham");
    expect(namesOf("Dallas Stars", "nhl")).toEqual(["dallas stars", "dallas"]); expect(namesOf("Sacramento Kings", "nba")).toContain("kings");
  });
  it("newsy: tylko o tym meczu i tej dyscyplinie, najnowsze pierwsze", () => {
    const rows = [row("Man Utd sign a striker"), row("Leeds captain out for a month", { at: new Date(now - 9 * 3600e3).toISOString() }), row("Haaland back for Man City"), row("Leeds Rhinos win", { sport: "nfl" })];
    expect(newsFor(tip(), rows, now).map((x) => [x.title, x.hours])).toEqual([["Haaland back for Man City", 1], ["Leeds captain out for a month", 9]]);
    expect(playerOf("Precious Achiuwa poniżej 11,5 punktu")).toBe("Precious Achiuwa");
    expect(newsFor(tip({ sport: "nba", home: "Utah Jazz", away: "Miami Heat", label: "Precious Achiuwa poniżej 11,5 punktu" }), [row("Achiuwa questionable", { sport: "nba" }), row("Kings heat up", { sport: "nba" })], now)).toHaveLength(1);
  });
  it("zapytanie: propozycje i dawne decyzje z powodem i wynikiem", () => {
    const b = tipBody([tip({ news: newsFor(tip(), [row("Haaland back for Man City")], now) })], [{ label: "Hull wygra", match: "Hull – Leeds", sport: "football", rules: ["Piłka 1"], odds: 3, verdict: "reject", reason: "injury", result: "lost", news: ["Hull bez bramkarza"] }]);
    expect((b.schema as any).required).toEqual(["list"]); expect(b.system).toContain("REJECT(injury) result:lost"); expect(b.input).toContain('"model":18.2'); expect(b.input).toContain("Haaland back");
  });
  it("odpowiedź: zły numer, werdykt i powód odpadają", () => {
    const v = parseTips(JSON.stringify({ list: [{ i: 0, d: "reject", r: "injury", p: 80, w: "Brak kapitana." }, { i: 0, d: "publish", r: "none", p: 1, w: "" }, { i: 1, d: "maybe", r: "none", p: 1, w: "" }, { i: 5, d: "publish", r: "none", p: 1, w: "" }, { i: 2, d: "check", r: "toString", p: 400, w: "x" }] }), 3);
    expect([...v.keys()]).toEqual([0, 2]); expect(v.get(0)).toMatchObject({ verdict: "reject", reason: "injury", sure: 80 }); expect(v.get(2)).toMatchObject({ reason: "other", sure: 100 }); expect(parseTips("nie json", 3).size).toBe(0);
    expect(parseTips(JSON.stringify({ list: [{ i: 0, d: "check", r: "data", p: 50, w: "Sprawdź rolę Br\u10d4\u10dctona: Ćwikła, Müller 57,5% – łącznie" }] }), 1).get(0)!.why).toBe("Sprawdź rolę Brtona: Ćwikła, Müller 57,5% – łącznie");
  });
});
