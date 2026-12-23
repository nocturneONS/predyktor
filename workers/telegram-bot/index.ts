// predyktor-telegram-bot — bot @owltipsbot dla alertów Owltips.
//
// Publiczne wejście: tylko POST /telegram/webhook z nagłówkiem sekretu Telegrama.
// Wszystko inne (kody łączenia, preferencje, wysyłka) jest dostępne wyłącznie
// przez RPC (AlertsRpc) z innych Workerów konta: user-api i odds-orchestrator.
// Token bota jest sekretem Workera TELEGRAM_BOT_TOKEN wpisanym przez właściciela.
import { WorkerEntrypoint } from "cloudflare:workers";
import { readMarketValueFromSnapshots } from "../shared/market-value";
import { readDroppingOddsFromSnapshots } from "../shared/dropping-odds";
import { readMarketMovesFromSnapshots } from "../shared/market-move";
import { trackRows, trackValue } from "./value-track";
import {
  allowance, DEFAULT_PREFS, dropCandidates, dropDigest, moveCandidates, moveDigest, inQuietHours, newLinkCode, normalizePrefs,
  newsMessage, prefsSummary, valueCandidates, valueDigest, webhookSecret, type AlertPrefs, type Plan,
} from "./lib";

export interface Env {
  DB: D1Database;
  PUBLIC_SNAPSHOTS: R2Bucket;
  TELEGRAM_BOT_TOKEN?: string;
  BOT_USERNAME: string;
  WEBHOOK_URL: string;
  // Informacje prasowe: pobieranie kanałów po każdej partii kursów (RPC do predyktor-news).
  NEWS?: { collect(): Promise<Record<string, unknown>> };
}

const LINK_TTL_MS = 15 * 60e3;
const DAY_MS = 86400e3;

async function tg(env: Env, method: string, body: unknown): Promise<{ ok: boolean; status: number; description?: string; result?: any }> {
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({})) as any;
  return { ok: Boolean(j.ok), status: r.status, description: j.description, result: j.result };
}

const send = (env: Env, chatId: string, text: string) =>
  tg(env, "sendMessage", { chat_id: chatId, text, parse_mode: "HTML", link_preview_options: { is_disabled: true } });

