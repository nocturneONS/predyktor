// Formuła 1: podgląd oferty (tylko odczyt).
import { clip, type F1Probe } from "../shared/f1-routes";
import { detailMarkets } from "./football";
type Row = Record<string, any>;
const obj = (v: unknown): Row => v && typeof v === "object" && !Array.isArray(v) ? v as Row : {};
const text = (v: any): string => typeof v === "string" ? v.trim() : String(v?.n ?? v?.name ?? v?.t ?? "").trim();
export const stsF1 = (capture: (subscription: unknown, idleMs?: number) => Promise<{ frames: Row[] }>): F1Probe => async (q) => {
  const sport = /^\d{1,3}$/.test(q.get("sport") ?? "") ? q.get("sport")! : "16", out: Row[] = [], ids: string[] = [];
  for (const f of (await capture({ t: 1, u: [{ s: "i_pl", n: 0 }] }, 1200)).frames) for (const c of Object.values(obj(obj(obj(obj(f.B).S)[sport]).C)) as Row[]) for (const t of Object.values(obj(c.T)) as Row[]) {
    const { FX, ...rest } = t; for (const [id, e] of Object.entries(obj(FX))) { ids.push(id); if (out.length < 25) out.push({ path: text(c) + " / " + text(t), id, event: clip(e, 500) }); } if (!FX) out.push({ path: text(c) + " / " + text(t), rest: clip(rest, 300) });
  }
  const pick = ids.slice(Number(q.get("n")) || 0).slice(0, 2), { frames } = pick.length ? await capture({ t: 1, u: pick.map((id) => ({ s: id.replace(/^f?/, "f_f") + "_pl", n: 0 })) }, 1500) : { frames: [] as Row[] };
  return { events: out, markets: pick.map((id) => ({ id, list: detailMarkets(frames.map((f) => ({ ...f, B: { S: { "1": { m: obj(obj(obj(f.B).S)[sport]).m } } } })), id).slice(0, 40).map((m) => clip(m, 700)) })), raw: clip(frames, 3000) };
};
