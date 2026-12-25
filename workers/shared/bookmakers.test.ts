import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
// Każde zapytanie zbierające przyszłe kursy wielu bukmacherów musi wskazać kraj; inaczej kursy z Francji weszłyby do polskich porównań.
const files = ["workers/shared", "workers/user-api", "workers/odds-orchestrator"].flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".ts") && !f.includes(".test.")).map((f) => d + "/" + f));
describe("bukmacherzy według krajów (25.12.2026)", () => {
  it("odczyt meczów wielu bukmacherów ma warunek kraju", () => {
    const bad: string[] = []; let seen = 0;
    for (const f of files) for (const q of readFileSync(f, "utf8").match(/`[^`]*`/g) ?? []) {
      for (const part of q.split(/UNION ALL/)) {
        if (!/\bFROM public\.(football_matches|nba_matches|nhl_matches|cs2_book_matches|nba_player_lines|football_predictions|tennis_book_matches)\b/.test(part) || !/m\.start_at > now\(\)/.test(part)) continue;
        seen++; if (!/public\.bookmakers WHERE country = \$\{(country|HOME_COUNTRY)\} AND active/.test(part)) bad.push(f + ": " + part.slice(0, 120));
      }
    }
    expect(bad).toEqual([]); expect(seen).toBeGreaterThanOrEqual(10);
  });
  it("lista startowa: sześciu polskich czynnych, francuscy jeszcze wyłączeni", () => {
    const sql = readFileSync("migrations/20261225_bookmakers.sql", "utf8"), rows = [...sql.matchAll(/\('([a-z0-9_]+)', '([a-z]{2})', '[^']+', (true|false)\)/g)];
    expect(rows.filter((r) => r[2] === "pl" && r[3] === "true").map((r) => r[1]).sort()).toEqual(["betclic", "betfan", "efortuna", "lvbet", "sts", "superbet"]);
    expect(rows.filter((r) => r[2] === "fr").every((r) => r[3] === "false" && r[1]!.endsWith("_fr"))).toBe(true);
  });
});