async function ensureWebhook(env: Env): Promise<{ ok: boolean; changed?: boolean; error?: string }> {
  if (!env.TELEGRAM_BOT_TOKEN) return { ok: false, error: "token_missing" };
  const secret = await webhookSecret(env.TELEGRAM_BOT_TOKEN);
  const marker = `${env.WEBHOOK_URL}#${secret.slice(0, 8)}`;
  const row = await env.DB.prepare("SELECT v FROM bot_state WHERE k = 'webhook'").first<{ v: string }>();
  if (row?.v === marker) return { ok: true, changed: false };
  const r = await tg(env, "setWebhook", { url: env.WEBHOOK_URL, secret_token: secret, allowed_updates: ["message"], drop_pending_updates: true });
  if (!r.ok) return { ok: false, error: `setWebhook_${r.status}` };
  await tg(env, "setMyCommands", { commands: [
    { command: "status", description: "Jakie alerty dostajesz" },
    { command: "stop", description: "Wyłącz alerty" },
    { command: "help", description: "Pomoc" },
  ] });
  await env.DB.prepare("INSERT INTO bot_state (k, v) VALUES ('webhook', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(marker).run();
  return { ok: true, changed: true };
}

type SubRow = { auth_user_id: string; chat_id: string | null; plan: string; is_owner: number; prefs: string; active: number; linked_at: number | null };
const prefsOf = (row: SubRow | null) => normalizePrefs(row ? JSON.parse(row.prefs) : DEFAULT_PREFS);
const planOf = (p: unknown): Plan => (p === "premium" ? "premium" : "free");

const HELP = "To bot alertów Owltips.\n\nPołącz go z kontem na stronie Owltips → <b>Alerty Telegram</b> → „Połącz”. Tam wybierzesz, jakie sygnały chcesz dostawać.\n\n/status — Twoje ustawienia\n/stop — wyłącz alerty";

async function handleUpdate(env: Env, update: any): Promise<void> {
  const msg = update?.message;
  const chatId = msg?.chat?.id;
  const text: string = typeof msg?.text === "string" ? msg.text.trim() : "";
  if (!chatId || msg?.chat?.type !== "private" || !text.startsWith("/")) return;
  const chat = String(chatId);
  const [cmd, arg] = text.split(/\s+/, 2);
  const now = Date.now();

  if (cmd === "/start" && arg) {
    const code = await env.DB.prepare("SELECT * FROM link_codes WHERE code = ?").bind(arg).first<any>();
    if (!code || code.used_at || code.expires_at < now) {
      await send(env, chat, "Ten link wygasł albo został już użyty. Wygeneruj nowy na stronie Owltips → Alerty Telegram.");
      return;
    }
    const existing = await env.DB.prepare("SELECT * FROM subscriptions WHERE auth_user_id = ?").bind(code.auth_user_id).first<SubRow>();
    const prefs = prefsOf(existing);
    await env.DB.batch([
      env.DB.prepare("UPDATE link_codes SET used_at = ? WHERE code = ?").bind(now, arg),
      // Jeden czat = jedno konto: odłącz ten czat od innego konta, jeśli był podłączony.
      env.DB.prepare("UPDATE subscriptions SET chat_id = NULL, active = 0, updated_at = ? WHERE chat_id = ? AND auth_user_id <> ?").bind(now, chat, code.auth_user_id),
      env.DB.prepare(`INSERT INTO subscriptions (auth_user_id, chat_id, plan, is_owner, prefs, active, linked_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 1, ?, ?)
        ON CONFLICT(auth_user_id) DO UPDATE SET chat_id = excluded.chat_id, plan = excluded.plan, is_owner = excluded.is_owner,
          active = 1, linked_at = excluded.linked_at, updated_at = excluded.updated_at`)
        .bind(code.auth_user_id, chat, planOf(code.plan), code.is_owner ? 1 : 0, JSON.stringify(prefs), now, now),
    ]);
    await send(env, chat, `<b>Połączono z kontem Owltips.</b>\n\n${prefsSummary(prefs)}\n\nUstawienia zmienisz na stronie w zakładce Alerty Telegram. /stop wyłącza alerty.`);
    return;
  }
  const sub = await env.DB.prepare("SELECT * FROM subscriptions WHERE chat_id = ?").bind(chat).first<SubRow>();
  if (cmd === "/stop") {
    if (sub) await env.DB.prepare("UPDATE subscriptions SET active = 0, updated_at = ? WHERE chat_id = ?").bind(now, chat).run();
    await send(env, chat, "Alerty wyłączone. Włączysz je ponownie na stronie Owltips → Alerty Telegram.");
    return;
  }
  if (cmd === "/status" && sub) {
    await send(env, chat, `${sub.active ? "<b>Alerty włączone.</b>" : "<b>Alerty wyłączone.</b>"}\n\n${prefsSummary(prefsOf(sub))}`);
    return;
  }
  await send(env, chat, HELP);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== "POST" || url.pathname !== "/telegram/webhook" || !env.TELEGRAM_BOT_TOKEN) return new Response("not found", { status: 404 });
    const expected = await webhookSecret(env.TELEGRAM_BOT_TOKEN);
    if (request.headers.get("x-telegram-bot-api-secret-token") !== expected) return new Response("forbidden", { status: 403 });
    const update = await request.json().catch(() => null);
    try { await handleUpdate(env, update); } catch (e) { console.error(JSON.stringify({ event: "telegram_update_failed", error: String((e as Error)?.message ?? e).slice(0, 200) })); }
    return new Response("ok");
  },
};

