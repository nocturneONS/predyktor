import { expect, it } from "vitest";
import { upcomingRows } from "./news-upcoming";
it("skróty lig amerykańskich na pełne nazwy, bez powtórek i nieznanych drużyn", () => {
  const at = "2026-12-30T20:00:00Z";
  expect(upcomingRows([{ sport: "nba", home: "GSW", away: "UTA", start_at: at }, { sport: "nba", home: "GSW", away: "UTA", start_at: at }, { sport: "nba", home: "XXX", away: "UTA", start_at: at }, { sport: "football", home: "Man Utd", away: "Leeds", start_at: at }]).map((r) => r.home + "–" + r.away)).toEqual(["Golden State Warriors–Utah Jazz", "Man Utd–Leeds"]);
});
