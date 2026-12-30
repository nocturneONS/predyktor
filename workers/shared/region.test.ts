import { describe, expect, it } from "vitest";
import { alertRegion, bookRegion, textWithoutBooks, tipWithoutBooks, withoutBooks } from "./region";
const from = (country?: unknown, headers = {}) => Object.assign(new Request("https://x.invalid", { headers }), country === undefined ? {} : { cf: { country } });
describe("region bukmacherów z adresu IP (30.12.2026)", () => {
  it("decyduje kraj od Cloudflare, nie nagłówki ani język", () => {
    expect(bookRegion(from("PL", { "accept-language": "de" }))).toBe("pl");
    for (const c of ["US", "DE", "T1", "XX", "pl", "constructor", 1, null, undefined]) expect(bookRegion(from(c, { "cf-ipcountry": "PL", "accept-language": "pl", cookie: "owltips-lang=pl" }))).toBeNull();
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
  it("alerty: kraj z ustawień, a bez wyboru kraj ostatniego wejścia", () => {
    expect(["pl", "pl-PL", null, "en", "us", "de", "constructor"].map((l) => [alertRegion(l, "pl"), alertRegion(l, null)])).toEqual([["pl", "pl"], ["pl", null], ["pl", null], [null, null], [null, null], [null, null], [null, null]]);
  });
  it("teksty: nazwa bukmachera usuwa zdanie, klub zostaje", () => {
    expect(textWithoutBooks("Fortuna Düsseldorf gra u siebie.")).toBe("Fortuna Düsseldorf gra u siebie."); expect(textWithoutBooks("W Fortunie kurs spadł. Gospodarze są mocni.")).toBe("Gospodarze są mocni."); expect(textWithoutBooks("Kurs 1,65 w LV BET.")).toBeNull(); expect(textWithoutBooks(null)).toBeNull();
    expect(withoutBooks([{ a: { provider: "sts", quotes: [1], x: 0 } }])).toEqual([{ a: { provider: null, quotes: [], x: 0 } }]);
  });
});
