// STS: NBA z tej samej ramki indeksu (sport 2) i tych samych gniazd co piłka.
import type { RawMatch } from "../shared/football";
import { isLeague, type League } from "../shared/nba";
import type { NbaAdapter } from "../shared/nba-routes";
import { detailMarkets } from "./football";

type Row = Record<string, any>;
const SPORT: Record<League, string> = { nba: "2", nhl: "6", nfl: "11", euroleague: "2" };
const obj = (v: unknown): Row => v && typeof v === "object" && !Array.isArray(v) ? v as Row : {};
const text = (v: any): string => typeof v === "string" ? v.trim() : String(v?.n ?? v?.name ?? v?.t ?? "").trim();
const sport = (frame: Row, league: League): Row => obj(obj(obj(frame.B).S)[SPORT[league]]);

export function indexNba(frames: Row[], league: League = "nba") {
  const matches: RawMatch[] = []; const seen: string[] = [];
  for (const frame of frames) for (const c of Object.values(obj(sport(frame, league).C))) for (const t of Object.values(obj(obj(c).T))) {
    if (/nba|nhl|nfl|euroli|eurole/i.test(text(t))) seen.push(text(c) + ": " + text(t));
    if (!isLeague(text(t), league)) continue;
    for (const [id, e] of Object.entries(obj((t as Row).FX)) as Array<[string, Row]>) if (/^f\d{5,}$/.test(id)) matches.push({ id, country: text(c), tournament: text(t), start: obj(e.pr).t ?? e.t, home: text(e.H ?? e.home), away: text(e.A ?? e.away) });
  }
  return { matches, seen };
}
/** Nazwy rynków koszykówki leżą pod sportem 2; "Zwycięzca meczu" ma numery 4 = gospodarz, 5 = gość. */
export const nbaMarkets = (frames: Row[], id: string, league: League = "nba") => detailMarkets(frames.map((f) => ({ ...f, B: { S: { "1": { m: sport(f, league).m } } } })), id)
  // "1. kwarta" ma numery 1 = gospodarz, 2 = remis, 3 = gość.
  .map((m) => m.name.trim() === "1. kwarta" && m.outcomes.length === 3 ? { ...m, outcomes: m.outcomes.map((o) => ({ ...o, labels: [({ "1": "1", "2": "X", "3": "2" } as Row)[String(o.labels[0])] ?? "?"] })) } : m.name !== "Zwycięzca meczu" ? m : { ...m, outcomes: m.outcomes.map((o) => ({ ...o, labels: [({ "4": "1", "5": "2" } as Row)[String(o.labels[0])] ?? "?"] })) });

export function stsNba(capture: (subscription: unknown, idleMs?: number) => Promise<{ frames: Row[] }>, league: League): NbaAdapter {
  return {
    provider: "sts", role: "predyktor_sts_ingest",
    discover: async () => indexNba((await capture({ t: 1, u: [{ s: "i_pl", n: 0 }] }, 1200)).frames, league),
    async markets(matches) {
      const { frames } = await capture({ t: 1, u: matches.map((m) => ({ s: "f_" + m.id + "_pl", n: 0 })) }, 1500);
      return new Map(matches.map((m) => { const list = nbaMarkets(frames, m.id, league); return [m.id, list.length ? list : new Error("no_market_frame")] as const; }));
    },
  };
}