/** RPC dla user-api i odds-orchestrator. Uwierzytelnienie użytkownika robi user-api. */
export class AlertsRpc extends WorkerEntrypoint<Env> {
  async createLinkCode(authUserId: string, plan: string, isOwner: boolean) {
    const hook = await ensureWebhook(this.env);
    if (!hook.ok) return { ok: false, error: hook.error };
    const code = newLinkCode();
    const expires = Date.now() + LINK_TTL_MS;
    await this.env.DB.batch([
      this.env.DB.prepare("DELETE FROM link_codes WHERE expires_at < ? OR auth_user_id = ?").bind(Date.now() - DAY_MS, authUserId),
      this.env.DB.prepare("INSERT INTO link_codes (code, auth_user_id, plan, is_owner, expires_at) VALUES (?, ?, ?, ?, ?)").bind(code, authUserId, planOf(plan), isOwner ? 1 : 0, expires),
    ]);
    return { ok: true, url: `https://t.me/${this.env.BOT_USERNAME}?start=${code}`, expires_at: new Date(expires).toISOString() };
  }

  async getStatus(authUserId: string) {
    const row = await this.env.DB.prepare("SELECT * FROM subscriptions WHERE auth_user_id = ?").bind(authUserId).first<SubRow>();
    return { ok: true, bot: `@${this.env.BOT_USERNAME}`, configured: Boolean(this.env.TELEGRAM_BOT_TOKEN),
      linked: Boolean(row?.chat_id), active: Boolean(row?.active && row?.chat_id), prefs: prefsOf(row),
      linked_at: row?.linked_at ? new Date(row.linked_at).toISOString() : null };
  }

  async updatePrefs(authUserId: string, input: unknown, plan: string, isOwner: boolean, active?: boolean) {
    const row = await this.env.DB.prepare("SELECT * FROM subscriptions WHERE auth_user_id = ?").bind(authUserId).first<SubRow>();
    const prefs: AlertPrefs = normalizePrefs(input, prefsOf(row));
    const nextActive = row?.chat_id ? (typeof active === "boolean" ? active : Boolean(row.active)) : false;
    await this.env.DB.prepare(`INSERT INTO subscriptions (auth_user_id, plan, is_owner, prefs, active, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(auth_user_id) DO UPDATE SET plan = excluded.plan, is_owner = excluded.is_owner, prefs = excluded.prefs, active = excluded.active, updated_at = excluded.updated_at`)
      .bind(authUserId, planOf(plan), isOwner ? 1 : 0, JSON.stringify(prefs), nextActive ? 1 : 0, Date.now()).run();
    return { ok: true, prefs, active: nextActive };
  }

  async unlink(authUserId: string) {
    const row = await this.env.DB.prepare("SELECT chat_id FROM subscriptions WHERE auth_user_id = ?").bind(authUserId).first<{ chat_id: string | null }>();
    await this.env.DB.prepare("UPDATE subscriptions SET chat_id = NULL, active = 0, updated_at = ? WHERE auth_user_id = ?").bind(Date.now(), authUserId).run();
    if (row?.chat_id && this.env.TELEGRAM_BOT_TOKEN) await send(this.env, row.chat_id, "Konto Owltips zostało odłączone od tego czatu. Alerty nie będą już wysyłane.");
    return { ok: true };
  }

  /** Wiersze śledzenia Value Bets (od daty startu meczu), dla panelu admina w User API. */
  async valueTrackRows(sinceMs: number, limit: number) {
    const since = Number.isFinite(Number(sinceMs)) ? Number(sinceMs) : 0;
    const n = Math.min(Math.max(Math.trunc(Number(limit) || 0), 1), 2000);
    return { ok: true, rows: await trackRows(this.env.DB, since, n) };
  }

