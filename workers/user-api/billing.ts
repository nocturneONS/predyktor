import { checksumAddress, depositAddress } from "../shared/deposit-address";

// Zamówienia Premium w stablecoinach (Etap 10). Cena, okres i kwota pochodzą wyłącznie z bazy.
// Ten moduł nie zapisuje wpłat i nie nadaje Premium: robią to osobne role w bazie.

type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Array<Record<string, any>>>;
/** RPC do monitora wpłat (entrypoint BillingWatchRpc). */
export interface BillingWatchBinding { watch(order: { id: string; address: string; chain_id: number; created_at: number; expires_at: number }): Promise<{ ok: boolean }> }
interface Context {
  json: (body: unknown, status?: number) => Response;
  error: (status: number, code: string, message: string) => Response;
  readJson: () => Promise<unknown>;
  userId: string;
  enabled: boolean;
  xpub?: string;
  monitor?: BillingWatchBinding;
}

/** Każda inna wartość niż "true" i "admin" wyłącza płatności. */
export const billingMode = (env: { BILLING_ENABLED?: string }): "off" | "admin" | "all" => env.BILLING_ENABLED === "true" ? "all" : env.BILLING_ENABLED === "admin" ? "admin" : "off";

const ORDER_PATH = /^\/billing\/orders\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
export const isBillingRoute = (path: string) => path === "/billing/options" || path === "/billing/orders" || ORDER_PATH.test(path);

const REFUSALS: Record<string, [number, string]> = {
  plan_unavailable: [400, "This plan is not available"],
  asset_unavailable: [400, "This currency and network are not available"],
  already_lifetime: [409, "Lifetime Premium is already active"],
  too_many_orders: [429, "Too many open orders"],
  statement_outdated: [409, "The statement has changed, please read it again"],
};

/** Kwota dla człowieka bez liczb zmiennoprzecinkowych: 19990000 przy 6 miejscach = "19.99". */
export function formatUnits(units: string, decimals: number): string {
  if (!/^\d+$/.test(units)) throw new Error("units_invalid");
  const padded = units.padStart(decimals + 1, "0");
  const fraction = padded.slice(-decimals).replace(/0+$/, "").padEnd(2, "0");
  return `${padded.slice(0, -decimals)}.${fraction}`;
}

function view(row: Record<string, any>, xpub: string) {
  const address = checksumAddress(row.address);
  // Ostatnia kontrola przed pokazaniem: adres z bazy musi wynikać z klucza portfela. Podmieniony wiersz nie wyjdzie na stronę.
  if (address !== depositAddress(xpub, Number(row.address_index))) throw new Error("deposit_address_mismatch");
  const missing = BigInt(row.amount_units) - BigInt(row.received_units);
  return {
    id: row.id, plan: row.plan, status: row.status, needs_review: row.status === "manual_review",
    asset: row.asset, symbol: row.symbol, network: row.network, chain_id: Number(row.chain_id), contract: checksumAddress(row.contract), address,
    amount: formatUnits(row.amount_units, row.decimals), amount_units: row.amount_units,
    received: formatUnits(row.received_units, row.decimals), missing: formatUnits(String(missing > 0n ? missing : 0n), row.decimals),
    created_at: row.created_at, expires_at: row.expires_at, paid_at: row.paid_at,
  };
}

/** „Ktoś płaci”: monitor sprawdza ten adres częściej. Błąd nie psuje zamówienia: adres i tak trafi do okresowych kontroli. */
async function watch(ctx: Context, row: Record<string, any>) {
  if (row.status === "paid") return;
  const at = (value: unknown) => Math.floor(new Date(value as string).getTime() / 1000);
  try { await ctx.monitor?.watch({ id: row.id, address: row.address, chain_id: Number(row.chain_id), created_at: at(row.created_at), expires_at: at(row.expires_at) }); }
  catch (error) { console.error(JSON.stringify({ event: "billing_watch_failed", order: row.id, message: error instanceof Error ? error.message : String(error) })); }
}

