export interface ProviderRunSummary {
  provider: string;
  errors: string[];
  skipped?: string;
}

export interface BatchProviderStatus {
  provider: string;
  status: string;
}

export function providerFailureMessage(summary: ProviderRunSummary): string | null {
  if (summary.skipped) return null;
  if (summary.errors.length === 0) return null;
  return `provider_ingestion_failed:${summary.provider}: ${summary.errors.length} error(s): ${summary.errors.slice(0, 3).join(" | ")}`;
}

export function failedProviderNames(statuses: BatchProviderStatus[]): string[] {
  return statuses.filter((item) => item.status.toLowerCase() !== "complete").map((item) => item.provider);
}

export function batchFailureMessage(failedProviders: string[]): string | null {
  return failedProviders.length
    ? `provider_batch_partial_failure: ${failedProviders.join(", ")}`
    : null;
}