  // 22.12.2026: usunięcie konta Owltips — kasuje powiązanie, kody i historię wysłanych alertów tego użytkownika.
  async forgetUser(authUserId: string) {
    if (typeof authUserId !== "string" || !/^[0-9a-f-]{36}$/i.test(authUserId)) return { ok: false };
    const row = await this.env.DB.prepare("SELECT chat_id FROM subscriptions WHERE auth_user_id = ?").bind(authUserId).first<{ chat_id: string | null }>();
    await this.env.DB.batch([
      this.env.DB.prepare("DELETE FROM subscriptions WHERE auth_user_id = ?").bind(authUserId),
      this.env.DB.prepare("DELETE FROM link_codes WHERE auth_user_id = ?").bind(authUserId),
      this.env.DB.prepare("DELETE FROM sent WHERE auth_user_id = ?").bind(authUserId),
    ]);
    if (row?.chat_id && this.env.TELEGRAM_BOT_TOKEN) await send(this.env, row.chat_id, "Konto Owltips zostało usunięte. Alerty nie będą już wysyłane.");
    return { ok: true };
  }

  async sendTest(authUserId: string) {
    const row = await this.env.DB.prepare("SELECT * FROM subscriptions WHERE auth_user_id = ?").bind(authUserId).first<SubRow>();
    if (!row?.chat_id || !this.env.TELEGRAM_BOT_TOKEN) return { ok: false, error: "not_linked" };
    const r = await send(this.env, row.chat_id, `<b>Test alertów Owltips</b>\n\nPołączenie działa.\n\n${prefsSummary(prefsOf(row))}`);
    return { ok: r.ok, error: r.ok ? undefined : `telegram_${r.status}` };
  }

  /** Alert po publikacji informacji prasowej przez admina (user-api). */
  async notifyNews(item: { id: string; type_label: string; summary: string; source: string; url: string; match_label: string | null; event_start: string | null }) {
    const env = this.env;
    if (!env.TELEGRAM_BOT_TOKEN || !item?.id) return { ok: false, error: "not_configured" };
    const subs = (await env.DB.prepare("SELECT * FROM subscriptions WHERE active = 1 AND chat_id IS NOT NULL").all<SubRow>()).results ?? [];
    const now = new Date();
    const key = `n|${item.id}`;
    let sent = 0, skipped = 0;
    for (const sub of subs) {
      const prefs = prefsOf(sub);
      if (!prefs.news?.enabled || inQuietHours(prefs, now)) { skipped += 1; continue; }
      const dup = await env.DB.prepare("SELECT 1 FROM sent WHERE auth_user_id = ? AND dedupe_key = ?").bind(sub.auth_user_id, key).first();
      if (dup) continue;
      const n24 = (await env.DB.prepare("SELECT COUNT(*) AS n FROM sent WHERE auth_user_id = ? AND kind = 'news' AND sent_at > ?").bind(sub.auth_user_id, Date.now() - DAY_MS).first<{ n: number }>())?.n ?? 0;
      if (allowance(planOf(sub.plan), Boolean(sub.is_owner), "news", Number(n24)) <= 0) { skipped += 1; continue; }
      const r = await send(env, sub.chat_id!, newsMessage(item));
      if (!r.ok) { if (r.status === 403) await env.DB.prepare("UPDATE subscriptions SET active = 0, updated_at = ? WHERE auth_user_id = ?").bind(Date.now(), sub.auth_user_id).run(); continue; }
      await env.DB.prepare("INSERT OR IGNORE INTO sent (auth_user_id, dedupe_key, kind, sent_at) VALUES (?, ?, 'news', ?)").bind(sub.auth_user_id, key, Date.now()).run();
      sent += 1;
    }
    console.log(JSON.stringify({ event: "telegram_news_sent", id: item.id, sent, skipped }));
    return { ok: true, sent, skipped };
  }

