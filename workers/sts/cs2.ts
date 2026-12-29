// STS: CS2 z tej samej ramki indeksu; dyscyplina, kategoria albo turniej ma w nazwie Counter-Strike lub CS2.
import type { RawMatch } from "../shared/football";
import { isCs2 } from "../shared/cs2";
import type { Cs2Adapter } from "../shared/cs2-routes";
import { detailMarkets } from "./football";

type Row = Record<string, any>;
const obj = (v: unknown): Row => v && typeof v === "object" && !Array.isArray(v) ? v as Row : {};
const text = (v: any): string => typeof v === "string" ? v.trim() : String(v?.n ?? v?.name ?? v?.t ?? "").trim();
export function indexCs2(frames: Row[]) {
  const matches: RawMatch[] = []; const seen: string[] = [];
  for (const frame of frames) for (const [sid, s] of Object.entries(obj(obj(frame.B).S)) as Array<[string, Row]>) {
    const sport = text(s); seen.push(sid + "=" + sport);
    for (const c of Object.values(obj(s.C)) as Row[]) for (const t of Object.values(obj(c.T)) as Row[]) {
      const path = [sport, text(c), text(t)].join(" / "); if (!isCs2(path)) continue; seen.push(path);
      for (const [id, e] of Object.entries(obj(t.FX)) as Array<[string, Row]>) if (/^f\d{5,}$/.test(id)) matches.push({ id, country: sport + " " + text(c), tournament: path, start: obj(e.pr).t ?? e.t, home: text(e.H ?? e.home), away: text(e.A ?? e.away) });
    }
  }
  return { matches, seen };
}
/** Definicje rynków leżą pod numerem dyscypliny; w ramce meczu jest tylko jego dyscyplina. */
export const cs2Markets = (frames: Row[], id: string) => detailMarkets(frames.map((f) => ({ ...f, B: { S: { "1": { m: Object.assign({}, ...Object.values(obj(obj(f.B).S)).map((s) => obj((s as Row).m))) } } } })), id)
  .map((m) => !/^zwyci[eę]zca/i.test(m.name) ? m : { ...m, outcomes: m.outcomes.map((o) => ({ ...o, labels: [({ "4": "1", "5": "2" } as Row)[String(o.labels[0])] ?? o.labels[0]] })) });
export function stsCs2(capture: (subscription: unknown, idleMs?: number) => Promise<{ frames: Row[] }>): Cs2Adapter {
  return {
    provider: "sts", role: "predyktor_sts_ingest",
    discover: async () => indexCs2((await capture({ t: 1, u: [{ s: "i_pl", n: 0 }] }, 1200)).frames),
    async markets(matches) {
      const { frames } = await capture({ t: 1, u: matches.map((m) => ({ s: "f_" + m.id + "_pl", n: 0 })) }, 1500);
      return new Map(matches.map((m) => { const list = cs2Markets(frames, m.id); return [m.id, list.length ? list : new Error("no_market_frame")] as const; }));
    },
  };
}
