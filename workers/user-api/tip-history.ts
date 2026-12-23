// Owltips OT-13: public history of settled/withdrawn tips and its summary.
// Methodology (docs/owltips/02, pkt 7):
// - hit rate = won / (won + lost); voids are counted and shown, never hidden;
// - profit at a flat 1-unit stake on the publication odds: won = odds - 1,
//   lost = -1, void = 0; yield = profit / (won + lost);
// - withdrawn tips are listed in the history but do not enter the rates.

const DAY_MS = 24 * 60 * 60 * 1000;
const EARLIEST = "2026-01-01T00:00:00.000Z";

export function parseHistoryRange(url: URL, now = new Date()): { from: string; to: string } | null {
  const fromRaw = url.searchParams.get("from");
  const toRaw = url.searchParams.get("to");
  const from = fromRaw ? Date.parse(fromRaw) : Date.parse(EARLIEST);
  const to = toRaw ? Date.parse(toRaw) : now.getTime() + DAY_MS;
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) return null;
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
}

export interface HistoryRow {
  result: string | null;
  status: string;
  publication_odds: number | string | null;
}

export function summariseTipHistory(rows: HistoryRow[]) {
  let won = 0, lost = 0, voided = 0, withdrawn = 0, profit = 0, missingOdds = 0;
  for (const row of rows) {
    if (row.status === "withdrawn") { withdrawn += 1; continue; }
    const odds = Number(row.publication_odds);
    if (row.result === "won") {
      won += 1;
      if (Number.isFinite(odds) && odds > 1) profit += odds - 1; else missingOdds += 1;
    } else if (row.result === "lost") {
      lost += 1;
      profit -= 1;
    } else if (row.result === "void") {
      voided += 1;
    }
  }
  const decided = won + lost;
  const round = (value: number, digits = 4) => Math.round(value * 10 ** digits) / 10 ** digits;
  return {
    methodology: "hit_rate = won/(won+lost); profit at 1 unit flat stake on publication odds; yield = profit/(won+lost); void and withdrawn shown separately",
    counts: { total: rows.length, settled: won + lost + voided, won, lost, void: voided, withdrawn },
    hit_rate: decided ? round(won / decided) : null,
    profit_units: round(profit, 2),
    yield: decided ? round(profit / decided) : null,
    won_without_odds: missingOdds,
  };
}
