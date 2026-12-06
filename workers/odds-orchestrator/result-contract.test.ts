import { describe, expect, it } from "vitest";
import {
  batchFailureMessage,
  failedProviderNames,
  providerFailureMessage,
  providerFixtureErrorsMessage,
} from "./result-contract";

describe("provider workflow failure contract", () => {
  it("preserves fixture IDs and causes from provider error arrays", () => {
    expect(providerFixtureErrorsMessage("efortuna", [
      { fixture_id: "fixture-1", error: "identity conflict" },
      { fixture_id: "fixture-2", error: "market fetch failed" },
    ])).toBe("efortuna_fixture_errors: fixture-1: identity conflict | fixture-2: market fetch failed");
  });

  it("bounds detailed provider error output and reports omitted count", () => {
    const errors = Array.from({ length: 5 }, (_, index) => ({
      fixture_id: "fixture-" + index,
      error: "x".repeat(500),
    }));
    const message = providerFixtureErrorsMessage("efortuna", errors);
    expect(message.length).toBeLessThanOrEqual(1200);
    expect(message).toContain("+2 more");
  });

  it("keeps a clean provider run successful", () => {
    expect(providerFailureMessage({ provider: "lvbet", errors: [] })).toBeNull();
  });

  it("fails when a provider reports API errors even if no batch threw", () => {
    expect(providerFailureMessage({
      provider: "betclic",
      errors: [],
      diagnostics: { api_errors: 2, batches_failed: 0, write_errors: 0 },
    })).toContain("api_errors=2");
  });

  it("fails when write diagnostics report rejected writes", () => {
    expect(providerFailureMessage({
      provider: "sts",
      errors: [],
      diagnostics: { write_errors: 1 },
    })).toContain("write_errors=1");
  });

  it("does not treat an explicitly skipped provider as a failure", () => {
    expect(providerFailureMessage({
      provider: "superbet",
      errors: [],
      skipped: "disabled_by_feature_flag",
    })).toBeNull();
  });

  it("fails a provider workflow when any ingestion batch failed", () => {
    expect(providerFailureMessage({
      provider: "sts",
      errors: ["batch offset 15: provider_event_identity_conflict"],
    })).toBe("provider_ingestion_failed:sts: batch offset 15: provider_event_identity_conflict");
  });

  it("marks every non-complete child workflow as failed", () => {
    expect(failedProviderNames([
      { provider: "betfan", status: "complete" },
      { provider: "efortuna", status: "errored" },
      { provider: "lvbet", status: "complete" },
      { provider: "sts", status: "failed" },
    ])).toEqual(["efortuna", "sts"]);
  });

  it("fails the parent batch when a child provider failed", () => {
    expect(batchFailureMessage(["efortuna", "sts"]))
      .toBe("provider_batch_partial_failure: efortuna, sts");
    expect(batchFailureMessage([])).toBeNull();
  });
});
