import { describe, expect, it } from "vitest";
import { probeGauges, runObservabilityProbes } from "./observability-probes";

describe("observability probes", () => {
  it("reports Neon latency, odds freshness and dashboard upload times", async () => {
    let t = 1_000;
    const sql = (async () => { t += 40; return [{ last_odds: "2026-12-18T14:00:00Z" }]; }) as any;
    const bucket = { head: async (key: string) => key.endsWith("strategies.json") ? null : { uploaded: new Date("2026-12-18T12:05:00Z") } };
    const result = await runObservabilityProbes(sql, bucket, () => t);
    expect(result.neonOk).toBe(true);
    expect(result.neonLatencyMs).toBe(40);
    expect(result.lastOddsObservedAtMs).toBe(Date.parse("2026-12-18T14:00:00Z"));
    expect(Object.keys(result.dashboardUploadedAtMs).sort()).toEqual(["predictions", "settled"]);
    const names = probeGauges(result).map((p) => `${p.name}:${p.labels?.dataset ?? p.labels?.operation}`);
    expect(names).toContain("predyktor_dataset_last_update_timestamp_seconds:odds_history");
    expect(names).toContain("predyktor_dataset_last_update_timestamp_seconds:dashboard_predictions");
    expect(names).toContain("predyktor_neon_probe_success:odds_batch_probe");
  });

  it("never throws when Neon or R2 fail", async () => {
    const sql = (async () => { throw new Error("connection refused"); }) as any;
    const bucket = { head: async () => { throw new Error("r2 down"); } };
    const result = await runObservabilityProbes(sql, bucket);
    expect(result.neonOk).toBe(false);
    expect(probeGauges(result)).toEqual([{ name: "predyktor_neon_probe_success", value: 0, labels: { operation: "odds_batch_probe" } }]);
  });
});
