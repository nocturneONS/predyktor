export type ProviderDbRole =
  | "predyktor_sts_ingest"
  | "predyktor_betfan_ingest"
  | "predyktor_efortuna_ingest"
  | "predyktor_lvbet_ingest"
  | "predyktor_superbet_ingest"
  | "predyktor_betclic_ingest";

export interface ProviderDbRoleEnv {
  DEPLOYMENT_ENV?: string;
  PROVIDER_DB_ROLE?: string;
}

export interface ProviderDatabaseClient {
  connect(): Promise<unknown>;
  query(queryText: string): Promise<{ rows: Array<Record<string, unknown>> }>;
  end(): Promise<void>;
}

/**
 * Connects a provider Worker and assumes its compile-time provider role.
 *
 * Staging is fail-closed: DEPLOYMENT_ENV=staging requires an exact role binding
 * and verifies current_user after SET ROLE. Production remains backward
 * compatible until its dedicated credentials are provisioned; if a role
 * binding is present in any environment, it must match the compile-time role.
 *
 * The SQL identifier is never taken from an environment variable or request.
 */
export async function connectProviderDatabase(
  client: ProviderDatabaseClient,
  env: ProviderDbRoleEnv,
  expectedRole: ProviderDbRole,
): Promise<void> {
  const roleConfigured = env.PROVIDER_DB_ROLE;
  const shouldAssumeRole = env.DEPLOYMENT_ENV === "staging" || Boolean(roleConfigured);

  if (shouldAssumeRole && roleConfigured !== expectedRole) {
    throw new Error("provider_database_role_configuration_mismatch");
  }

  await client.connect();
  try {
    if (!shouldAssumeRole) return;

    await client.query(`SET ROLE ${expectedRole}`);
    const identity = await client.query(
      "SELECT session_user AS session_user, current_user AS current_user",
    );
    if (identity.rows[0]?.current_user !== expectedRole) {
      throw new Error("provider_database_role_verification_failed");
    }
  } catch (error) {
    try {
      await client.end();
    } catch {
      // Preserve the original role/connection error.
    }
    throw error;
  }
}
