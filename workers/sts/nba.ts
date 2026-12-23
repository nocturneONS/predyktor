import type { RawMatch } from "../shared/football";
import type { NbaAdapter } from "../shared/nba-routes";
import { norm } from "../shared/football";
import { detailMarkets } from "./football";
type Row = Record<string, any>;
const obj = (v: unknown): Row => v && typeof v === "object" && !Array.isArray(v) ? v as Row : {};
const text = (v: any): string => typeof v === "string" ? v.trim() : String(v?.n ?? v?.name ?? v?.t ?? "").trim();
export function stsNba(capture: (subscription: unknown, idleMs?: number) => Promise<{ frames: Row[] }>): NbaAdapter {
  return { provider: "sts", role: "predyktor_sts_ingest",
    async discover() {
      const matches: RawMatch[] = []; const seen: string[] = [];
      for (const frame of (await capture({ t: 1, u: [{ s: "i_pl", n: 0 }] }, 1200)).frames) for (const [sid, s] of Object.entries(obj(obj(frame.B).S))) {
        seen.push("S" + sid + "=" + text(s) + " " + Object.keys(obj(s)).join(","));
        for (const c of Object.values(obj(obj(s).C))) for (const t of Object.values(obj(obj(c).T))) {
          if (!/nba/.test(norm(text(t)))) continue;
          seen.push(sid + " / " + text(c) + " / " + text(t));
          for (const [id, e] of Object.entries(obj((t as Row).FX)) as Array<[string, Row]>) matches.push({ id, country: text(c), tournament: text(t), start: obj(e.pr).t ?? e.t, home: text(e.H ?? e.home), away: text(e.A ?? e.away) });
        }
      }
      return { matches, seen };
    },
    async markets(list) { const { frames } = await capture({ t: 1, u: list.map((m) => ({ s: "f_" + m.id + "_pl", n: 0 })) }, 1500); 
      const sample = frames.flatMap((f) => Object.values(obj(obj(f.B).S)).flatMap((s: any) => Object.entries(obj(s.m)).slice(0, 80).map(([k, v]) => k + "=" + text(v))));
      return new Map(list.map((m) => { const r = detailMarketsAny(frames, m.id); return [m.id, [...r, { name: "DEFS " + sample.join(" ; ").slice(0, 5000), outcomes: [] }]] as const; })); } };
}
function detailMarketsAny(frames: Row[], id: string) {
  // detailMarkets czyta definicje sportu 1; dla innych sportów podstawiamy właściwe.
  return detailMarkets(frames.map((f) => ({ ...f, B: { S: { "1": { m: Object.assign({}, ...Object.values(obj(obj(f.B).S)).map((s: any) => obj(s?.m))) } } } })), id);
}
