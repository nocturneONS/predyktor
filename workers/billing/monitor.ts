import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { neon } from "@neondatabase/serverless";
import { assertStagingDatabaseEndpoint } from "../user-api/staging-isolation";
import { CHAINS, Rpc, httpSend } from "./rpc";
import { Scanner, type Store, type Transfer, type WatchOrder } from "./scanner";

// Monitor wpłat (Etap 10). Jeden Durable Object z budzikiem: co 30 s, gdy ktoś płaci, poza tym rzadko.
// Rola w bazie: predyktor_billing_monitor (zapisuje transfery, nie nadaje Premium).
interface Env {
  WATCHER: DurableObjectNamespace<BillingWatcher>;
  SETTLER: { settle(orderId: string): Promise<{ ok: boolean }>; settleDue(): Promise<{ ok: boolean }>; backup(): Promise<{ ok: boolean }> };
  BILLING_MONITOR_DATABASE_URL?: string;
  ALCHEMY_API_KEY?: string;
  CHAIN_IDS: string;
  DEPLOYMENT_ENV: string;
  STAGING_NEON_EXPECTED_ENDPOINT_ID?: string;
}
const seconds = () => Math.floor(Date.now() / 1000);
const log = (event: string, data: Record<string, unknown>) => console.error(JSON.stringify({ event, ...data }));

function database(env: Env) {
  if (!env.BILLING_MONITOR_DATABASE_URL) throw new Error("billing_database_missing");
  if (env.DEPLOYMENT_ENV !== "production") assertStagingDatabaseEndpoint(env.BILLING_MONITOR_DATABASE_URL, env.STAGING_NEON_EXPECTED_ENDPOINT_ID ?? "");
  return neon(env.BILLING_MONITOR_DATABASE_URL);
}

export async function recordTransfer(sql: any, t: Transfer) {
  if (t.state === "reorged") await sql`SELECT billing.mark_reorged(${t.chain}::bigint, ${t.tx}, ${t.log_index}::int)`;
  else await sql`SELECT billing.record_transfer(${t.chain}::bigint, ${t.tx}, ${t.log_index}::int, ${t.contract}, ${t.from_address}, ${t.to_address},
    ${t.amount}::numeric, ${t.block}::bigint, to_timestamp(${t.block_time}::bigint), ${t.state === "confirmed"})`;
}

export class BillingWatcher extends DurableObject<Env> {
  private scanner: Scanner;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.scanner = new Scanner(ctx.storage.sql as unknown as Store, {
      rpc: (id) => {
        if (!env.ALCHEMY_API_KEY || !CHAINS[id]) throw new Error("rpc_not_configured");
        return new Rpc(httpSend(`https://${CHAINS[id].slug}.g.alchemy.com/v2/${env.ALCHEMY_API_KEY}`));
      },
      record: (t) => recordTransfer(database(env), t),
      settle: async (id) => { if (!(await env.SETTLER.settle(id)).ok) throw new Error("settler_refused"); },
      log,
    });
  }

  async watch(order: WatchOrder) {
    if (!this.scanner.hasTokens()) await this.loadTokens();
    this.scanner.watch(order, seconds(), true);
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null || alarm > Date.now() + 30_000) await this.ctx.storage.setAlarm(Date.now() + 5_000);
  }

  private async loadTokens() {
    const allowed = this.env.CHAIN_IDS.split(",").map(Number);
    // Także pary wyłączone: spóźnioną wpłatę w wycofanej walucie też trzeba zauważyć.
    const rows = await database(this.env)`SELECT chain_id::int AS chain_id, contract FROM billing.assets`;
    this.scanner.setTokens((rows as any[]).filter((r) => allowed.includes(r.chain_id)));
  }

  /** Uzgodnienie z bazą: dopisuje zamówienia, o których monitor nie dostał wiadomości. */
  async reconcile() {
    await this.loadTokens();
    const rows = await database(this.env)`SELECT o.id::text AS id, o.address, a.chain_id::int AS chain_id, extract(epoch FROM o.created_at)::bigint::int AS created_at, extract(epoch FROM o.expires_at)::bigint::int AS expires_at, o.status
      FROM billing.orders o JOIN billing.assets a ON a.id = o.asset_id ORDER BY o.created_at DESC LIMIT 2000`;
    // Zamówienie, które wciąż można opłacić, jest sprawdzane często także wtedy, gdy wiadomość z User API zginęła.
    const now = seconds();
    for (const r of rows as any[]) this.scanner.watch(r, now, r.status !== "paid" && r.expires_at > now);
    const next = this.scanner.nextRun(now), alarm = await this.ctx.storage.getAlarm();
    if (next !== null && (alarm === null || alarm > next * 1000)) await this.ctx.storage.setAlarm(next * 1000);
  }

  async alarm() {
    // Najpierw następny budzik, potem praca: błąd ani przerwanie nie może uśpić monitora na stałe.
    await this.ctx.storage.setAlarm(Date.now() + 60_000);
    try { await this.scanner.tick(seconds()); } catch (error) { log("billing_tick_failed", { message: error instanceof Error ? error.message : String(error) }); return; }
    const next = this.scanner.nextRun(seconds());
    if (next === null) await this.ctx.storage.deleteAlarm(); else await this.ctx.storage.setAlarm(next * 1000);
  }
}

const watcher = (env: Env) => env.WATCHER.get(env.WATCHER.idFromName("main"));

/** Dla User API: „ktoś właśnie płaci za to zamówienie”. Zły adres nic nie da, bo baza przyjmuje wpłaty tylko na adresy zamówień. */
export class BillingWatchRpc extends WorkerEntrypoint<Env> {
  async watch(order: WatchOrder): Promise<{ ok: boolean }> {
    if (!/^[0-9a-f-]{36}$/i.test(order?.id) || !/^0x[0-9a-f]{40}$/i.test(order.address) || !CHAINS[order.chain_id]
      || !Number.isSafeInteger(order.created_at) || !Number.isSafeInteger(order.expires_at)) return { ok: false };
    await watcher(this.env).watch({ id: order.id, address: order.address, chain_id: order.chain_id, created_at: order.created_at, expires_at: order.expires_at });
    return { ok: true };
  }
}

export default {
  async fetch() { return new Response("Not found", { status: 404 }); }, // bez publicznych adresów
  async scheduled(_event: ScheduledEvent, env: Env) {
    const results = await Promise.allSettled([watcher(env).reconcile(), env.SETTLER.settleDue()]);
    for (const r of results) if (r.status === "rejected") log("billing_reconcile_failed", { message: String(r.reason?.message ?? r.reason) });
    // Na końcu, już po rozliczeniach, żeby kopia miała najnowszy stan. Awaria kopii nie rusza rozliczeń.
    try { await env.SETTLER.backup(); } catch (error) { log("billing_backup_failed", { message: error instanceof Error ? error.message : String(error) }); }
  },
};
