export interface StagingDatabaseIdentity {
  branch_id: string | null;
  session_user: string;
  current_user: string;
  session_is_superuser: boolean;
  session_bypassrls: boolean;
  current_is_superuser: boolean;
  current_bypassrls: boolean;
  session_is_neon_superuser: boolean;
  current_is_neon_superuser: boolean;
}

export interface StagingEnvironment {
  DEPLOYMENT_ENV?: string;
  STAGING_DATABASE_ISOLATED?: string;
  STAGING_NEON_EXPECTED_BRANCH_ID?: string;
  STAGING_NEON_EXPECTED_ENDPOINT_ID?: string;
}

export function getExpectedStagingBranchId(env: StagingEnvironment): string | null {
  if (env.DEPLOYMENT_ENV !== "production" && env.DEPLOYMENT_ENV !== "staging") {
    throw new Error("deployment_environment_missing_or_invalid");
  }
  if (env.DEPLOYMENT_ENV === "production") return null;
  if (env.STAGING_DATABASE_ISOLATED !== "true") throw new Error("staging_isolation_flag_not_true");
  const expected = env.STAGING_NEON_EXPECTED_BRANCH_ID?.trim();
  if (!expected || !/^br-[a-z0-9-]+$/.test(expected)) throw new Error("staging_expected_branch_missing_or_invalid");
  return expected;
}

export function assertStagingDatabaseEndpoint(databaseUrl: string, expectedEndpointId: string): void {
  let hostname: string;
  try { hostname = new URL(databaseUrl).hostname; } catch { throw new Error("staging_database_url_invalid"); }
  const endpointId = hostname.split(".")[0].replace(/-pooler$/, "");
  if (endpointId !== expectedEndpointId) throw new Error("staging_database_endpoint_mismatch");
}

export function assertStagingDatabaseIdentity(identity: StagingDatabaseIdentity | undefined, expectedBranchId: string, purpose: string): void {
  if (!identity) throw new Error(`${purpose}:database_identity_unavailable`);
  if (identity.branch_id !== expectedBranchId) throw new Error(`${purpose}:unexpected_neon_branch`);
  const roles = [identity.session_user, identity.current_user].map((role) => role?.toLowerCase());
  if (roles.some((role) => !role || ["neondb_owner", "postgres", "cloud_admin", "neon_superuser"].includes(role))) {
    throw new Error(`${purpose}:privileged_database_role_rejected`);
  }
  if (identity.session_is_superuser || identity.current_is_superuser || identity.session_bypassrls || identity.current_bypassrls
    || identity.session_is_neon_superuser || identity.current_is_neon_superuser) {
    throw new Error(`${purpose}:privileged_database_attributes_rejected`);
  }
}