export async function handleBilling(request: Request, url: URL, sql: Sql, ctx: Context): Promise<Response> {
  if (!ctx.enabled) return ctx.error(404, "not_found", "Not found");
  if (!ctx.xpub) return ctx.error(503, "billing_not_configured", "Payments are not configured");
  const send = (body: unknown, status = 200) => {
    const response = ctx.json(body, status);
    response.headers.set("cache-control", "no-store");
    return response;
  };

  if (url.pathname === "/billing/options" && request.method === "GET") {
    const plans = await sql`SELECT code, price_cents, period_days FROM billing.plans WHERE active ORDER BY price_cents`;
    const assets = await sql`SELECT id, symbol, network, chain_id FROM billing.assets WHERE enabled ORDER BY symbol, network`;
    // Klient widzi dokładnie tę treść, którą zapisze baza. Bez treści w jego języku pokazujemy angielską.
    const wanted = url.searchParams.get("lang") ?? "pl", lang = /^[a-z]{2}$/.test(wanted) ? wanted : "en";
    const [consent] = await sql`SELECT version, lang, body AS text FROM billing.statements WHERE kind = 'immediate_delivery' AND active AND lang IN (${lang}, 'en') ORDER BY (lang = ${lang}) DESC LIMIT 1`;
    const [terms] = await sql`SELECT version, lang FROM billing.statements WHERE kind = 'terms' AND active AND lang IN (${lang}, 'en') ORDER BY (lang = ${lang}) DESC LIMIT 1`;
    if (!consent || !terms) return ctx.error(503, "billing_not_configured", "Payments are not configured");
    return send({ plans, assets: assets.map((a) => ({ ...a, chain_id: Number(a.chain_id) })), consent, terms });
  }
  if (url.pathname === "/billing/orders" && request.method === "GET") {
    const rows = await sql`SELECT * FROM billing.user_orders(${ctx.userId}::uuid)`;
    return send({ orders: rows.map((r) => view(r, ctx.xpub!)) });
  }
  const single = url.pathname.match(ORDER_PATH);
  if (single && request.method === "GET") {
    const [row] = await sql`SELECT * FROM billing.user_orders(${ctx.userId}::uuid, ${single[1]}::uuid)`;
    if (!row) return ctx.error(404, "order_not_found", "Order not found");
    const order = view(row, ctx.xpub);
    await watch(ctx, row);
    return send({ order });
  }
  if (url.pathname === "/billing/orders" && request.method === "POST") {
    const body = await ctx.readJson() as Record<string, unknown> | null;
    const plan = body?.plan, asset = body?.asset;
    if (typeof plan !== "string" || typeof asset !== "string" || !/^[a-z]{1,20}$/.test(plan) || !/^[a-z0-9-]{1,40}$/.test(asset)) {
      return ctx.error(400, "invalid_order", "Choose a plan, currency and network");
    }
    // Zgoda musi być wyraźna: samo true, a nie „coś, co wygląda na prawdę”. Bez niej nie ma zamówienia.
    const { consent, consent_version: consentVersion, terms_version: termsVersion, lang } = body as Record<string, unknown>;
    if (consent !== true) return ctx.error(400, "consent_required", "Consent to immediate delivery is required");
    if (typeof consentVersion !== "string" || typeof termsVersion !== "string" || typeof lang !== "string" || !/^[a-z]{2}$/.test(lang)) return ctx.error(400, "consent_required", "Consent to immediate delivery is required");
    try {
      const [ready] = await sql`SELECT * FROM billing.prepare_order(${ctx.userId}::uuid, ${plan}, ${asset})`;
      let id = ready.existing_order as string | null;
      const created = !id;
      if (!id) {
        const address = depositAddress(ctx.xpub, Number(ready.address_index));
        const [row] = await sql`SELECT billing.create_order(${ctx.userId}::uuid, ${plan}, ${asset}, ${ready.address_index}::bigint, ${address}, ${consentVersion}, ${termsVersion}, ${lang}) AS id`;
        id = row.id as string;
      } else await sql`SELECT billing.accept_statements(${ctx.userId}::uuid, ${id}::uuid, ${consentVersion}, ${termsVersion}, ${lang})`;
      const [row] = await sql`SELECT * FROM billing.user_orders(${ctx.userId}::uuid, ${id}::uuid)`;
      const order = view(row, ctx.xpub);
      await watch(ctx, row);
      return send({ order }, created ? 201 : 200);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const refusal = Object.hasOwn(REFUSALS, code) ? REFUSALS[code] : null;
      if (refusal) return ctx.error(refusal[0], code, refusal[1]);
      throw error;
    }
  }
  return ctx.error(405, "method_not_allowed", "Method not allowed");
}
