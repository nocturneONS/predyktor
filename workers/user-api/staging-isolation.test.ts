import { describe, expect, it } from "vitest";
import { assertStagingDatabaseEndpoint, assertStagingDatabaseIdentity, getExpectedStagingBranchId, type StagingDatabaseIdentity } from "./staging-isolation";

const safeIdentity: StagingDatabaseIdentity = {
  branch_id: "br-green-river-bhcbm40k",
  session_user: "predyktor_user_api_login_test",
  current_user: "predyktor_user_api_test",
  session_is_superuser: false,
  session_bypassrls: false,
  current_is_superuser: false,
  current_bypassrls: false,\n  session_is_neon_superuser: false,\n  current_is_neon_superuser: false,
};

describe("staging database isolation", () => {
  it("requires an explicit deployment environment", () => {
    expect(() => getExpectedStagingBranchId({})).toThrow("deployment_environment_missing_or_invalid");
  });
  it("does not apply staging branch checks to explicitly configured production", () => {
    expect(getExpectedStagingBranchId({ DEPLOYMENT_ENV: "production" })).toBeNull();
  });
  it("requires the isolation flag and expected branch in staging", () => {
    expect(() => getExpectedStagingBranchId({ DEPLOYMENT_ENV: "staging" })).toThrow("staging_isolation_flag_not_true");
    expect(() => getExpectedStagingBranchId({ DEPLOYMENT_ENV: "staging", STAGING_DATABASE_ISOLATED: "true" })).toThrow("staging_expected_branch_missing_or_invalid");
  });
  it("accepts only a well-formed expected Neon branch", () => {
    expect(getExpectedStagingBranchId({ DEPLOYMENT_ENV: "staging", STAGING_DATABASE_ISOLATED: "true", STAGING_NEON_EXPECTED_BRANCH_ID: "br-green-river-bhcbm40k" })).toBe("br-green-river-bhcbm40k");
    expect(() => getExpectedStagingBranchId({ DEPLOYMENT_ENV: "staging", STAGING_DATABASE_ISOLATED: "true", STAGING_NEON_EXPECTED_BRANCH_ID: "production" })).toThrow("staging_expected_branch_missing_or_invalid");
  });
  it("pins database URLs to the verified staging endpoint, including the pooler", () => {\n    expect(() => assertStagingDatabaseEndpoint("postgresql://user:pass@ep-small-scene-bhlepvzc-pooler.c-10.eu-central-1.aws.neon.tech/db", "ep-small-scene-bhlepvzc")).not.toThrow();\n    expect(() => assertStagingDatabaseEndpoint("postgresql://user:pass@ep-hidden-thunder-bh7tqvha.c-10.eu-central-1.aws.neon.tech/db", "ep-small-scene-bhlepvzc")).toThrow("staging_database_endpoint_mismatch");\n  });\n  it("accepts the exact staging branch and least-privilege roles", () => {
    expect(() => assertStagingDatabaseIdentity(safeIdentity, "br-green-river-bhcbm40k", "user_api")).not.toThrow();
  });
  it("rejects a connection to any other Neon branch", () => {
    expect(() => assertStagingDatabaseIdentity({ ...safeIdentity, branch_id: "br-broad-poetry-bht3ehzc" }, "br-green-river-bhcbm40k", "user_api")).toThrow("unexpected_neon_branch");
  });
  it("rejects owner and superuser roles", () => {
    expect(() => assertStagingDatabaseIdentity({ ...safeIdentity, session_user: "neondb_owner" }, "br-green-river-bhcbm40k", "admin_api")).toThrow("privileged_database_role_rejected");
    expect(() => assertStagingDatabaseIdentity({ ...safeIdentity, current_is_superuser: true }, "br-green-river-bhcbm40k", "admin_api")).toThrow("privileged_database_attributes_rejected");
  });
  it("rejects inherited Neon superuser membership", () => {\n    expect(() => assertStagingDatabaseIdentity({ ...safeIdentity, session_is_neon_superuser: true }, "br-green-river-bhcbm40k", "user_api")).toThrow("privileged_database_attributes_rejected");\n  });\n  it("rejects BYPASSRLS even when the branch is correct", () => {
    expect(() => assertStagingDatabaseIdentity({ ...safeIdentity, session_bypassrls: true }, "br-green-river-bhcbm40k", "admin_api")).toThrow("privileged_database_attributes_rejected");
  });
});