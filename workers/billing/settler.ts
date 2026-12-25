import { WorkerEntrypoint } from "cloudflare:workers";
import { neon } from "@neondatabase/serverless";
import { assertStagingDatabaseEndpoint } from "../user-api/staging-isolation";

// Rozliczanie wpłat (Etap 10). Osobny Worker z osobnym loginem (predyktor_billing_settler):
// nadaje Premium za transfery zapisane przez monitor, ale sam transferu nie dopisze.
interface Env { BILLING_SETTLER_DATABASE_URL?: string; DEPLOYMENT_ENV: string; STAGING_NEON_EXPECTED_ENDPOINT_ID?: string }

function database(env: Env) {
  if (!env.BILLING_SETTLER_DATABASE_URL) throw new Error("billing_database_missing");
  if (env.DEPLOYMENT_ENV !== "production") assertStagingDatabaseEndpoint(env.BILLING_SETTLER_DATABASE_URL, env.STAGING_NEON_EXPECTED_ENDPOINT_ID ?? "");
  return neon(env.BILLING_SETTLER_DATABASE_URL);
}

export class BillingSettleRpc extends WorkerEntrypoint<Env> {
  async settle(orderId: string): Promise<{ ok: boolean; status?: string }> {
    if (!/^[0-9a-f-]{36}$/i.test(orderId)) return { ok: false };
    const [row] = await database(this.env)`SELECT billing.settle_order(${orderId}::uuid) AS status`;
    return { ok: true, status: row.status as string };
  }
  async settleDue(): Promise<{ ok: boolean; count: number }> {
    const [row] = await database(this.env)`SELECT billing.settle_due() AS count`;
    return { ok: true, count: Number(row.count) };
  }
}

export default { async fetch() { return new Response("Not found", { status: 404 }); } };
