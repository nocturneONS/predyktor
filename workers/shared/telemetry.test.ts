import { describe, expect, it, vi } from "vitest";
import { buildOtlpMetricsPayload, exportGauges, jobGauges } from "./telemetry";

describe("telemetry", () => {
  it("builds gauges with low-cardinality labels only", () => {
    const payload = buildOtlpMetricsPayload("svc", "production", [
      { name: "m", value: 1, labels: { provider: "sts", user_id: "u-1", match_id: "x" } },
    ], 1_700_000_000_000) as any;
    const point = payload.resourceMetrics[0].scopeMetrics[0].metrics[0].gauge.dataPoints[0];
    const keys = point.attributes.map((a: any) => a.key).sort();
    expect(keys).toEqual(["environment", "project", "provider", "service"]);
    expect(point.timeUnixNano).toBe("1700000000000000000");
  });

  it("reports success timestamp only for successful jobs", () => {
    const ok = jobGauges({ operation: "odds_batch", startedAtMs: 0, finishedAtMs: 10_000, success: true });
    const bad = jobGauges({ operation: "odds_batch", startedAtMs: 0, finishedAtMs: 10_000, success: false });
    expect(ok.some((p) => p.name === "predyktor_job_last_success_timestamp_seconds")).toBe(true);
    expect(bad.some((p) => p.name === "predyktor_job_last_success_timestamp_seconds")).toBe(false);
    expect(bad.find((p) => p.name === "predyktor_job_success")?.value).toBe(0);
    expect(ok.find((p) => p.name === "predyktor_job_duration_seconds")?.value).toBe(10);
  });

  it("does nothing when not configured", async () => {
    const fetchImpl = vi.fn();
    const result = await exportGauges({}, "svc", [{ name: "m", value: 1 }], fetchImpl as any);
    expect(result.exported).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("never throws on network errors or HTTP errors", async () => {
    const env = { GRAFANA_OTLP_ENDPOINT: "https://otlp.example/otlp/", GRAFANA_OTLP_AUTHORIZATION: "Basic x" };
    const failing = vi.fn().mockRejectedValue(new Error("down"));
    await expect(exportGauges(env, "svc", [{ name: "m", value: 1 }], failing as any)).resolves.toMatchObject({ exported: false, reason: "network_error" });
    const http500 = vi.fn().mockResolvedValue(new Response("err", { status: 500 }));
    await expect(exportGauges(env, "svc", [{ name: "m", value: 1 }], http500 as any)).resolves.toMatchObject({ exported: false, status: 500 });
    const ok = vi.fn().mockResolvedValue(new Response("", { status: 200 }));
    await expect(exportGauges(env, "svc", [{ name: "m", value: 1 }], ok as any)).resolves.toMatchObject({ exported: true });
    expect(ok.mock.calls[0][0]).toBe("https://otlp.example/otlp/v1/metrics");
    expect(ok.mock.calls[0][1].headers.authorization).toBe("Basic x");
  });
});
