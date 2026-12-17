import { describe, expect, it, vi } from "vitest";
import { connectProviderDatabase, type ProviderDatabaseClient } from "./provider-db-role";

function fakeClient(currentUser = "predyktor_sts_ingest") {
  const calls: string[] = [];
  const client: ProviderDatabaseClient = {
    connect: vi.fn(async () => { calls.push("connect"); }),
    query: vi.fn(async (sql: string) => {
      calls.push(sql);
      return { rows: [{ current_user: currentUser, session_user: "staging_login" }] };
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

  it("assumes and verifies the exact provider role in staging", async () => {
    const { client, calls } = fakeClient();
    await connectProviderDatabase(client, {
      DEPLOYMENT_ENV: "staging",
      PROVIDER_DB_ROLE: "predyktor_sts_ingest",
    }, "predyktor_sts_ingest");
    expect(calls).toEqual([
      "connect",
      "SET ROLE predyktor_sts_ingest",
      "SELECT session_user AS session_user, current_user AS current_user",
    ]);
  });

  it("does not change legacy production connection behavior without a role binding", async () => {
    const { client, calls } = fakeClient();
    await connectProviderDatabase(client, { DEPLOYMENT_ENV: "production" }, "predyktor_sts_ingest");
    expect(calls).toEqual(["connect"]);
  });

  it("fails and closes the connection if the database did not assume the expected role", async () => {
    const { client, calls } = fakeClient("predyktor_betfan_ingest");
    await expect(connectProviderDatabase(client, {
      DEPLOYMENT_ENV: "staging",
      PROVIDER_DB_ROLE: "predyktor_sts_ingest",
    }, "predyktor_sts_ingest")).rejects.toThrow("provider_database_role_verification_failed");
    expect(calls.at(-1)).toBe("end");
  });
});
