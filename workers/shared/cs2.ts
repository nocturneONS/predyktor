// CS2 (Counter-Strike) we wspólnym mechanizmie kursów: rozpoznanie gry, rynków i drużyn. Czego nie rozpoznamy jednoznacznie, tego nie zapisujemy.
import { norm, type RawMarket, type RawMatch } from "./football";

export const CS2_BATCH = 5;
export const CS2_HORIZON = 7 * 86400e3;
export type Cs2Pick = "home" | "away" | "hcp_home" | "hcp_away" | "over" | "under";
export type Cs2Price = { pick: Cs2Pick; line: number | null; price: number };
export type Cs2Match = { id: string; start: string; home: string; away: string; tournament: string };

/** Ta sama gra ma u bukmacherów różne nazwy: CS2, CS 2, CS:GO, Counter-Strike, Counter Strike 2. */
export const isCs2 = (name: unknown) => /(^| )(cs ?2|cs ?go|counter ?strike)( |$)/.test(norm(name));
const clean = (v: unknown) => String(v ?? "").replace(/\((cs ?2|cs:? ?go|counter-?strike[^)]*|esports?|bo ?\d)\)/gi, " ").replace(/\s+/g, " ").trim();

export function cs2Match(raw: RawMatch, now: number): Cs2Match | null {
  const text = String(raw.start ?? "").trim();
  const start = raw.start instanceof Date ? raw.start.getTime() : /^\d{10,13}$/.test(text) ? Number(text) * (text.length === 10 ? 1000 : 1) : Date.parse(/(Z|[+-]\d\d:?\d\d)$/i.test(text) ? text : text.replace(" ", "T") + "Z");
  const home = clean(raw.home), away = clean(raw.away);
  // Pojedynki jeden na jednego (1x1, H2H) to nie mecze drużyn.
  if (!isCs2(raw.country + " " + raw.tournament) || /(^| )(1 ?x ?1|1 ?v ?1|h2h)( |$)/.test(norm(raw.tournament)) || !/^[\w:.-]+$/.test(raw.id) || !(start > now && start <= now + CS2_HORIZON) || !home || !away || norm(home) === norm(away) || home.length > 80 || away.length > 80) return null;
  return { id: raw.id, start: new Date(start).toISOString(), home, away, tournament: String(raw.tournament).trim().slice(0, 160) };
}
export function validCs2Refs(value: unknown): Cs2Match[] {
  if (!Array.isArray(value) || !value.length || value.length > CS2_BATCH) throw new Error("matches must contain 1 to " + CS2_BATCH + " references");
  return value.map((m, i) => {
    const ok = (k: string, max: number) => typeof m?.[k] === "string" && m[k].trim().length > 0 && m[k].length <= max;
    if (!ok("id", 60) || !ok("home", 80) || !ok("away", 80) || !ok("tournament", 160) || !/^[\w:.-]+$/.test(m.id) || !(Date.parse(m.start) > 0)) throw new Error("invalid_match_reference at index " + i);
    return { id: m.id, start: m.start, home: m.home, away: m.away, tournament: m.tournament };
  });
}

