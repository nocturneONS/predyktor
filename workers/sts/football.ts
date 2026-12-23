// STS: jedna ramka indeksu z całą ofertą, potem jedno gniazdo na paczkę meczów.
import { leagueCode, type FootballMatch, type RawMarket, type RawMatch } from "../shared/football";
import type { FootballAdapter } from "../shared/football-routes";

type Row = Record<string, any>;
const obj = (v: unknown): Row => v && typeof v === "object" && !Array.isArray(v) ? v as Row : {};
const text = (v: any): string => typeof v === "string" ? v.trim() : String(v?.n ?? v?.name ?? v?.t ?? "").trim();

export function indexMatches(frames: Row[]) {
  const matches: RawMatch[] = []; const seen: string[] = [];
  for (const frame of frames) for (const c of Object.values(obj(obj(obj(obj(frame.B).S)["1"]).C))) for (const t of Object.values(obj(obj(c).T))) {
    const country = text(c); const name = text(t);
    if (leagueCode(country, "1. liga")) seen.push(country + ": " + name);
    if (!leagueCode(country, name)) continue;
    for (const [id, e] of Object.entries(obj((t as Row).FX)) as Array<[string, Row]>) {
      const home = text(e.H ?? e.home); const away = text(e.A ?? e.away);
      if (/^f\d{5,}$/.test(id) && home && away) matches.push({ id, country, tournament: name, start: obj(e.pr).t ?? e.t, home, away });
    }
  }
  return { matches, seen };
}
/** STS podaje numery zamiast nazw wyników: "Mecz" 1/2/3 = gospodarz/remis/gość, "Obie drużyny - strzelą gola" 26/27 = tak/nie, gole "+2.5"/"-2.5". */
export function outcomeLabel(market: string, outcome: string, count: number): string {
  if (market === "Mecz") return count === 3 ? ({ "1": "1", "2": "X", "3": "2" } as Row)[outcome] ?? "?" : "?";
  if (market === "Obie drużyny - strzelą gola") return ({ "26": "Tak", "27": "Nie" } as Row)[outcome] ?? outcome;
  if (market === "Liczba goli") return outcome.replace(/^\+(?=\d)/, "Powyżej ").replace(/^-(?=\d)/, "Poniżej ");
  return outcome;
}
export function detailMarkets(frames: Row[], id: string): RawMarket[] {
  const out = new Map<string, RawMarket>();
  for (const frame of frames) {
    const defs = obj(obj(obj(obj(frame.B).S)["1"]).m);
    for (const price of Object.values(obj(frame.P)) as Row[]) {
      if (String(price?.f) !== id) continue;
      for (const [mid, m] of Object.entries(obj(price.m)) as Array<[string, Row]>) for (const [lid, line] of Object.entries(obj(m.l)) as Array<[string, Row]>) {
        const name = text(line) || text(m) || text(defs[mid]); const rows = Object.entries(obj(line.o));
        out.set(mid + ":" + lid, { name, line: null, outcomes: rows.map(([oid, o]: [string, any]) => {
          const odds = Number(o?.O); return { labels: [outcomeLabel(name, text(o) || oid, rows.length)], odds: Number.isFinite(odds) && odds > 1 ? odds : null }; }) });
      }
    }
  }
  return [...out.values()];
}
export function stsFootball(capture: (subscription: unknown, idleMs?: number) => Promise<{ frames: Row[] }>): FootballAdapter {
  return {
    provider: "sts", role: "predyktor_sts_ingest",
    discover: async () => indexMatches((await capture({ t: 1, u: [{ s: "i_pl", n: 0 }] }, 1200)).frames),
    async markets(matches: FootballMatch[]) {
      const { frames } = await capture({ t: 1, u: matches.map((m) => ({ s: "f_" + m.id + "_pl", n: 0 })) }, 1500);
      return new Map(matches.map((m) => { const list = detailMarkets(frames, m.id); return [m.id, list.length ? list : new Error("no_market_frame")] as const; }));
    },
  };
}
