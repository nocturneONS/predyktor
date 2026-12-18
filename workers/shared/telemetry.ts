// Etap 12 (Grafana): lekki eksport metryk OTLP/HTTP (JSON) do Grafana Cloud.
// Zasady z briefu: telemetria nigdy nie zatrzymuje ani nie zmienia wyniku zadania,
// błąd eksportu jest tylko logowany, etykiety mają niską kardynalność
// (bez identyfikatorów użytkowników, meczów, transakcji).

export interface TelemetryEnv {
  GRAFANA_OTLP_ENDPOINT?: string;
  GRAFANA_OTLP_AUTHORIZATION?: string;
  ENVIRONMENT?: string;
}

export type MetricLabels = Record<string, string>;

export interface GaugePoint {
  name: string;
  value: number;
  unit?: string;
  labels?: MetricLabels;
}

export interface ExportResult {
  exported: boolean;
  status?: number;
  reason?: string;
  points: number;
}

const ALLOWED_LABELS = new Set(["project", "environment", "service", "operation", "provider", "dataset", "status"]);

function attributes(labels: MetricLabels): Array<{ key: string; value: { stringValue: string } }> {
  return Object.entries(labels)
    .filter(([key, value]) => ALLOWED_LABELS.has(key) && typeof value === "string" && value.length > 0 && value.length <= 64)
    .map(([key, value]) => ({ key, value: { stringValue: value } }));
}

export function buildOtlpMetricsPayload(
  service: string,
  environment: string,
  points: GaugePoint[],
  nowMs: number = Date.now(),
): Record<string, unknown> {
  const timeUnixNano = String(BigInt(Math.trunc(nowMs)) * 1_000_000n);
  const base: MetricLabels = { project: "predyktor", environment, service };
  return {
    resourceMetrics: [{
      resource: {
        attributes: attributes({ project: "predyktor", environment, service }).concat([
          { key: "service.name", value: { stringValue: service } },
          { key: "service.namespace", value: { stringValue: "predyktor" } },
          { key: "deployment.environment", value: { stringValue: environment } },
        ]),
      },
      scopeMetrics: [{
        scope: { name: "predyktor.telemetry", version: "1" },
        metrics: points
          .filter((point) => Number.isFinite(point.value))
          .map((point) => ({
            name: point.name,
            ...(point.unit ? { unit: point.unit } : {}),
            gauge: {
              dataPoints: [{
                asDouble: point.value,
                timeUnixNano,
                attributes: attributes({ ...base, ...(point.labels ?? {}) }),
              }],
            },
          })),
      }],
    }],
  };
}

export async function exportGauges(
  env: TelemetryEnv,
  service: string,
  points: GaugePoint[],
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 3_000,
): Promise<ExportResult> {
  const endpoint = env.GRAFANA_OTLP_ENDPOINT?.trim();
  const authorization = env.GRAFANA_OTLP_AUTHORIZATION?.trim();
  if (!endpoint || !authorization) return { exported: false, reason: "telemetry_not_configured", points: 0 };
  const environment = env.ENVIRONMENT?.trim() || "production";
  const payload = buildOtlpMetricsPayload(service, environment, points);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${endpoint.replace(/\/+$/, "")}/v1/metrics`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).slice(0, 200);
      console.log(JSON.stringify({ event: "telemetry_export_failed", service, status: response.status, detail }));
      return { exported: false, status: response.status, reason: "http_error", points: points.length };
    }
    return { exported: true, status: response.status, points: points.length };
  } catch (error) {
    const reason = error instanceof Error && error.name === "AbortError" ? "timeout" : "network_error";
    console.log(JSON.stringify({ event: "telemetry_export_failed", service, reason }));
    return { exported: false, reason, points: points.length };
  } finally {
    clearTimeout(timer);
  }
}

export interface JobReport {
  operation: string;
  startedAtMs: number;
  finishedAtMs: number;
  success: boolean;
  recordsProcessed?: number;
  providers?: Array<{ provider: string; success: boolean }>;
  datasets?: Array<{ dataset: string; updatedAtMs: number }>;
  extra?: GaugePoint[];
}

export function jobGauges(report: JobReport): GaugePoint[] {
  const op = { operation: report.operation };
  const points: GaugePoint[] = [
    { name: "predyktor_job_last_run_timestamp_seconds", unit: "s", value: report.finishedAtMs / 1000, labels: op },
    { name: "predyktor_job_duration_seconds", unit: "s", value: Math.max(0, (report.finishedAtMs - report.startedAtMs) / 1000), labels: op },
    { name: "predyktor_job_success", value: report.success ? 1 : 0, labels: op },
  ];
  if (report.success) {
    points.push({ name: "predyktor_job_last_success_timestamp_seconds", unit: "s", value: report.finishedAtMs / 1000, labels: op });
  }
  if (typeof report.recordsProcessed === "number") {
    points.push({ name: "predyktor_job_records_processed", value: report.recordsProcessed, labels: op });
  }
  for (const provider of report.providers ?? []) {
    points.push({ name: "predyktor_provider_run_success", value: provider.success ? 1 : 0, labels: { ...op, provider: provider.provider } });
  }
  for (const dataset of report.datasets ?? []) {
    points.push({ name: "predyktor_dataset_last_update_timestamp_seconds", unit: "s", value: dataset.updatedAtMs / 1000, labels: { dataset: dataset.dataset } });
  }
  points.push(...(report.extra ?? []));
  return points;
}
