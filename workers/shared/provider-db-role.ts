export type ProviderDbRole =
  | "predyktor_sts_ingest"
  | "predyktor_betfan_ingest"
  | "predyktor_efortuna_ingest"
  | "predyktor_lvbet_ingest"
  | "predyktor_superbet_ingest"
  | "predyktor_betclic_ingest"
  // Niemcy (30.12.2026): osobne konto na firmę, jak w Polsce.
  | "predyktor_winamax_de_ingest"
  | "predyktor_betano_de_ingest"
  | "predyktor_betway_de_ingest"
  | "predyktor_sportingbet_de_ingest"
  | "predyktor_bet365_de_ingest"
  // Hiszpania (31.12.2026).
  | "predyktor_williamhill_es_ingest"
  // USA (31.12.2026).
  | "predyktor_polymarket_us_ingest"
  | "predyktor_fanatics_us_ingest" | "predyktor_placard_pt_ingest" | "predyktor_solverde_pt_ingest";

export interface ProviderDbRoleEnv {
  DEPLOYMENT_ENV?: string;
  PROVIDER_DB_ROLE?: string;
}

export interface ProviderDatabaseClient {
  connect(): Promise<unknown>;
  query(queryText: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
  end(): Promise<void>;
}

/**
 * Connects a provider Worker using the privileges inherited from its single
 * provider group membership. Hyperdrive uses transaction pooling and resets
 * session state between queries, so provider authorization must not depend on
 * session-level SET ROLE.
 *
 * Staging is fail-closed: DEPLOYMENT_ENV=staging requires an exact role binding
 * and verifies, in one query, that current_user is the login session and that
 * the login inherits the expected provider role. Production remains backward
 * compatible until production credentials are provisioned; if a role binding
 * is present in any environment, it must match the compile-time role.
 *
 * The SQL identifier is never taken from an environment variable or request.
 */
export async function connectProviderDatabase(
  client: ProviderDatabaseClient,
  env: ProviderDbRoleEnv,
  expectedRole: ProviderDbRole,
): Promise<void> {
  const roleConfigured = env.PROVIDER_DB_ROLE;
  const shouldVerifyRole = env.DEPLOYMENT_ENV === "staging" || Boolean(roleConfigured);

  if (shouldVerifyRole && roleConfigured !== expectedRole) {
    throw new Error("provider_database_role_configuration_mismatch");
  }

  await client.connect();
  try {
    if (!shouldVerifyRole) return;

    const identity = await client.query(
      "SELECT session_user AS session_user, current_user AS current_user, pg_has_role(session_user, $1, 'USAGE') AS provider_role_granted",
      [expectedRole],
    );
    const row = identity.rows[0];
    if (
      row?.current_user !== row?.session_user
      || row?.provider_role_granted !== true
    ) {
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
