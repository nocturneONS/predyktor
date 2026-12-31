import { readFileSync, readdirSync } from "node:fs";
import { ABROAD, COUNTRY_BOOKS, countryKey, scoped } from "./bookmakers";
import { describe, expect, it } from "vitest";
// Każde zapytanie zbierające przyszłe kursy wielu bukmacherów musi wskazać kraj; inaczej kursy z innego kraju weszłyby do polskich porównań.
const files = ["workers/shared", "workers/user-api", "workers/odds-orchestrator"].flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".ts") && !f.includes(".test.")).map((f) => d + "/" + f));
describe("bukmacherzy według krajów (25.12.2026)", () => {
  it("odczyt meczów wielu bukmacherów ma warunek kraju", () => {
    const bad: string[] = []; let seen = 0;
    for (const f of files) for (const q of readFileSync(f, "utf8").match(/`[^`]*`/g) ?? []) {
      for (const part of q.split(/UNION ALL/)) {
        if (!/\bFROM public\.(football_matches|nba_matches|nhl_matches|nfl_matches|euroleague_matches|tennis_book_matches|cs2_book_matches|nba_player_lines|football_predictions)\b/.test(part) || !/m\.start_at > now\(\)/.test(part)) continue;
        seen++; if (!/public\.bookmakers WHERE country = \$\{(country|HOME_COUNTRY)\} AND active/.test(part)) bad.push(f + ": " + part.slice(0, 120));
      }
    }
    expect(bad).toEqual([]); expect(seen).toBeGreaterThanOrEqual(10);
  });
  it("kraje poza Polską: lista w kodzie zgadza się z bazą (31.12.2026)", () => {
    const sql = ["bookmaker_countries", "portugal_books", "bwin_books", "italy_books"].map((f) => readFileSync(`migrations/20261231_${f}.sql`, "utf8")).join("\n"), pairs = new Set([...[...sql.matchAll(/\('([a-z0-9_]+)','([a-z]{2})'\)/g)], ...[...sql.matchAll(/\('([a-z0-9_]+)', '([a-z]{2})', '[^']+', true\)/g)]].map((r) => r[1] + "|" + r[2]));
    expect([...pairs].sort()).toEqual(ABROAD.flatMap((c) => COUNTRY_BOOKS[c].map((p) => p + "|" + c)).sort()); expect(ABROAD.every((c) => COUNTRY_BOOKS[c].length >= 4)).toBe(true);
  });
  it("wszystkie kraje razem: każda firma raz", async () => {
    const rows = await scoped("all", async (c) => COUNTRY_BOOKS[c].map((provider) => ({ provider, id: "1" }))); expect(rows.length).toBe(new Set(rows.map((r) => r.provider)).size); expect(rows.length).toBe(15);
    expect([countryKey("value/x.json", "pl"), countryKey("value/x.json", "es"), countryKey("value/x.json", "all")]).toEqual(["value/x.json", "value/es/x.json", "value/all/x.json"]);
  });
  it("lista startowa: sześciu polskich czynnych", () => {
    const sql = readFileSync("migrations/20261225_bookmakers.sql", "utf8"), rows = [...sql.matchAll(/\('([a-z0-9_]+)', '([a-z]{2})', '[^']+', (true|false)\)/g)];
    expect(rows.filter((r) => r[2] === "pl" && r[3] === "true").map((r) => r[1]).sort()).toEqual(["betclic", "betfan", "efortuna", "lvbet", "sts", "superbet"]);
  });
});