const NUMBER = /[+-]?\d+(?:[.,]\d+)?/;
const tail = (s: string): number | null => { const m = new RegExp("(?:^|[\\s(])(" + NUMBER.source + ")\\s*\\)?\\s*$").exec(s.replace(/\s*map[ayię]?\.?\s*$/i, "")); return m ? Number(m[1]!.replace(",", ".")) : null; };
const head = (s: string) => s.replace(/\s*map[ayię]?\.?\s*$/i, "").replace(new RegExp("[\\s(]*" + NUMBER.source + "\\s*\\)?\\s*$"), "").trim();
export function cs2Kind(name: string): "winner" | "handicap" | "total" | null {
  const full = norm(name); if (/(^| )(mapa|mapie|mapy \d|rund|runda|rundy|pistol|gracz|zabojstw|dokladn|polow)/.test(full.replace(/(liczba|suma|ilosc) map( |$)/, ""))) return null;
  const core = norm(name.replace(/\([^)]*\)/g, " ").replace(/\s[+-]?\d+(?:[.,]\d+)?(?=\s|$)/g, "")).replace(/^mecz (?=.)/, "");
  if (/^(zwyciezca( meczu| spotkania)?|mecz|wygrana( meczu)?|wynik( meczu)?|kto wygra( mecz)?)$/.test(core)) return "winner";
  if (/^(wynik )?handicap( (map|mapy|mapowy|w mapach|na mapy|meczu))?$|^mapy handicap$/.test(core)) return "handicap";
  if (/^(laczna |calkowita )?(liczba|suma|ilosc) map( w meczu)?$|^mapy( suma)?( powyzej ponizej)?$/.test(core)) return "total";
  return null;
}
/** Zwycięzca, handicap ±1,5 mapy i liczba map; tylko pary kursów o sensownej marży. */
export function readCs2(markets: RawMarket[], match: Pick<Cs2Match, "home" | "away">): { prices: Cs2Price[]; hints: string[] } {
  const h = norm(match.home), a = norm(match.away), side = (s: string) => { const n = norm(clean(s)); return n === "1" || n === h ? 0 : n === "2" || n === a ? 1 : null; };
  const found = new Map<string, Set<number>>(); const add = (k: string, odds: number | null) => { if (odds && odds > 1) found.set(k, (found.get(k) ?? new Set()).add(odds)); };
  for (const m of markets) {
    const kind = cs2Kind(m.name); if (!kind || (kind === "winner" && m.outcomes.length !== 2)) continue;  // trzy wyniki = mecz na dwie mapy z remisem
    for (const o of m.outcomes) {
      const labels = o.labels.filter((v) => v != null && v !== "").map((v) => String(v).trim());
      if (kind === "winner") { const s = labels.map(side).find((v) => v !== null); if (s != null) add("w|" + s, o.odds); continue; }
      if (kind === "handicap") {
        const l = labels.find((x) => tail(x) !== null && side(head(x)) !== null); let s = l ? side(head(l)) : labels.map(side).find((v) => v !== null) ?? null, line = l ? tail(l) : null;
        if (s === null || line === null || Math.abs(line) !== 1.5) continue;
        add(`h|${s ? -line : line}|${s}`, o.odds); continue;
      }
      const over = labels.some((x) => /^(powyzej|wiecej|over)\b/.test(norm(x)) || /^\+\s*\d/.test(x)), under = labels.some((x) => /^(ponizej|mniej|under)\b/.test(norm(x)) || /^-\s*\d/.test(x));
      const line = Math.abs(Number(labels.map(tail).find((v) => v !== null) ?? o.line ?? m.line));
      if (over !== under && [2.5, 3.5, 4.5].includes(line)) add(`t|${line}|${over ? 0 : 1}`, o.odds);
    }
  }
  const one = (k: string) => { const s = found.get(k); return s?.size === 1 ? [...s][0]! : null; };
  const pair = (k: string) => { const x = one(k + "|0"), y = one(k + "|1"); if (!x || !y) return null; const sum = 1 / x + 1 / y; return sum > 0.97 && sum < 1.25 ? [x, y] as const : null; };
  const prices: Cs2Price[] = []; const w = pair("w");
  if (w) prices.push({ pick: "home", line: null, price: w[0] }, { pick: "away", line: null, price: w[1] });
  for (const l of [-1.5, 1.5]) { const p = pair("h|" + l); if (p && !(w && (l < 0 ? p[0] <= w[0] : p[1] <= w[1]))) prices.push({ pick: "hcp_home", line: l, price: p[0] }, { pick: "hcp_away", line: -l, price: p[1] }); }
  for (const l of [2.5, 3.5, 4.5]) { const p = pair("t|" + l); if (p) prices.push({ pick: "over", line: l, price: p[0] }, { pick: "under", line: l, price: p[1] }); }
  const hints = w ? [] : [...new Set(markets.slice(0, 40).map((m) => m.name + (m.line != null ? " [" + m.line + "]" : "") + ": " + m.outcomes.slice(0, 3).map((o) => o.labels.filter(Boolean).join("/") + "@" + o.odds).join(" | ")))];
  return { prices, hints };
}

// ---------- ten sam mecz u bukmacherów i w PandaScore ----------
const ALIAS: Record<string, string> = { navi: "natus vincere", nip: "ninjas in pyjamas", vp: "virtus pro", "virtus pro": "virtus pro", mibr: "mibr", tl: "liquid", g2: "g2", "the mongolz": "mongolz", bc: "betclic apogee" };
export const teamKey = (v: unknown) => { const n = norm(clean(v)).replace(/(^| )(team|esports?|e sports?|gaming|clan|club|gg|cs2|csgo|the)(?= |$)/g, " ").replace(/\s+/g, " ").trim() || norm(v); return (ALIAS[norm(v)] ?? ALIAS[n] ?? n).replace(/ /g, ""); };
type Named = { home: string; away: string; start: string };
/** Zwraca, czy to ten sam mecz i czy gospodarz z gościem są zamienieni. Obie drużyny zgodne: do 12 h różnicy; jedna zgodna: start w odstępie do 20 minut. */
export function sameMatch(x: Named, y: Named): { swap: boolean } | null {
  const [a, b] = [teamKey(x.home), teamKey(x.away)], [c, d] = [teamKey(y.home), teamKey(y.away)], gap = Math.abs(Date.parse(x.start) - Date.parse(y.start));
  if (a === c && b === d) return gap < 12 * 3600e3 ? { swap: false } : null;
  if (a === d && b === c) return gap < 12 * 3600e3 ? { swap: true } : null;
  if (gap > 20 * 60e3) return null;
  const straight = Number(a === c) + Number(b === d), crossed = Number(a === d) + Number(b === c);
  return straight === 1 && !crossed ? { swap: false } : crossed === 1 && !straight ? { swap: true } : null;
}
