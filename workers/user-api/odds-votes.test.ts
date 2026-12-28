import { describe, expect, it, vi } from "vitest";
import { dropKey, edgeKey, findItem, readMyOdds, readOddsVotes, saveOddsVote, sectionOf } from "./odds-votes";

const start = "2027-01-02T20:00:00.000Z";
const diff = { sport: "nba", event_id: "1", market: "winner", selection: "home", home: "A", away: "B", event_start: start, odds: 1.9, provider: "sts", diff_pp: 7.1, quotes: [] };
const late = { id: "nba:1:NBA_WINNER:home:", sport: "nba", home: "A", away: "B", event_start: start, odds: 2.1, label: "A wygra" };
const drop = { sport: "football", event_id: "9", event_start: start, home_player: "C", away_player: "D", drops: [{ selection: "home", market: { canonical_market_id: "FOOTBALL_1X2", canonical_line: null }, best_drop: { current_odds: 1.8, opening_odds: 2.2, provider: "lvbet" } }] };

describe("kciuki przy kursach", () => {
  it("klucze: zmiana typu to inny zakład, brak linii to puste pole", () => {
    expect(edgeKey(diff)).toBe("edge|nba|1|winner|home"); expect(edgeKey({ ...diff, selection: "away" })).not.toBe(edgeKey(diff));
    expect(dropKey(drop, drop.drops[0]!)).toBe("drop|9|FOOTBALL_1X2||home");
    expect([sectionOf("edge|x"), sectionOf("late|x"), sectionOf("tip|x"), sectionOf("edge|"), sectionOf(5), sectionOf("drop|" + "x".repeat(300))]).toEqual(["edge", "late", null, null, null, null]);
  });
  it("tylko pozycje, które są teraz na liście; zapisuje zakład i kurs", () => {
    const lists = { differences: [diff], late: [late], drops: [drop] };
    expect(findItem("edge|nba|1|winner|home", lists)?.snapshot).toMatchObject({ odds: 1.9, selection: "home" });
    expect(findItem("late|" + late.id, lists)?.snapshot).toMatchObject({ label: "A wygra" });
    expect(findItem("drop|9|FOOTBALL_1X2||home", lists)).toMatchObject({ section: "drop", event_start: start, snapshot: { odds: 1.8, was: 2.2 } });
    expect(findItem("edge|nba|1|winner|away", lists)).toBeNull(); expect(findItem("edge|nba|1|winner|home", { late: [late] })).toBeNull();
  });
  it("lista głosów i zapis", async () => {
    const sql = vi.fn(async (s: TemplateStringsArray) => (s.join("").includes("GROUP BY") ? [{ item: "late|1", up: 3, down: 1, my: "up" }] : [{ up: 4, down: 1 }]));
    expect(await readOddsVotes(sql as any, "u", false)).toEqual({ "late|1": [3, 1, "up"] });
    const found = findItem("late|" + late.id, { late: [late] })!;
    expect(await saveOddsVote(sql as any, "u", found, "up")).toEqual({ item: found.item, my_vote: "up", votes_up: 4, votes_down: 1 });
    await saveOddsVote(sql as any, "u", found, null); expect(sql.mock.calls.some(([s]) => s.join("").startsWith("DELETE") && s.join("").includes("event_start > now()"))).toBe(true);
  });
  it("moje głosy z danymi z chwili głosu; bez Premium bez Market Edge; cofnięcie bez pozycji na liście", async () => {
    const sql = vi.fn(async (_s: TemplateStringsArray, ..._v: unknown[]) => [{ item: "late|1", event_start: start, snapshot: { label: "A wygra", odds: 1.9 } }] as any[]);
    expect(await readMyOdds(sql as any, "u", false)).toEqual([{ id: "late|1", start, label: "A wygra", odds: 1.9 }]);
    expect(sql.mock.calls[0].slice(1)).toEqual(["u", false]); expect(sql.mock.calls[0][0].join("")).toContain("section <> 'edge'");
    await saveOddsVote(sql as any, "u", { item: "late|1" }, null); expect(sql.mock.calls[1][0].join("")).toContain("DELETE");
  });
});
