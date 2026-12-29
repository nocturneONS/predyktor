// Formuła 1: podgląd oferty (tylko odczyt).
import { clip, type F1Probe } from "../shared/f1-routes";
import type { BetclicMarket, BetclicMatch } from "./normalization";
export const betclicF1 = (page: (sport: string, offset: number) => Promise<{ matches: BetclicMatch[]; rawCount: number }>, detail: (id: string, code: string | null) => Promise<BetclicMarket[]>): F1Probe => async (q) => {
  const codes = (q.get("codes") ?? "formula_1,motor_sports,american_football").split(",").filter((c) => /^[a-z0-9_-]{2,30}$/i.test(c)).slice(0, 12), out: Record<string, unknown> = {}; let first: BetclicMatch | null = null;
  for (const c of codes) try { const p = await page(c, 0); out[c] = { raw: p.rawCount, matches: p.matches.slice(0, 12).map((m) => clip({ ...m, raw: undefined }, 400)) }; first ??= p.matches[Number(q.get("n")) || 0] ?? null; } catch (e) { out[c] = clip(e instanceof Error ? e.message : String(e), 200); }
  return { out, markets: first ? (await detail(first.id, null)).slice(0, 40).map((m) => clip(m, 900)) : [] };
};
