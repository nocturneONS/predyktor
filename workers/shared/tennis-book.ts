// Tenis bukmacherów spoza Polski: zwycięzca, liczba gemów, liczba setów, handicap ±1,5 seta i dokładny wynik. Adapter podaje rynki już nazwane jak niżej.
import { norm, type RawMarket, type RawMatch } from "./football";

export const TENNIS_BATCH = 5, TENNIS_HORIZON = 8 * 86400e3;
export const TENNIS = { winner: "tenis: zwycięzca", games: "tenis: gemy", sets: "tenis: sety", score: "tenis: wynik", hcp: "tenis: handicap setów" } as const;
export type TennisPrice = { pick: string; line: number | null; price: number };
export type TennisMatch = { id: string; start: string; home: string; away: string; tournament: string };

/** Turnieje jak w polskiej ofercie: ATP, WTA, Challenger, wielkoszlemowe i United Cup. Bez ITF, UTR, debli i juniorów. */
export const isTour = (v: unknown) => { const n = norm(v); return !/(^| )(itf|utr|double|doubles|juniors?|boys|girls|legends|exhibition|simulated|virtuel|[mw](15|25|35|50|75|100)|wd|md)( |$)/.test(n) && /(^| )(atp|wta|challenger|open|wimbledon|roland garros|united cup|masters|finals|grand slam|grand chelem)( |$)/.test(n); };
const COUNTRIES = new Set([...["fr", "en", "de", "es"].flatMap((l) => { const d = new Intl.DisplayNames([l], { type: "region" }); return "ar au at be br bg ca cl cn hr cz dk fi fr de gb gr hu it jp kz nl no pl pt ro rs sk es se ch tw ua us be dz ge in mc kz".split(" ").map((c) => norm(d.of(c.toUpperCase())).replace(/ /g, "")); }), "grandebretagne", "greatbritain", "usa", "rtcheque", "republiquetcheque", "czechrepublic"]);
/** Mecz drużynowy (Polska – Szwajcaria) i debel to nie mecz singlowy. */
const player = (v: string) => { const n = norm(v).replace(/ /g, ""); return n.length > 2 && !/[/&+]/.test(v) && !COUNTRIES.has(n); };

export function tennisMatch(raw: RawMatch, now: number): TennisMatch | null {
  const text = String(raw.start ?? "").trim(), home = String(raw.home ?? "").trim(), away = String(raw.away ?? "").trim(), tournament = [raw.country, raw.tournament].filter(Boolean).join(" ").trim().slice(0, 160);
  const start = /^\d{10,13}$/.test(text) ? Number(text) * (text.length === 10 ? 1000 : 1) : Date.parse(/(Z|[+-]\d\d:?\d\d)$/i.test(text) ? text : text.replace(" ", "T") + "Z");
  if (!raw.id || !/^[\w:.-]+$/.test(raw.id) || !isTour(tournament) || !player(home) || !player(away) || norm(home) === norm(away) || home.length > 80 || away.length > 80 || !(start > now && start <= now + TENNIS_HORIZON)) return null;
  return { id: String(raw.id), start: new Date(start).toISOString(), home, away, tournament };
}
export function validTennisRefs(value: unknown): TennisMatch[] {
  if (!Array.isArray(value) || !value.length || value.length > TENNIS_BATCH) throw new Error("matches must contain 1 to " + TENNIS_BATCH + " references");
  return value.map((m, i) => {
    const ok = (k: string, max: number) => typeof m?.[k] === "string" && m[k].trim().length > 0 && m[k].length <= max;
    if (!ok("id", 60) || !ok("home", 80) || !ok("away", 80) || !ok("tournament", 160) || !/^[\w:.-]+$/.test(m.id) || !(Date.parse(m.start) > 0)) throw new Error("invalid_match_reference at index " + i);
    return { id: m.id, start: m.start, home: m.home, away: m.away, tournament: m.tournament };
  });
}
/** Etykiety: „1”/„2” dla graczy, „Powyżej”/„Poniżej” z linią w polu line, wynik „2:0”. Zapisujemy tylko pełne pary o sensownej marży. */
export function readTennis(markets: RawMarket[]): { prices: TennisPrice[]; hints: string[] } {
  const found = new Map<string, Set<number>>(), add = (k: string, odds: number | null) => { if (odds && odds > 1) found.set(k, (found.get(k) ?? new Set()).add(odds)); };
  const one = (k: string) => { const s = found.get(k); return s?.size === 1 ? [...s][0]! : null; };
  for (const m of markets) for (const o of m.outcomes) {
    const l = String(o.labels[0] ?? "").trim(), line = o.line == null ? null : Number(o.line), side = l === "1" ? 0 : l === "2" ? 1 : null, dir = l === "Powyżej" ? 0 : l === "Poniżej" ? 1 : null;
    if (m.name === TENNIS.winner && side !== null) add("w|0|" + side, o.odds);
    else if (m.name === TENNIS.games && dir !== null && line && line % 1 === 0.5 && line > 11 && line < 66) add(`g|${line}|${dir}`, o.odds);
    else if (m.name === TENNIS.sets && dir !== null && line && [2.5, 3.5, 4.5].includes(line)) add(`s|${line}|${dir}`, o.odds);
    else if (m.name === TENNIS.hcp && side !== null && line !== null && Math.abs(line) === 1.5) add(`h|${side ? -line : line}|${side}`, o.odds);
    else if (m.name === TENNIS.score && /^([23]:[012]|[012]:[23])$/.test(l)) add("c|" + l, o.odds);
  }
  const prices: TennisPrice[] = [];
  const pair = (kind: string, line: number, a: string, b: string, max = 1.3) => {
    const x = one(`${kind}|${line}|0`), y = one(`${kind}|${line}|1`); if (!x || !y) return; const sum = 1 / x + 1 / y; if (sum < 0.97 || sum > max) return;
    prices.push({ pick: a, line: line || null, price: x }, { pick: b, line: kind === "h" ? -line : line || null, price: y });
  };
  const lines = (kind: string) => [...new Set([...found.keys()].filter((k) => k.startsWith(kind + "|")).map((k) => Number(k.split("|")[1])))].sort((a, b) => a - b);
  pair("w", 0, "home", "away"); for (const l of lines("g")) pair("g", l, "games_over", "games_under"); for (const l of lines("s")) pair("s", l, "sets_over", "sets_under"); for (const l of lines("h")) pair("h", l, "sets_hcp_home", "sets_hcp_away");
  // Dokładny wynik tylko w komplecie (4 wyniki do dwóch wygranych, 6 do trzech): inaczej nie wiemy, czego brakuje.
  const scores = [...found.keys()].filter((k) => k.startsWith("c|")).flatMap((k) => { const p = one(k); return p ? [{ s: k.slice(2), p }] : []; }), sum = scores.reduce((n, x) => n + 1 / x.p, 0), best = scores.some((x) => x.s.includes("3")) ? 6 : 4;
  if (scores.length === best && sum > 0.97 && sum < 1.6) for (const x of scores) prices.push({ pick: "score_" + x.s.replace(":", "_"), line: null, price: x.p });
  const hints = prices.some((p) => p.pick === "home") ? [] : [...new Set(markets.slice(0, 40).map((m) => m.name + ": " + m.outcomes.slice(0, 3).map((o) => o.labels.filter(Boolean).join("/") + "@" + o.odds).join(" | ")))];
  return { prices, hints };
}
