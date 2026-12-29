import { checksumAddress, depositAddress } from "../shared/deposit-address";
import { formatUnits } from "./billing";

// Panel admina: zamówienia Premium, wpłaty i ręczne sprawdzanie (Etap 10). Odczyt przez rolę admina; decyzje tylko przez billing.admin_resolve.
type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Array<Record<string, any>>>;
interface Context { json: (body: unknown, status?: number) => Response; error: (status: number, code: string, message: string) => Response; readJson: () => Promise<unknown>; userId: string; enabled: boolean; mode?: string; xpub?: string }

const ONE = /^\/admin\/billing\/orders\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/resolve)?$/i;
export const isBillingAdminRoute = (path: string) => path === "/admin/billing/orders" || path === "/admin/billing/wallet" || ONE.test(path);
const FILTERS = new Set(["review", "open", "paid", "expired", "all"]);
const REFUSALS: Record<string, [number, string]> = {
  note_required: [400, "Wpisz krótki powód."], action_invalid: [400, "Nieznana decyzja."], order_not_found: [404, "Nie ma takiego zamówienia."],
  already_paid: [409, "To zamówienie jest już opłacone."], no_confirmed_payment: [409, "Do tego zamówienia nie dotarła żadna potwierdzona wpłata."],
  already_lifetime: [409, "To konto ma już Premium dożywotni."], user_not_found: [409, "Konto zostało usunięte."], admin_required: [403, "Tylko administrator."],
};

const view = (r: Record<string, any>) => ({
  id: r.id, email: r.email, nickname: r.display_name, plan: r.plan_code, symbol: r.symbol, network: r.network, status: r.status, late: r.late, manual_grant: r.manual_grant,
  amount: formatUnits(r.amount_units, r.decimals), received: formatUnits(r.received_units, r.decimals), address: checksumAddress(r.address), address_index: Number(r.address_index),
  review_reason: r.review_reason, reviewed_at: r.reviewed_at, review_note: r.review_note, created_at: r.created_at, expires_at: r.expires_at, paid_at: r.paid_at,
});

