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
export function detailMarkets(frames: Row[], id: string, match: { home: string; away: string }): RawMarket[] {
  const out = new Map<string, RawMarket>();
  for (const frame of frames) {
    const defs = obj(obj(obj(obj(frame.B).S)["1"]).m);
    for (const price of Object.values(obj(frame.P)) as Row[]) {
      if (String(price?.f) !== id) continue;
      for (const [mid, m] of Object.entries(obj(price.m)) as Array<[string, Row]>) for (const [lid, line] of Object.entries(obj(m.l)) as Array<[string, Row]>) {
        out.set(mid + ":" + lid, { name: text(line) || text(m) || text(defs[mid]), line: null, outcomes: Object.entries(obj(line.o)).map(([oid, o]: [string, any]) => {
          const odds = Number(o?.O); return { labels: [text(o) || oid], odds: Number.isFinite(odds) && odds > 1 ? odds : null }; }) });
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
      return new Map(matches.map((m) => { const list = detailMarkets(frames, m.id, m); return [m.id, list.length ? list : new Error("no_market_frame")] as const; }));
    },
  };
}
