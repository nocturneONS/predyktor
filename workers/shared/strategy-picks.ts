// Owltips OT-01: strategy picks (Zeus) and match intelligence are no longer
// published as public files. The pipeline uploads them to the private snapshot
// bucket; Workers read them from there and apply the plan scope.

export const DASHBOARD_PREFIX = "dashboard/latest";
export const STRATEGIES_KEY = `${DASHBOARD_PREFIX}/strategies.json`;
export const MATCH_INTELLIGENCE_KEY = `${DASHBOARD_PREFIX}/match-intelligence.json`;
export const STRATEGY_PICKS_FREE_LIMIT = 3;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface ReadableBucket {
  get(key: string): Promise<{ text(): Promise<string> } | null>;
}

export interface StrategyPick {
  id: string;
  allocation: Record<string, any>;
  kickoff_utc: string;
}

export type StrategyPicksResult =
  | { ok: true; generated_at: string; picks: StrategyPick[] }
  | { ok: false; error: string };

/** Upcoming, still-pending picks from a fresh export, earliest kickoff first. */
export function selectUpcomingStrategyPicks(payload: any, now: Date): StrategyPicksResult {
  const generatedAt = Date.parse(String(payload?.generated_at ?? ""));
  if (!Number.isFinite(generatedAt)) return { ok: false, error: "strategy_export_invalid" };
  if (now.getTime() - generatedAt > MAX_AGE_MS) {
    return { ok: true, generated_at: new Date(generatedAt).toISOString(), picks: [] };
  }
  const allocations = payload?.allocations && typeof payload.allocations === "object" ? payload.allocations : {};
  const picks: StrategyPick[] = [];
  for (const [id, allocation] of Object.entries(allocations) as Array<[string, any]>) {
    const match = allocation?.match;
    const kickoff = Date.parse(String(match?.kickoffUtc ?? ""));
    if (!match || match.status !== "pending" || !Number.isFinite(kickoff) || kickoff <= now.getTime() || !allocation?.zeus) continue;
    picks.push({ id, allocation, kickoff_utc: new Date(kickoff).toISOString() });
  }
  picks.sort((a, b) => a.kickoff_utc.localeCompare(b.kickoff_utc) || a.id.localeCompare(b.id));
  return { ok: true, generated_at: new Date(generatedAt).toISOString(), picks };
}

export async function readStrategyPicks(bucket: ReadableBucket, now = new Date()): Promise<StrategyPicksResult> {
  const object = await bucket.get(STRATEGIES_KEY);
  if (!object) return { ok: false, error: "strategy_export_missing" };
  let payload: unknown;
  try {
    payload = JSON.parse(await object.text());
  } catch {
    return { ok: false, error: "strategy_export_invalid" };
  }
  return selectUpcomingStrategyPicks(payload, now);
}

/** Free sees the earliest few picks, Premium/admin all of them. */
export function limitStrategyPicks(picks: StrategyPick[], limit: number | null): StrategyPick[] {
  return limit == null ? picks : picks.slice(0, Math.max(0, limit));
}
