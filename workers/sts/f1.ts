// STS: Formuła 1 to sport 16. Wydarzenie ma tylko nazwę („2027”), a rodzaj zakładu widać po turnieju i nazwie rynku.
import type { F1Adapter } from "../shared/f1-routes";
import type { RawF1Event } from "../shared/f1";
import { detailMarkets } from "./football";
type Row = Record<string, any>;
const SPORT = "16";
const obj = (v: unknown): Row => v && typeof v === "object" && !Array.isArray(v) ? v as Row : {};
const text = (v: any): string => typeof v === "string" ? v.trim() : String(v?.n ?? v?.name ?? v?.t ?? "").trim();
export function indexF1(frames: Row[]): { events: RawF1Event[]; seen: string[] } {
  const events: RawF1Event[] = [], seen: string[] = [];
  for (const f of frames) for (const c of Object.values(obj(obj(obj(obj(f.B).S)[SPORT]).C)) as Row[]) for (const t of Object.values(obj(c.T)) as Row[]) {
    const path = text(c) + " / " + text(t); seen.push(path);
    for (const [id, e] of Object.entries(obj(t.FX)) as Array<[string, Row]>) if (/^f\d{5,}$/.test(id)) events.push({ id, text: path + " / " + text(e), name: [text(t), text(e)].filter(Boolean).join(" "), start: obj(e.pr).t ?? e.t });
  }
  return { events, seen };
}
export const f1Markets = (frames: Row[], id: string) => detailMarkets(frames.map((f) => ({ ...f, B: { S: { "1": { m: obj(obj(obj(f.B).S)[SPORT]).m } } } })), id);
export const stsF1 = (capture: (subscription: unknown, idleMs?: number) => Promise<{ frames: Row[] }>): F1Adapter => ({
  provider: "sts", role: "predyktor_sts_ingest",
  discover: async () => indexF1((await capture({ t: 1, u: [{ s: "i_pl", n: 0 }] }, 1200)).frames),
  async markets(list) {
    const { frames } = await capture({ t: 1, u: list.map((e) => ({ s: "f_" + e.id + "_pl", n: 0 })) }, 1500);
    return new Map(list.map((e) => { const m = f1Markets(frames, e.id); return [e.id, m.length ? m : new Error("no_market_frame")] as const; }));
  },
});
