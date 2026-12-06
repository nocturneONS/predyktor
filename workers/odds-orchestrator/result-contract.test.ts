import { describe, expect, it } from "vitest";
import {
  batchFailureMessage,
  failedProviderNames,
  providerFailureMessage,
} from "./result-contract";

describe("provider workflow failure contract", () => {
  it("keeps a clean provider run successful", () => {
    expect(providerFailureMessage({ provider: "lvbet", errors: [] })).toBeNull();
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
    })).toContain("provider_ingestion_failed:sts: 1 error(s)");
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