  /** Wywoływane przez odds-orchestrator po opublikowaniu nowej partii kursów. */
  async dispatch() {
    const env = this.env;
    const news = env.NEWS ? await env.NEWS.collect().catch((e: unknown) => ({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 120) })) : null;
    // 22.12.2026: śledzenie skuteczności Value Bets (niezależne od subskrybentów i tokenu bota).
    const tracking = await trackValue(env.DB, env.PUBLIC_SNAPSHOTS).catch((e: unknown) => ({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 120) }));
    console.log(JSON.stringify({ event: "value_tracking", ...tracking }));
    if (!env.TELEGRAM_BOT_TOKEN) return { ok: true, skipped: "token_missing", news, tracking };
    await ensureWebhook(env).catch(() => null);
    const subs = (await env.DB.prepare("SELECT * FROM subscriptions WHERE active = 1 AND chat_id IS NOT NULL").all<SubRow>()).results ?? [];
    if (!subs.length) return { ok: true, subscribers: 0, news, tracking };
    const now = new Date();
    const [valueSnap, dropSnap, moveSnap] = await Promise.all([readMarketValueFromSnapshots(env.PUBLIC_SNAPSHOTS, now), readDroppingOddsFromSnapshots(env.PUBLIC_SNAPSHOTS, now), readMarketMovesFromSnapshots(env.PUBLIC_SNAPSHOTS, now)]);
    const valueEvents = valueSnap.ok ? valueSnap.events : [];
    const dropEvents = dropSnap.ok ? dropSnap.events : [];
    const moveEvents = moveSnap.ok ? moveSnap.events : [];
    const summary = { ok: true, subscribers: subs.length, quiet: 0, value_sent: 0, dropping_sent: 0, move_sent: 0, deactivated: 0, errors: 0 };
    for (const sub of subs) {
      const prefs = prefsOf(sub);
      if (inQuietHours(prefs, now)) { summary.quiet += 1; continue; }
      const plan = planOf(sub.plan), owner = Boolean(sub.is_owner);
      for (const kind of ["value", "dropping", "move"] as const) {
        const candidates: Array<{ key: string }> = kind === "value" ? valueCandidates(valueEvents, prefs) : kind === "dropping" ? dropCandidates(dropEvents, prefs) : moveCandidates(moveEvents, prefs);
        if (!candidates.length) continue;
        const keys = candidates.map((c) => c.key);
        const already = new Set<string>();
        for (let i = 0; i < keys.length; i += 50) {
          const part = keys.slice(i, i + 50);
          const rows = (await env.DB.prepare(`SELECT dedupe_key FROM sent WHERE auth_user_id = ? AND dedupe_key IN (${part.map(() => "?").join(",")})`)
            .bind(sub.auth_user_id, ...part).all<{ dedupe_key: string }>()).results ?? [];
          rows.forEach((r) => already.add(r.dedupe_key));
        }
        const fresh = candidates.filter((c) => !already.has(c.key));
        if (!fresh.length) continue;
        const sent24 = (await env.DB.prepare("SELECT COUNT(*) AS n FROM sent WHERE auth_user_id = ? AND kind = ? AND sent_at > ?")
          .bind(sub.auth_user_id, kind, Date.now() - DAY_MS).first<{ n: number }>())?.n ?? 0;
        const room = allowance(plan, owner, kind, Number(sent24));
        if (room <= 0) continue;
        const batch = fresh.slice(0, room);
        const more = fresh.length - batch.length;
        const text = kind === "value" ? valueDigest(batch as any, more) : kind === "dropping" ? dropDigest(batch as any, more) : moveDigest(batch as any, more);
        const r = await send(env, sub.chat_id!, text);
        if (!r.ok) {
          if (r.status === 403) { await env.DB.prepare("UPDATE subscriptions SET active = 0, updated_at = ? WHERE auth_user_id = ?").bind(Date.now(), sub.auth_user_id).run(); summary.deactivated += 1; break; }
          summary.errors += 1; continue;
        }
        await env.DB.batch(batch.map((c) => env.DB.prepare("INSERT OR IGNORE INTO sent (auth_user_id, dedupe_key, kind, sent_at) VALUES (?, ?, ?, ?)").bind(sub.auth_user_id, c.key, kind, Date.now())));
        if (kind === "value") summary.value_sent += batch.length; else if (kind === "dropping") summary.dropping_sent += batch.length; else summary.move_sent += batch.length;
      }
    }
    await env.DB.prepare("DELETE FROM sent WHERE sent_at < ?").bind(Date.now() - 14 * DAY_MS).run();
    console.log(JSON.stringify({ event: "telegram_alerts_dispatched", ...summary }));
    return { ...summary, news };
  }
}
