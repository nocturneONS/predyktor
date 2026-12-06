export interface ProviderRunSummary {
  provider: string;
  errors: string[];
  skipped?: string;
  diagnostics?: Record<string, number | null>;
}

export interface BatchProviderStatus {
  provider: string;
  status: string;
}

export interface ProviderFixtureError {
  fixture_id?: unknown;
  error?: unknown;
}

export function providerFixtureErrorsMessage(provider: string, errors: unknown[]): string {
  const details = errors.slice(0, 3).map((item) => {
    const row = item && typeof item === "object" ? item as ProviderFixtureError : {};
    const fixtureId = String(row.fixture_id ?? "unknown_fixture");
    const message = String(row.error ?? item ?? "unknown_error").replace(/\s+/g, " ").trim().slice(0, 250);
    return `${fixtureId}: ${message}`;
  });
  const suffix = errors.length > details.length ? ` | +${errors.length - details.length} more` : "";
  return `${provider}_fixture_errors: ${details.join(" | ")}${suffix}`.slice(0, 1200);
}

export function providerFailureMessage(summary: ProviderRunSummary): string | null {
  if (summary.skipped) return null;
  const diagnosticFailures = ["batches_failed", "api_errors", "write_errors"]
    .map((key) => ({ key, count: Number(summary.diagnostics?.[key] ?? 0) }))
    .filter((item) => item.count > 0);
  if (summary.errors.length === 0 && diagnosticFailures.length === 0) return null;
  const details = [
    ...summary.errors.slice(0, 3),
    ...diagnosticFailures.map((item) => `${item.key}=${item.count}`),
  ];
  return `provider_ingestion_failed:${summary.provider}: ${details.join(" | ")}`;
}

export function failedProviderNames(statuses: BatchProviderStatus[]): string[] {
  return statuses.filter((item) => item.status.toLowerCase() !== "complete").map((item) => item.provider);
}

export function batchFailureMessage(failedProviders: string[]): string | null {
  return failedProviders.length
    ? `provider_batch_partial_failure: ${failedProviders.join(", ")}`
    : null;
}
