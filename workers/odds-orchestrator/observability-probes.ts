// Etap 12: lekkie sondy uruchamiane po batchu kursów (baza jest wtedy i tak wybudzona,
// więc sonda nie zwiększa zużycia compute Neon na planie Free). Tylko odczyt.
// Sonda nigdy nie rzuca wyjątku: brak wyniku oznacza brak metryki (UNKNOWN w Grafanie).
import { DASHBOARD_PREFIX } from "../shared/strategy-picks";
import type { GaugePoint } from "../shared/telemetry";

export const DASHBOARD_DATASETS = ["predictions", "settled", "strategies"] as const;

export interface ProbeResult {
  neonOk: boolean;
  neonLatencyMs?: number;
  lastOddsObservedAtMs?: number;
  dashboardUploadedAtMs: Record<string, number>;
}

type SqlRunner = (query: TemplateStringsArray, ...values: unknown[]) => Promise<Array<Record<string, unknown>>>;

interface R2Like {
  head(key: string): Promise<{ uploaded: Date } | null>;
}

export async function runObservabilityProbes(sql: SqlRunner | null, bucket: R2Like | null, now: () => number = Date.now): Promise<ProbeResult> {
  const result: ProbeResult = { neonOk: false, dashboardUploadedAtMs: {} };
  if (sql) {
    const started = now();
    try {
      const rows = await sql`SELECT (SELECT observed_at FROM tennis_event_odds_history ORDER BY id DESC LIMIT 1) AS last_odds`;
      result.neonOk = true;
      result.neonLatencyMs = now() - started;
      const last = rows[0]?.last_odds;
      const parsed = last ? new Date(String(last instanceof Date ? last.toISOString() : last)).getTime() : NaN;
      if (Number.isFinite(parsed)) result.lastOddsObservedAtMs = parsed;
    } catch (error) {
      console.log(JSON.stringify({ event: "observability_probe_failed", probe: "neon", message: error instanceof Error ? error.message.slice(0, 200) : "unknown" }));
    }
  }
  if (bucket) {
    for (const name of DASHBOARD_DATASETS) {
      try {
        const head = await bucket.head(`${DASHBOARD_PREFIX}/${name}.json`);
        if (head?.uploaded) result.dashboardUploadedAtMs[name] = head.uploaded.getTime();
      } catch (error) {
        console.log(JSON.stringify({ event: "observability_probe_failed", probe: "r2", key: name }));
      }
    }
  }
  return result;
}

export function probeGauges(result: ProbeResult): GaugePoint[] {
  const points: GaugePoint[] = [{ name: "predyktor_neon_probe_success", value: result.neonOk ? 1 : 0, labels: { operation: "odds_batch_probe" } }];
  if (typeof result.neonLatencyMs === "number") {
    points.push({ name: "predyktor_neon_probe_duration_seconds", unit: "s", value: result.neonLatencyMs / 1000, labels: { operation: "odds_batch_probe" } });
  }
  if (typeof result.lastOddsObservedAtMs === "number") {
    points.push({ name: "predyktor_dataset_last_update_timestamp_seconds", unit: "s", value: result.lastOddsObservedAtMs / 1000, labels: { dataset: "odds_history" } });
  }
  for (const [name, uploadedAtMs] of Object.entries(result.dashboardUploadedAtMs)) {
    points.push({ name: "predyktor_dataset_last_update_timestamp_seconds", unit: "s", value: uploadedAtMs / 1000, labels: { dataset: `dashboard_${name}` } });
  }
  return points;
}
