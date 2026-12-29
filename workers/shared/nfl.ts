// NFL: zwycięzca, handicap i suma punktów, wszystko z dogrywką (właściciel, 29.12.2026, 20:15).
// Te same trzy rynki czytamy w Eurolidze (29.12.2026, 22:16).
// Linie bywają całe (3 i 7 punktów to najczęstsze różnice), więc zostają; równy wynik oznacza zwrot.
import { norm, type RawMarket } from "./football";
import { head, tail, teamCode, type League, type NbaMatch } from "./nba";

export type NflPick = "home" | "away" | "hcp_home" | "hcp_away" | "over" | "under";
export type NflPrice = { pick: NflPick; line: number | null; price: number };
const without = /wylacz|bez dogrywki|regulaminow|60 min/;

export function nflKind(name: string): "winner" | "handicap" | "total" | null {
  if (without.test(norm(name))) return null;
  const core = norm(name.replace(/\([^)]*\)/g, " ").replace(/\s[+-]?\d+(?:[.,]\d+)?(?=\s|$)/g, "")).replace(/ (z|wlacznie z|lacznie z|razem z) dogrywka$/, "").replace(/^mecz (?=.)/, "");
  if (/^(zwyciezca( meczu)?|zwyciestwo|wygrana|mecz|wynik meczu)$/.test(core)) return "winner";
  if (/^(wynik )?handicap( (punktowy|meczu))?$/.test(core)) return "handicap";
  if (/^(laczna |calkowita )?(liczba|suma|ilosc) punktow( w meczu)?$/.test(core)) return "total";
  return null;
}

export function readNfl(markets: RawMarket[], match: Pick<NbaMatch, "home_code" | "away_code">, league: League = "nfl"): { prices: NflPrice[]; hints: string[] } {
  const code = (s: string) => { const c = teamCode(s, league); return s === "1" || c === match.home_code ? 0 : s === "2" || c === match.away_code ? 1 : null; };
  type Pair = [Set<number>, Set<number>]; const books = { winner: new Map<number, Pair>(), handicap: new Map<number, Pair>(), total: new Map<number, Pair>() };
  const put = (kind: keyof typeof books, line: number, i: 0 | 1, odds: number | null) => { if (!odds || odds <= 1) return; const p = books[kind].get(line) ?? [new Set<number>(), new Set<number>()] as Pair; books[kind].set(line, p); p[i].add(odds); };
  for (const m of markets) {
    const kind = nflKind(m.name); if (!kind || (kind === "winner" && m.outcomes.length !== 2)) continue;
    for (const o of m.outcomes) {
      const labels = o.labels.filter((v) => v != null && v !== "").map((v) => String(v).trim());
      if (kind === "winner") { const i = labels.map(code).find((v) => v !== null); if (i != null) put(kind, 0, i as 0 | 1, o.odds); continue; }
      if (kind === "handicap") {
        const l = labels.find((x) => x !== "1" && x !== "2" && tail(x) !== null && code(head(x)) !== null); if (!l) continue;
        const i = code(head(l)) as 0 | 1, line = tail(l)!; if (Math.abs(line) < 60) put(kind, (i ? -line : line) + 0, i, o.odds); continue;
      }
      const over = labels.some((x) => /^(powyzej|wiecej|over)\b/.test(norm(x)) || /^\+\s*\d/.test(x)), under = labels.some((x) => /^(ponizej|mniej|under)\b/.test(norm(x)) || /^-\s*\d/.test(x));
      const line = Math.abs(Number(labels.map((x) => tail(x.replace(/\s*punkt.*$/i, ""))).find((v) => v !== null) ?? m.line));
      if (over !== under && (league === "nfl" ? line > 20 && line < 90 : line > 120 && line < 230)) put(kind, line, over ? 0 : 1, o.odds);
    }
  }
  const main = (kind: keyof typeof books) => [...books[kind]].flatMap(([line, [a, b]]) => {
    if (a.size !== 1 || b.size !== 1) return []; // dwie różne ceny tej samej linii
    const x = [...a][0]!, y = [...b][0]!, sum = 1 / x + 1 / y; return sum < 0.97 || sum > 1.2 ? [] : [{ line, x, y, gap: Math.abs(1 / x - 1 / y) }];
  }).sort((p, q) => p.gap - q.gap || p.line - q.line)[0];
  const w = main("winner"), t = main("total"); let h: ReturnType<typeof main> | undefined = main("handicap");
  if (h && h.gap > 0.15) h = undefined;
  // Wyraźny faworyt musi mieć ujemny handicap. Inaczej strony są pomylone.
  if (w && h && Math.abs(1 / w.x - 1 / w.y) > 0.25 && (w.x < w.y) !== h.line < 0) h = undefined;
  const prices: NflPrice[] = [];
  if (w) prices.push({ pick: "home", line: null, price: w.x }, { pick: "away", line: null, price: w.y });
  if (h) prices.push({ pick: "hcp_home", line: h.line, price: h.x }, { pick: "hcp_away", line: -h.line + 0, price: h.y });
  if (t && t.gap <= 0.15) prices.push({ pick: "over", line: t.line, price: t.x }, { pick: "under", line: t.line, price: t.y });
  const hints = prices.length >= 6 ? [] : [...new Set(markets.filter((m) => m.outcomes.length <= 60 && /zwyci|handicap|punkt|^mecz|wynik/i.test(m.name) && !/po[lł]ow|kwart|zdob|zawodnik|,/i.test(m.name))
    .map((m) => m.name + (m.line != null ? " [" + m.line + "]" : "") + ": " + m.outcomes.slice(0, 2).map((o) => o.labels.filter(Boolean).join("/") + "@" + o.odds).join(" | ")))];
  return { prices, hints };
}
