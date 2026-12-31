import { describe, expect, it } from "vitest";
import { alertRegion, averageDrop, bookRegion, dropsWithAverage, dropsWithoutBooks, forRegion, mineWithoutBooks, referenceOdds, topOdds, edgeWithoutBooks, textWithoutBooks, tipAbroad, tipWithoutBooks, withoutBooks } from "./region";
const from = (country?: unknown, headers = {}) => Object.assign(new Request("https://x.invalid", { headers }), country === undefined ? {} : { cf: { country } });
describe("region bukmacherów z adresu IP (30.12.2026)", () => {
  it("decyduje kraj od Cloudflare, nie nagłówki ani język", () => {
    expect(bookRegion(from("PL", { "accept-language": "de" }))).toBe("pl"); expect([bookRegion(from("DE", { "accept-language": "pl" })), bookRegion(from("ES")), bookRegion(from("PT")), bookRegion(from("IT"))]).toEqual(["de", "es", "pt", "it"]);
    for (const c of ["US", "FR", "de", "T1", "XX", "pl", "constructor", 1, null, undefined]) expect(bookRegion(from(c, { "cf-ipcountry": "PL", "accept-language": "pl", cookie: "owltips-lang=pl" }))).toBeNull();
  });
  it("typ: bez bukmacherów i kursu, z kciukami, statystykami i analizą", () => {
    const at = new Date(0), t = tipWithoutBooks({ id: "1", published_at: at, player_a: "Fortuna Düsseldorf", market_key: "M", analysis: "Arsenal wygrał 4 z 5 meczów. Najwyższy kurs ma Superbet. Ryzyko: kontuzje.", odds_source: "sts", votes_up: 3, publication_snapshot: { odds: 1.9, odds_observed_at: "x", odds_source: "sts", books: [{ provider: "sts" }], statistics: { rows: [1] } }, market_odds: { best: { provider: "betclic", odds: 2.2 }, books: [{ provider: "betclic", history: [] }] } });
    expect(JSON.stringify(t)).not.toMatch(/sts"|betclic|superbet|1\.9|2\.2|observed/i); expect(t).toMatchObject({ published_at: at, player_a: "Fortuna Düsseldorf", analysis: "Arsenal wygrał 4 z 5 meczów. Ryzyko: kontuzje.", votes_up: 3, market_odds: null, publication_snapshot: { statistics: { rows: [1] } } });
  });
  it("analiza poza regionem: bez zdań o kursach w każdym języku", () => {
    const a = (analysis: string) => tipWithoutBooks({ analysis }).analysis;
    expect(a("Bears wygrali 4 z 5. Kurs 1,85 jest wysoki. Kontuzji brak.")).toBe("Bears wygrali 4 z 5. Kontuzji brak."); expect(a("Bears won 4 of 5. The best odds are 1.85.")).toBe("Bears won 4 of 5.");
    for (const x of ["Die Quote liegt bei 1,85.", "La cuota es 1,85.", "La quota è 1,85.", "A cotação é 1,85."]) expect(a("Ok. " + x)).toBe("Ok."); expect(a("Wygrał konkurs rzutów.")).toBe("Wygrał konkurs rzutów.");
  });
  it("najwyższy kurs bez nazwy firmy, bez oczywistych pomyłek (właściciel, 31.12.2026, 17:23)", () => {
    expect(topOdds([{ odds: 1.9 }, { odds: 2.1, open: 2 }, { odds: 2 }])).toEqual({ odds: 2.1, open: 2 }); expect(topOdds([{ odds: 2 }, { odds: 2.1 }, { odds: 9 }])).toEqual({ odds: 2.1 }); expect(topOdds([{ odds: 2 }, { odds: 9 }])).toEqual({ odds: 9 }); expect(topOdds([{ odds: 1 }, { odds: null }])).toBeNull();
    const pl = { best: { odds: 2.2 }, books: [{ provider: "sts", current: 2.2 }, { provider: "betclic", current: 1.9 }, { provider: "x", current: 0 }] }, de = { books: [{ provider: "bwin_de", current: 2.4 }, { provider: "betclic", current: 9 }] };
    expect(referenceOdds(pl)).toBe(2.2); expect(referenceOdds(pl, de, undefined)).toBe(2.4); expect([referenceOdds({ best: { odds: 1.8 }, books: [] }), referenceOdds(null)]).toEqual([1.8, null]);
    expect(edgeWithoutBooks({ home: "A", diff_pp: 7, odds: 2, provider: "sts", books: 2, quotes: [{ provider: "sts", odds: 2, open: 2.2, fair_pct: 48 }, { provider: "betclic", odds: 1.9 }] })).toEqual({ home: "A", diff_pp: 7, odds: 2, open: 2.2 });
  });
  it("spadki: średnia ze wszystkich bukmacherów, bez kursów i nazw", () => {
    const b = (provider: string, opening_odds: number | null, current_odds: number) => ({ provider, opening_odds, current_odds }), d = { market: { canonical_market_id: "M" }, selection: "home", bookmaker_count: 3, best_drop: { provider: "sts", drop_pct: 20 }, bookmakers: [b("sts", 2, 1.6), b("betclic", 2, 1.8), b("lvbet", 2, 1.8)], others: [b("betfan", 2, 2), b("superbet", null, 1.5)] };
    expect(dropsWithAverage([{ event_id: "1", drops: [d] }])[0]!.drops[0]).toEqual({ ...d, average: { drop_pct: 10, avg_open: 2, avg_odds: 1.8 } }); expect(averageDrop(d)).toBe(10); const out = dropsWithoutBooks([{ event_id: "1", drops: [d] }, { event_id: "2", drops: [{ ...d, others: [b("betfan", 1.5, 9)] }] }]);
    expect(out).toEqual([{ event_id: "1", drops: [{ market: d.market, selection: "home", bookmaker_count: 3, best_drop: { drop_pct: 10, avg_open: 2, avg_odds: 1.8 } }] }]);
    expect(mineWithoutBooks([{ id: "late|1" }, { id: "edge|1", odds: 2, provider: "sts", home: "A" }])).toEqual([{ id: "edge|1", odds: 2, home: "A" }]);
  });
  it("alerty: kraj z ustawień, a bez wyboru kraj ostatniego wejścia", () => {
    expect(["pl", "pl-PL", null, "en", "us", "de", "constructor"].map((l) => [alertRegion(l, "pl"), alertRegion(l, null)])).toEqual([["pl", "pl"], ["pl", null], ["pl", null], [null, null], [null, null], ["de", "de"], [null, null]]); expect(alertRegion("pl-PL", "es")).toBe("es");
  });
  it("inny kraj widzi tylko swoje firmy (31.12.2026)", () => {
    const list = { items: [{ provider: "sts", odds: 2 }, { provider: "betano_de", odds: 2.1, quotes: [{ provider: "betano_de", odds: 2.1 }, { provider: "williamhill_es", odds: 2.2 }, { provider: "betclic", odds: 2.3 }] }], first_mover: { provider: "lvbet", at: 1 }, odds_source: "superbet", user: { provider: "google" } };
    expect(forRegion(list, "de")).toEqual({ items: [{ provider: "betano_de", odds: 2.1, quotes: [{ provider: "betano_de", odds: 2.1 }] }], first_mover: null, odds_source: null, user: { provider: null } });
    expect(JSON.stringify(forRegion(list, "es"))).not.toMatch(/sts|betano|betclic|lvbet|superbet/); expect(forRegion(list, "pl")).toBe(list); expect(JSON.stringify(forRegion(list, null))).not.toMatch(/_de|_es|sts/);
  });
  it("typ w Niemczech: kursy niemieckich firm, a bez nich kurs orientacyjny, nigdy polska firma", () => {
    const t = { id: "1", status: "published", analysis: "Forma dobra. Kurs 1,9 w Superbet.", odds_source: "sts", publication_snapshot: { odds: 1.9, odds_source: "sts", books: [{ provider: "sts", current: 1.9 }] }, market_odds: { best: { provider: "sts", odds: 1.9 }, books: [] }, reference_odds: 1.85 };
    const own = { best: { provider: "bet365_de", odds: 2 }, books: [{ provider: "bet365_de", current: 2 }] }, a = tipAbroad(t, own, "de"), b = tipAbroad(t, null, "de");
    expect(a).toMatchObject({ market_odds: own, analysis: "Forma dobra." }); expect(a).not.toHaveProperty("reference_odds"); expect(b).toMatchObject({ market_odds: null, reference_odds: 1.85 }); expect(JSON.stringify([a, b])).not.toMatch(/sts|superbet/i);
  });
  it("teksty: nazwa bukmachera usuwa zdanie, klub zostaje", () => {
    expect(textWithoutBooks("Fortuna Düsseldorf gra u siebie.")).toBe("Fortuna Düsseldorf gra u siebie."); expect(textWithoutBooks("W Fortunie kurs spadł. Gospodarze są mocni.")).toBe("Gospodarze są mocni."); expect(textWithoutBooks("Kurs 1,65 w LV BET.")).toBeNull(); expect(textWithoutBooks(null)).toBeNull();
    expect(withoutBooks([{ a: { provider: "sts", quotes: [1], x: 0 } }])).toEqual([{ a: { provider: null, quotes: [], x: 0 } }]);
  });
});