export async function handleBillingAdmin(request: Request, url: URL, sql: Sql, ctx: Context): Promise<Response> {
  // Pierwsze adresy kasy do porównania z ekranem Trezora. Działa przed włączeniem płatności, bo sprawdza się je wcześniej. Samego klucza nie pokazujemy.
  if (url.pathname === "/admin/billing/wallet") {
    if (request.method !== "GET") return ctx.error(405, "method_not_allowed", "Method not allowed");
    let addresses: Array<{ path: string; address: string }> = [], problem: string | null = ctx.xpub ? null : "missing";
    try { if (ctx.xpub) addresses = [0, 1, 2].map((i) => ({ path: `m/44'/60'/0'/0/${i}`, address: depositAddress(ctx.xpub!, i) })); }
    catch (error) { problem = error instanceof Error ? error.message : "deposit_xpub_invalid"; }
    const r = ctx.json({ mode: ctx.mode ?? "off", problem, addresses }); r.headers.set("cache-control", "no-store"); return r;
  }
  if (!ctx.enabled) return ctx.error(404, "billing_disabled", "Płatności są wyłączone.");
  const send = (body: unknown, status = 200) => { const r = ctx.json(body, status); r.headers.set("cache-control", "no-store"); return r; };
  const one = url.pathname.match(ONE);

  if (!one && request.method === "GET") {
    const wanted = url.searchParams.get("filter") ?? "review", filter = FILTERS.has(wanted) ? wanted : "review";
    // Szukanie: e-mail, pseudonim, numer zamówienia, adres wpłaty albo numer transakcji. Znaki wzorca LIKE są zwykłym tekstem.
    const text = (url.searchParams.get("q") ?? "").trim().slice(0, 100), like = text ? "%" + text.replace(/[\\%_]/g, "\\$&") + "%" : null;
    const rows = await sql`
      SELECT o.id::text AS id, p.email, p.display_name, o.plan_code, a.symbol, a.network, a.decimals, o.amount_units::text AS amount_units, o.received_units::text AS received_units, o.address, o.address_index,
             CASE WHEN o.status = 'pending' AND o.expires_at <= now() THEN 'expired' ELSE o.status END AS status, o.late, o.manual_grant, o.review_reason, o.reviewed_at, o.review_note, o.created_at, o.expires_at, o.paid_at
      FROM billing.orders o JOIN billing.assets a ON a.id = o.asset_id LEFT JOIN app_private.user_profiles p ON p.auth_user_id = o.auth_user_id
      WHERE CASE ${filter}::text WHEN 'review' THEN o.review_reason IS NOT NULL AND o.reviewed_at IS NULL WHEN 'paid' THEN o.status = 'paid'
              WHEN 'open' THEN o.status IN ('confirming', 'partially_paid') OR (o.status = 'pending' AND o.expires_at > now())
              WHEN 'expired' THEN o.status = 'expired' OR (o.status = 'pending' AND o.expires_at <= now()) ELSE true END
        AND (${like}::text IS NULL OR p.email ILIKE ${like} OR p.display_name ILIKE ${like} OR o.id::text ILIKE ${like} OR o.address ILIKE ${like}
             OR EXISTS (SELECT 1 FROM billing.transfers t WHERE t.order_id = o.id AND t.tx_hash ILIKE ${like}))
      ORDER BY o.created_at DESC LIMIT 200`;
    // Kwartał kalendarzowy w Polsce: limit działalności nierejestrowanej liczy się kwartalnie. Przychód to cena zamówienia, nie nadpłata.
    const [sum] = await sql`
      SELECT count(*) FILTER (WHERE review_reason IS NOT NULL AND reviewed_at IS NULL)::int AS review,
             count(*) FILTER (WHERE status = 'paid' AND paid_at >= q.start)::int AS quarter_count,
             COALESCE(sum(o.amount_units / 10::numeric ^ a.decimals) FILTER (WHERE status = 'paid' AND paid_at >= q.start), 0)::numeric(20,2)::text AS quarter_usd,
             (SELECT count(*) FROM billing.orders x LEFT JOIN billing.confirmations c ON c.order_id = x.id WHERE x.status = 'paid' AND c.sent_at IS NULL)::int AS unconfirmed,
             (SELECT max(created_at) FROM billing.backups) AS last_backup_at
      FROM billing.orders o JOIN billing.assets a ON a.id = o.asset_id, (SELECT date_trunc('quarter', now() AT TIME ZONE 'Europe/Warsaw') AT TIME ZONE 'Europe/Warsaw' AS start) q`;
    return send({ filter, orders: rows.map(view), summary: sum });
  }
  if (one && !one[2] && request.method === "GET") {
    const id = one[1];
    const [transfers, events, consents, [confirmation]] = await Promise.all([
      sql`SELECT t.chain_id::int AS chain_id, t.tx_hash, t.from_address, t.status, t.kind, t.block_time, t.amount_units::text AS amount_units, a.symbol, a.network, a.decimals
          FROM billing.transfers t LEFT JOIN billing.assets a ON a.chain_id = t.chain_id AND a.contract = t.contract WHERE t.order_id = ${id}::uuid ORDER BY t.id`,
      sql`SELECT type, data, created_at FROM billing.events WHERE order_id = ${id}::uuid ORDER BY id`,
      sql`SELECT c.kind, c.version, c.lang, c.accepted_at, CASE WHEN c.kind = 'immediate_delivery' THEN s.body END AS body
          FROM billing.consents c JOIN billing.statements s USING (kind, version, lang) WHERE c.order_id = ${id}::uuid ORDER BY c.id`,
      sql`SELECT sent_at, attempts, last_error FROM billing.confirmations WHERE order_id = ${id}::uuid`,
    ]);
    if (!events.length) return ctx.error(404, "order_not_found", "Nie ma takiego zamówienia.");
    return send({ transfers: transfers.map(({ amount_units, decimals, ...t }) => ({ ...t, amount: formatUnits(amount_units, decimals ?? 6) })), events, consents, confirmation: confirmation ?? null });
  }
  if (one?.[2] && request.method === "POST") {
    const body = await ctx.readJson() as Record<string, unknown> | null;
    if (typeof body?.action !== "string" || typeof body.note !== "string") return ctx.error(400, "invalid_decision", "Wybierz decyzję i wpisz powód.");
    try {
      const [row] = await sql`SELECT billing.admin_resolve(${one[1]}::uuid, ${body.action}, ${body.note}, ${ctx.userId}::uuid) AS status`;
      return send({ status: row.status });
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      if (Object.hasOwn(REFUSALS, code)) return ctx.error(REFUSALS[code][0], code, REFUSALS[code][1]);
      throw error;
    }
  }
  return ctx.error(405, "method_not_allowed", "Method not allowed");
}
