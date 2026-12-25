import { WorkerEntrypoint } from "cloudflare:workers";
import { neon } from "@neondatabase/serverless";
import { assertStagingDatabaseEndpoint } from "../user-api/staging-isolation";
import { confirmationEmail, type Confirmation, type EmailBinding } from "./confirmation-email";

// Rozliczanie wpłat (Etap 10). Osobny Worker z osobnym loginem (predyktor_billing_settler):
// nadaje Premium za transfery zapisane przez monitor, ale sam transferu nie dopisze.
interface Env { EMAIL?: EmailBinding; LEDGER_BACKUP?: R2Bucket; BILLING_SETTLER_DATABASE_URL?: string; DEPLOYMENT_ENV: string; STAGING_NEON_EXPECTED_ENDPOINT_ID?: string }

function database(env: Env) {
  if (!env.BILLING_SETTLER_DATABASE_URL) throw new Error("billing_database_missing");
  if (env.DEPLOYMENT_ENV !== "production") assertStagingDatabaseEndpoint(env.BILLING_SETTLER_DATABASE_URL, env.STAGING_NEON_EXPECTED_ENDPOINT_ID ?? "");
  return neon(env.BILLING_SETTLER_DATABASE_URL);
}

export class BillingSettleRpc extends WorkerEntrypoint<Env> {
  async settle(orderId: string): Promise<{ ok: boolean; status?: string }> {
    if (!/^[0-9a-f-]{36}$/i.test(orderId)) return { ok: false };
    // Potwierdzenie umowy ma dotrzeć, zanim zacznie się usługa. Awaria poczty nie może jednak zatrzymać opłaconego Premium.
    await this.confirm(orderId);
    const [row] = await database(this.env)`SELECT billing.settle_order(${orderId}::uuid) AS status`;
    return { ok: true, status: row.status as string };
  }
  private async confirm(orderId: string) {
    const fail = (error: unknown) => console.error(JSON.stringify({ event: "billing_confirmation_failed", order: orderId, message: String((error as any)?.code ?? (error as any)?.message ?? error).slice(0, 200) }));
    try {
      const sql = database(this.env);
      const [row] = await sql`SELECT * FROM billing.claim_confirmation(${orderId}::uuid)` as Confirmation[];
      if (!row) return;
      let messageId: string | null = null, problem: string | null = null;
      try {
        if (!this.env.EMAIL) throw new Error("email_binding_missing");
        messageId = (await this.env.EMAIL.send(confirmationEmail(orderId, row, this.env.DEPLOYMENT_ENV !== "production"))).messageId || "sent";
      } catch (error) { problem = String((error as any)?.code ?? (error as any)?.message ?? error).slice(0, 200) || "unknown"; fail(error); }
      await sql`SELECT billing.record_confirmation(${orderId}::uuid, ${messageId}, ${problem})`;
    } catch (error) { fail(error); }
  }
  async settleDue(): Promise<{ ok: boolean; count: number }> {
    // Najpierw zaległe potwierdzenia: niewysłane, po ręcznym nadaniu Premium i dla wpłat, które zaraz się rozliczą.
    try { for (const r of await database(this.env)`SELECT id::text AS id FROM billing.confirmations_due() AS id` as Array<{ id: string }>) await this.confirm(r.id); }
    catch (error) { console.error(JSON.stringify({ event: "billing_confirmations_failed", message: error instanceof Error ? error.message : String(error) })); }
    const [row] = await database(this.env)`SELECT billing.settle_due() AS count`;
    return { ok: true, count: Number(row.count) };
  }
  /** Kopia całej księgi w prywatnym R2, poza bazą. Tekst z bazy zapisujemy bez parsowania, żeby nie zaokrąglić kwot. */
  async backup(): Promise<{ ok: boolean; key: string }> {
    if (!this.env.LEDGER_BACKUP) throw new Error("ledger_backup_bucket_missing");
    const sql = database(this.env);
    const [{ ledger }] = await sql`SELECT billing.export_ledger() AS ledger` as Array<{ ledger: string }>;
    if (!ledger?.startsWith("{")) throw new Error("ledger_export_empty");
    const packed = await new Response(new Blob([ledger]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
    const sha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", packed))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const now = new Date().toISOString(), key = `ledger/${now.slice(0, 7)}/${now.slice(0, 19).replaceAll(":", "")}Z.json.gz`;
    // R2 samo porównuje sumę: uszkodzony plik nie zostanie zapisany. Istniejącego pliku nie nadpisujemy.
    const saved = await this.env.LEDGER_BACKUP.put(key, packed, { sha256, onlyIf: { etagDoesNotMatch: "*" }, httpMetadata: { contentType: "application/gzip" } });
    if (!saved) throw new Error("ledger_backup_exists");
    await sql`SELECT billing.record_backup(${key}, ${sha256}, ${packed.byteLength}::int)`;
    return { ok: true, key };
  }
}

export default { async fetch() { return new Response("Not found", { status: 404 }); } };
