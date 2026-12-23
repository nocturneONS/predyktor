// NHL: rynki meczu. Zwycięzca liczy dogrywkę i karne; wynik 1X2 to 60 minut; suma goli bywa w obu wersjach, więc trzymamy je osobno.
import { norm, type RawMarket } from "./football";
import { head, tail, teamCode, type NbaMatch } from "./nba";

export type NhlPick = "home" | "away" | "home60" | "draw60" | "away60" | "hcp_home" | "hcp_away" | "over" | "under" | "over60" | "under60";
export type NhlPrice = { pick: NhlPick; line: number | null; price: number };
const without = /wylacz|bez dogrywki|regulaminow|60 min/, withOt = /dogryw|karn/;

export function nhlKind(name: string): { kind: "winner" | "three" | "handicap" | "total"; ot: boolean } | null {
  const full = norm(name), core = norm(name.replace(/\([^)]*\)/g, " ").replace(/\s[+-]?\d+(?:[.,]\d+)?(?=\s|$)/g, "")).replace(/^mecz (?=.)/, "");
  const ot = withOt.test(full) && !without.test(full);
  if (/^zwyciezca( meczu)?$/.test(core)) return { kind: "winner", ot: true };
  if (/^(mecz|wynik meczu|rezultat( meczu)?|1x2|wynik koncowy)$/.test(core) && !ot) return { kind: "three", ot: false };
  if (/^(wynik )?handicap( (bramkowy|golowy|punktowy|w golach|meczu))?$/.test(core)) return { kind: "handicap", ot };
  if (/^(laczna |calkowita )?(liczba|suma|ilosc) (goli|bramek)( w meczu)?$/.test(core)) return { kind: "total", ot };
  return null;
}

export function readNhl(markets: RawMarket[], match: Pick<NbaMatch, "home_code" | "away_code">): { prices: NhlPrice[]; hints: string[] } {
  const code = (s: string) => { const c = teamCode(s, "nhl"); return s === "1" || c === match.home_code ? 0 : s === "2" || c === match.away_code ? 1 : null; };
  const found = new Map<string, Set<number>>(); const add = (key: string, odds: number | null) => { if (odds && odds > 1) found.set(key, (found.get(key) ?? new Set()).add(odds)); };
  for (const m of markets) {
    const k = nhlKind(m.name); if (!k) continue;
    if (k.kind === "winner" && m.outcomes.length !== 2) continue;
    if (k.kind === "three" && m.outcomes.length !== 3) continue;
    for (const o of m.outcomes) {
      const labels = o.labels.filter((v) => v != null && v !== "").map((v) => String(v).trim());
      const side = labels.map(code).find((v) => v !== null) ?? null;
      if (k.kind === "winner") { if (side !== null) add(side ? "away" : "home", o.odds); }
      else if (k.kind === "three") { if (labels.some((l) => ["x", "0", "remis"].includes(norm(l)))) add("draw60", o.odds); else if (side !== null) add(side ? "away60" : "home60", o.odds); }
      else if (k.kind === "handicap") {
        // Przy 1,5 gola dogrywka nic nie zmienia (kończy się jednym golem), więc obie wersje rynku znaczą to samo.
        const l = labels.find((x) => x !== "1" && x !== "2" && tail(x) !== null && code(head(x)) !== null); if (!l || Math.abs(tail(l)!) !== 1.5) continue;
        const i = code(head(l))!, line = i ? -tail(l)! : tail(l)!; add(`h|${line}|${i}|${k.ot}`, o.odds);
      } else {
        const over = labels.some((x) => /^(powyzej|wiecej|over)\b/.test(norm(x)) || /^\+\s*\d/.test(x)), under = labels.some((x) => /^(ponizej|mniej|under)\b/.test(norm(x)) || /^-\s*\d/.test(x));
        const line = Math.abs(Number(labels.map((x) => tail(x.replace(/\s*(gol|bram).*$/i, ""))).find((v) => v !== null) ?? m.line));
        if (over !== under && line > 3 && line < 10 && line % 1 === 0.5) add(`t|${line}|${over ? 0 : 1}|${k.ot}`, o.odds);
      }
    }
  }
  const one = (key: string) => { const s = found.get(key); return s?.size === 1 ? [...s][0]! : null; };
  const sane = (xs: Array<number | null>, max: number) => { if (!xs.every((x) => x)) return false; const s = xs.reduce<number>((a, x) => a + 1 / x!, 0); return s > 0.97 && s < max; };
  const prices: NhlPrice[] = [];
  const h = one("home"), a = one("away"); if (sane([h, a], 1.2)) prices.push({ pick: "home", line: null, price: h! }, { pick: "away", line: null, price: a! });
  const three = ["home60", "draw60", "away60"] as const; const t = three.map(one); if (sane(t, 1.25)) three.forEach((pick, i) => prices.push({ pick, line: null, price: t[i]! }));
  const best = (prefix: "h" | "t", lines: number[], ot: boolean) => lines.map((line) => ({ line, x: one(`${prefix}|${line}|0|${ot}`), y: one(`${prefix}|${line}|1|${ot}`) }))
    .filter((q) => sane([q.x, q.y], 1.2)).sort((p, q) => Math.abs(1 / p.x! - 1 / p.y!) - Math.abs(1 / q.x! - 1 / q.y!))[0];
  const hc = best("h", [-1.5, 1.5], true) ?? best("h", [-1.5, 1.5], false);
  // Kontrola sensu: −1,5 musi mieć kurs wyższy niż sama wygrana. Inaczej strony są pomylone.
  if (hc && !(h && a && ((hc.line < 0 ? hc.x! <= h : hc.y! <= a)))) prices.push({ pick: "hcp_home", line: hc.line, price: hc.x! }, { pick: "hcp_away", line: -hc.line, price: hc.y! });
  const lines = [3.5, 4.5, 5.5, 6.5, 7.5, 8.5, 9.5];
  for (const [ot, o, u] of [[true, "over", "under"], [false, "over60", "under60"]] as const) { const b = best("t", lines, ot); if (b) prices.push({ pick: o, line: b.line, price: b.x! }, { pick: u, line: b.line, price: b.y! }); }
  const hints = prices.length >= 9 ? [] : [...new Set(markets.filter((m) => m.outcomes.length <= 60 && /zwyci|handicap|gol|bram|^mecz|wynik/i.test(m.name) && !/tercj|po[lł]ow|zawodnik|dok[lł]adn|r[oó][zż]nica|,/i.test(m.name))
    .map((m) => m.name + (m.line != null ? " [" + m.line + "]" : "") + ": " + m.outcomes.slice(0, 2).map((o) => o.labels.filter(Boolean).join("/") + "@" + o.odds).join(" | ")))];
  return { prices, hints };
}
