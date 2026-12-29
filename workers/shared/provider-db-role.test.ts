import { describe, expect, it, vi } from "vitest";
import { connectProviderDatabase, type ProviderDatabaseClient } from "./provider-db-role";

function fakeClient(options: {
  providerRoleGranted?: boolean;
  currentUser?: string;
  sessionUser?: string;
} = {}) {
  const calls: string[] = [];
  const client: ProviderDatabaseClient = {
    connect: vi.fn(async () => { calls.push("connect"); }),
    query: vi.fn(async (sql: string) => {
      calls.push(sql);
      return {
        rows: [{
          current_user: options.currentUser ?? "staging_login",
          session_user: options.sessionUser ?? "staging_login",
          provider_role_granted: options.providerRoleGranted ?? true,
        }],
      };
    }),
    end: vi.fn(async () => { calls.push("end"); }),
  };
  return { client, calls };
}

describe("connectProviderDatabase", () => {
  it("fails closed in staging when the role binding is missing", async () => {
    const { client, calls } = fakeClient();
    await expect(connectProviderDatabase(client, { DEPLOYMENT_ENV: "staging" }, "predyktor_sts_ingest"))
      .rejects.toThrow("provider_database_role_configuration_mismatch");
    expect(calls).toEqual([]);
  });

  it("fails closed when staging role does not match the Worker provider", async () => {
    const { client, calls } = fakeClient();
    await expect(connectProviderDatabase(client, {
      DEPLOYMENT_ENV: "staging",
      PROVIDER_DB_ROLE: "predyktor_betfan_ingest",
    }, "predyktor_sts_ingest")).rejects.toThrow("provider_database_role_configuration_mismatch");
    expect(calls).toEqual([]);
  });

  it("verifies the inherited provider role in one query for Hyperdrive pooling", async () => {
    const { client, calls } = fakeClient();
    await connectProviderDatabase(client, {
      DEPLOYMENT_ENV: "staging",
      PROVIDER_DB_ROLE: "predyktor_sts_ingest",
    }, "predyktor_sts_ingest");
    expect(calls).toEqual([
      "connect",
      "SELECT session_user AS session_user, current_user AS current_user, pg_has_role(session_user, $1, 'USAGE') AS provider_role_granted",
    ]);
    expect(client.query).toHaveBeenCalledWith(
      "SELECT session_user AS session_user, current_user AS current_user, pg_has_role(session_user, $1, 'USAGE') AS provider_role_granted",
      ["predyktor_sts_ingest"],
    );
  });

  it("does not change legacy production connection behavior without a role binding", async () => {
    const { client, calls } = fakeClient();
    await connectProviderDatabase(client, { DEPLOYMENT_ENV: "production" }, "predyktor_sts_ingest");
    expect(calls).toEqual(["connect"]);
  });

  it("fails and closes the connection if the login does not inherit the expected role", async () => {
    const { client, calls } = fakeClient({ providerRoleGranted: false });
    await expect(connectProviderDatabase(client, {
      DEPLOYMENT_ENV: "staging",
      PROVIDER_DB_ROLE: "predyktor_sts_ingest",
    }, "predyktor_sts_ingest")).rejects.toThrow("provider_database_role_verification_failed");
    expect(calls.at(-1)).toBe("end");
  });

  it("fails closed if a privileged role changes current_user", async () => {
    const { client, calls } = fakeClient({
      currentUser: "predyktor_sts_ingest",
      sessionUser: "staging_login",
    });
    await expect(connectProviderDatabase(client, {
      DEPLOYMENT_ENV: "staging",
      PROVIDER_DB_ROLE: "predyktor_sts_ingest",
    }, "predyktor_sts_ingest")).rejects.toThrow("provider_database_role_verification_failed");
    expect(calls.at(-1)).toBe("end");
  });
});
