// Tenis: nazwy i numery rynków francuskich firm na wspólne (patrz shared/tennis-book.ts). Rynki setów, gemów gracza i zakłady łączone odpadają.
import { norm, type RawMarket } from "../shared/football";
import { TENNIS, type TennisMatch } from "../shared/tennis-book";
import { betclicLabel } from "./betclic-label";
import type { UnibetMarket } from "./unibet-page";
import { special, type WinamaxState } from "./winamax-page";

type Out = RawMarket["outcomes"][number];
const DIR: Record<string, string> = { over: "Powyżej", under: "Poniżej" };
const names = (m: Pick<TennisMatch, "home" | "away">) => (v: string) => { const n = norm(v); return n === norm(m.home) ? "1" : n === norm(m.away) ? "2" : null; };
const score = (v: string) => /^(\d) ?[-:] ?(\d)$/.exec(v.trim())?.slice(1, 3).join(":") ?? null;
const line = (v: string) => Number(v.replace(",", "."));
const market = (name: string, outcomes: Out[]): RawMarket[] => (outcomes.length ? [{ name, outcomes }] : []);

export function winamaxTennisMarkets(s: WinamaxState, matchId: string): RawMarket[] {
  return Object.values(s.bets).flatMap((b): RawMarket[] => {
    if (!b || String(b.matchId) !== matchId) return [];
    const outs = b.outcomes.map((id) => ({ ...(s.outcomes[id] ?? { label: "", code: "", available: false }), price: s.odds[id] ?? null })), odds = (o: (typeof outs)[number]) => (b.available && o.available ? o.price : null), total = special(b, "total"), hcp = special(b, "hcp");
    if (b.marketId === 186) return market(TENNIS.winner, outs.map((o) => ({ labels: [o.code], odds: odds(o) })));
    if ((b.marketId === 189 || b.marketId === 314) && total !== null) return market(b.marketId === 189 ? TENNIS.games : TENNIS.sets, outs.flatMap((o) => (DIR[o.code] ? [{ labels: [DIR[o.code]!], line: total, odds: odds(o) }] : [])));
    // hcp to linia pierwszego gracza; drugi ma tę samą z przeciwnym znakiem.
    if (b.marketId === 188 && hcp !== null) return market(TENNIS.hcp, outs.flatMap((o) => { const x = /([+-]\d+(?:[.,]\d+)?)$/.exec(o.label)?.[1]; return x && Math.abs(line(x)) === Math.abs(hcp) ? [{ labels: [line(x) === hcp ? "1" : "2"], line: line(x), odds: odds(o) }] : []; }));
    if (b.marketId === 199) return market(TENNIS.score, outs.flatMap((o) => { const r = score(o.code); return r ? [{ labels: [r], odds: odds(o) }] : []; }));
    return [];
  });
}
export function betclicTennisMarkets(rows: RawMarket[], m: Pick<TennisMatch, "home" | "away">): RawMarket[] {
  const side = names(m);
  return rows.flatMap((r): RawMarket[] => {
    const n = norm(r.name), outs = r.outcomes.map((o) => ({ text: String(o.labels[0] ?? "").trim(), odds: o.odds }));
    const sums = (name: string) => market(name, outs.flatMap((o) => { const x = /^([+-]) de (\d+(?:,\d+)?)$/.exec(o.text); return x ? [{ labels: [x[1] === "+" ? "Powyżej" : "Poniżej"], line: line(x[2]!), odds: o.odds }] : []; }));
    if (n === "vainqueur du match") return market(TENNIS.winner, outs.flatMap((o) => { const s = side(o.text); return s ? [{ labels: [s], odds: o.odds }] : []; }));
    if (n === "nombre total de jeux") return sums(TENNIS.games); if (n === "nombre de sets") return sums(TENNIS.sets);
    if (n === "score final sets") return market(TENNIS.score, outs.flatMap((o) => { const x = score(o.text); return x ? [{ labels: [x], odds: o.odds }] : []; }));
    if (n === "ecart de sets") return market(TENNIS.hcp, outs.flatMap((o) => { const x = /^(.*) \(([+-]\d+\.5)\)$/.exec(betclicLabel(o.text.replace(/perd de (\d) exactement$/, "perd de $1 ou -"))), s = x && side(x[1]!); return s ? [{ labels: [s], line: Number(x![2]), odds: o.odds }] : []; }));
    return [];
  });
}
export function unibetTennisMarkets(rows: UnibetMarket[], m: Pick<TennisMatch, "home" | "away">): RawMarket[] {
  const side = names(m), price = (v: string | null) => (v ? line(v) || null : null);
  return rows.flatMap((r): RawMarket[] => {
    // Gemy i różnica setów bywają bez podpisu; rynki pojedynczego seta są zawsze podpisane (25.12.2026).
    const n = norm(r.name); if (norm(r.period) !== "match" && !(r.period === "" && /^(plus moins jeux|ecart de sets)$/.test(n))) return [];
    if (n === "face a face") return market(TENNIS.winner, r.outcomes.flatMap((o) => { const s = side(o.label); return s ? [{ labels: [s], odds: price(o.odds) }] : []; }));
    if (n === "plus moins jeux") return market(TENNIS.games, r.outcomes.flatMap((o) => { const x = /^(Plus|Moins) (\d+[.,]\d+)$/.exec(o.label); return x ? [{ labels: [x[1] === "Plus" ? "Powyżej" : "Poniżej"], line: line(x[2]!), odds: price(o.odds) }] : []; }));
    // „2 sets” i „3 sets” to mniej i więcej niż 2,5; w meczu do trzech wygranych są trzy wyniki, więc pary nie ma.
    if (n === "nombre de sets dans le match" && r.outcomes.length === 2) return market(TENNIS.sets, r.outcomes.flatMap((o) => (/^[23] sets$/.test(o.label) ? [{ labels: [o.label.startsWith("3") ? "Powyżej" : "Poniżej"], line: 2.5, odds: price(o.odds) }] : [])));
    if (n === "score exact") return market(TENNIS.score, r.outcomes.flatMap((o) => { const x = score(o.label); return x ? [{ labels: [x], odds: price(o.odds) }] : []; }));
    if (n === "ecart de sets") return market(TENNIS.hcp, r.outcomes.flatMap((o) => { const x = /^(.*?) \[([+-]\d+,5)\]$/.exec(o.label), s = x && side(x[1]!); return s ? [{ labels: [s], line: line(x![2]!), odds: price(o.odds) }] : []; }));
    return [];
  });
}
