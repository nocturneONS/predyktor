// predyktor-telegram-bot — bot @owltipsbot dla alertów Owltips.
//
// Publiczne wejście: tylko POST /telegram/webhook z nagłówkiem sekretu Telegrama.
// Wszystko inne (kody łączenia, preferencje, wysyłka) jest dostępne wyłącznie
// przez RPC (AlertsRpc) z innych Workerów konta: user-api i odds-orchestrator.
// Token bota jest sekretem Workera TELEGRAM_BOT_TOKEN wpisanym przez właściciela.
import { HOME_COUNTRY, type Country } from "../shared/bookmakers";
import { alertRegion, dropsWithoutBooks, savedRegion } from "../shared/region";
import { readTennisDrops } from "../shared/tennis-country";
import { WorkerEntrypoint } from "cloudflare:workers";
import { readDroppingOddsFromSnapshots, type DroppingOddsEvent } from "../shared/dropping-odds";
import { readFootballDrops } from "../shared/football-drops";
import { readUsDrops } from "../shared/us-drops";
import { trackRows, trackValue } from "./value-track";
import {
  DEFAULT_PREFS, dropCandidates, dropDigest, inQuietHours, MAX_PER_DIGEST, newLinkCode, normalizePrefs,
  prefsSummary, tipCandidates, tipDigest, webhookSecret, type AlertPrefs, type NewTip,
} from "./lib";
import { appLang, langOf, LANGS, line, readerOf, words, type Lang, type Reader } from "./lang";

export interface Env {
  DB: D1Database;
  PUBLIC_SNAPSHOTS: R2Bucket;
  TELEGRAM_BOT_TOKEN?: string;
  BOT_USERNAME: string;
  WEBHOOK_URL: string;
  // Informacje prasowe: pobieranie kanałów po każdej partii kursów (RPC do predyktor-news).
  NEWS?: { collect(): Promise<Record<string, unknown>> };
  // Kto ma teraz Premium (RPC do user-api). Plan z chwili połączenia nie wystarcza: Premium może wygasnąć.
  ACCESS?: { premiumUsers(ids: string[]): Promise<{ ok: boolean; ids: string[]; locales?: Record<string, string>; zones?: Record<string, string> }>; newTips?(): Promise<{ ok: boolean; tips: NewTip[] }> };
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
  const marker = `${env.WEBHOOK_URL}#${secret.slice(0, 8)}#langs`;
  const row = await env.DB.prepare("SELECT v FROM bot_state WHERE k = 'webhook'").first<{ v: string }>();
  if (row?.v === marker) return { ok: true, changed: false };
  const r = await tg(env, "setWebhook", { url: env.WEBHOOK_URL, secret_token: secret, allowed_updates: ["message"], drop_pending_updates: true });
  if (!r.ok) return { ok: false, error: `setWebhook_${r.status}` };
  // Menu komend w języku aplikacji Telegram; bez kodu języka angielskie, dla wszystkich pozostałych.
  for (const lang of LANGS) await tg(env, "setMyCommands", { commands: ["status", "stop", "help"].map((command, i) => ({ command, description: words(lang).commands[i] })), ...(lang === "us" ? {} : { language_code: lang }) });
  await env.DB.prepare("INSERT INTO bot_state (k, v) VALUES ('webhook', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(marker).run();
  return { ok: true, changed: true };
}

type Access = Set<string> & { locales?: Record<string, string>; zones?: Record<string, string> };
/** Konta z Premium i kraje z ustawień albo null, gdy nie da się tego sprawdzić (wtedy nic nie wysyłamy). */
async function premiumOf(env: Env, ids: string[]): Promise<Access | null> {
  try { const r = await env.ACCESS?.premiumUsers(ids); return r?.ok ? Object.assign(new Set(r.ids), { locales: r.locales ?? {}, zones: r.zones ?? {} }) : null; }
  catch (e) { console.error(JSON.stringify({ event: "telegram_access_failed", error: String((e as Error)?.message ?? e).slice(0, 160) })); return null; }
}

const REGION_KEY = "books:", ZONE_KEY = "zone:"; // zone: strefa urządzenia, potrzebna przy ustawieniu „auto”
async function abroadDrops(env: Env, country: Country | null, now: number): Promise<DroppingOddsEvent[]> {
  const scope = country ?? "all", lost = (list: string) => (e: unknown) => { console.error(JSON.stringify({ event: "telegram_drops_failed", scope, list, message: String((e as Error)?.message ?? e).slice(0, 160) })); return [] as DroppingOddsEvent[]; };
  const all = (await Promise.all([readTennisDrops(env.PUBLIC_SNAPSHOTS, scope, now).then((t) => t.events).catch(lost("tennis")), readFootballDrops(env.PUBLIC_SNAPSHOTS, now, scope).catch(lost("football")), readUsDrops(env.PUBLIC_SNAPSHOTS, now, scope).catch(lost("us"))])).flat();
  return country ? all : dropsWithoutBooks(all) as DroppingOddsEvent[];
}
const regions = async (env: Env) => new Map(((await env.DB.prepare("SELECT k, v FROM bot_state WHERE k LIKE 'books:%'").all<{ k: string; v: string }>()).results ?? []).map((r) => [r.k.slice(REGION_KEY.length), savedRegion(r.v)] as const));

type Summary = Record<string, number | boolean>;
type Job = { kind: "dropping" | "tips" | "crowd"; list: Array<{ key: string }>; text: (items: any[], more: number, reader: Reader) => string };
const reader = (id: string, access: Access | null, device: string | null | undefined): Reader => readerOf(langOf(access?.locales?.[id]), access?.zones?.[id], device);
/** Odbiorca pojedynczej wiadomości: język i strefa z ustawień konta. */
async function readerFor(env: Env, id: string, access?: Access | null): Promise<Reader> {
  const [a, row] = await Promise.all([access === undefined ? premiumOf(env, [id]) : access, env.DB.prepare("SELECT v FROM bot_state WHERE k = ?").bind(ZONE_KEY + id).first<{ v: string }>()]); return reader(id, a, row?.v);
}
const devices = async (env: Env) => new Map(((await env.DB.prepare("SELECT k, v FROM bot_state WHERE k LIKE 'zone:%'").all<{ k: string; v: string }>()).results ?? []).map((r) => [r.k.slice(ZONE_KEY.length), r.v] as const));
async function newTips(env: Env): Promise<NewTip[]> {
  try { const r = await env.ACCESS?.newTips?.(); return r?.ok ? r.tips : []; }
  catch (e) { console.error(JSON.stringify({ event: "telegram_new_tips_failed", error: String((e as Error)?.message ?? e).slice(0, 160) })); return []; }
}
/** Typy redakcji i społeczności, tylko Premium (właściciel, 28.12 i 31.12.2026). */
const tipJobs = (tips: NewTip[], prefs: AlertPrefs, paid: boolean): Job[] => [
  ...(paid && prefs.tips.enabled ? [{ kind: "tips" as const, list: tipCandidates(tips, false, prefs.tips.min_yes), text: tipDigest }] : []),
  ...(paid && prefs.crowd.enabled ? [{ kind: "crowd" as const, list: tipCandidates(tips, true, prefs.crowd.min_yes), text: tipDigest }] : []),
];
/** Jedna wiadomość jednego rodzaju; pomija wysłane wcześniej. false: bot zablokowany, subskrypcja wyłączona. */
async function deliver(env: Env, sub: SubRow, { kind, list, text }: Job, summary: Summary, who: Reader): Promise<boolean> {
  if (!list.length) return true;
  const add = (k: string, n = 1) => { summary[k] = Number(summary[k] ?? 0) + n; }, keys = list.map((c) => c.key), already = new Set<string>();
  for (let i = 0; i < keys.length; i += 50) {
    const part = keys.slice(i, i + 50);
    const rows = (await env.DB.prepare(`SELECT dedupe_key FROM sent WHERE auth_user_id = ? AND dedupe_key IN (${part.map(() => "?").join(",")})`)
      .bind(sub.auth_user_id, ...part).all<{ dedupe_key: string }>()).results ?? [];
    rows.forEach((r) => already.add(r.dedupe_key));
  }
  const fresh = list.filter((c) => !already.has(c.key)); if (!fresh.length) return true;
  // Najpierw zajęcie wpisów, potem wysyłka: od 31.12.2026 bota budzi też każdy głos, a dwa wywołania naraz wysłałyby ten sam typ dwa razy.
  const wanted = fresh.slice(0, MAX_PER_DIGEST), taken = await env.DB.batch(wanted.map((c) => env.DB.prepare("INSERT OR IGNORE INTO sent (auth_user_id, dedupe_key, kind, sent_at) VALUES (?, ?, ?, ?)").bind(sub.auth_user_id, c.key, kind, Date.now())));
  const batch = wanted.filter((_, i) => taken[i]?.meta?.changes !== 0); if (!batch.length) return true;
  const r = await send(env, sub.chat_id!, text(batch, fresh.length - wanted.length, who)).catch(() => ({ ok: false, status: 0 }));
  if (!r.ok) {
    await env.DB.batch(batch.map((c) => env.DB.prepare("DELETE FROM sent WHERE auth_user_id = ? AND dedupe_key = ?").bind(sub.auth_user_id, c.key)));
    if (r.status === 403) { await env.DB.prepare("UPDATE subscriptions SET active = 0, updated_at = ? WHERE auth_user_id = ?").bind(Date.now(), sub.auth_user_id).run(); add("deactivated"); return false; }
    add("errors"); return true;
  }
  add(kind + "_sent", batch.length); return true;
}

type SubRow = { auth_user_id: string; chat_id: string | null; plan: string; is_owner: number; prefs: string; active: number; linked_at: number | null };
const prefsOf = (row: SubRow | null) => normalizePrefs(row ? JSON.parse(row.prefs) : DEFAULT_PREFS);
const planOf = (p: unknown) => (p === "premium" ? "premium" : "free");

async function handleUpdate(env: Env, update: any): Promise<void> {
  const msg = update?.message;
  const chatId = msg?.chat?.id;
  const text: string = typeof msg?.text === "string" ? msg.text.trim() : "";
  if (!chatId || msg?.chat?.type !== "private" || !text.startsWith("/")) return;
  const chat = String(chatId);
  const [cmd, arg] = text.split(/\s+/, 2);
  const now = Date.now(), app = appLang(msg?.from?.language_code);

  if (cmd === "/start" && arg) {
    const code = await env.DB.prepare("SELECT * FROM link_codes WHERE code = ?").bind(arg).first<any>();
    if (!code || code.used_at || code.expires_at < now) {
      await send(env, chat, line(app, "expired"));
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
    const { lang } = await readerFor(env, code.auth_user_id);
    await send(env, chat, `<b>${line(lang, "linked")}</b>\n\n${prefsSummary(prefs, planOf(code.plan) === "premium" || Boolean(code.is_owner), lang)}\n\n${line(lang, "change")}`);
    return;
  }
  const sub = await env.DB.prepare("SELECT * FROM subscriptions WHERE chat_id = ?").bind(chat).first<SubRow>();
  const premium = sub ? await premiumOf(env, [sub.auth_user_id]) : null, lang: Lang = sub && premium ? (await readerFor(env, sub.auth_user_id, premium)).lang : app;
  if (cmd === "/stop") {
    if (sub) await env.DB.prepare("UPDATE subscriptions SET active = 0, updated_at = ? WHERE chat_id = ?").bind(now, chat).run();
    await send(env, chat, line(lang, "stopped"));
    return;
  }
  if (cmd === "/status" && sub) {
    await send(env, chat, `<b>${line(lang, sub.active ? "alertsOn" : "alertsOff")}</b>\n\n${prefsSummary(prefsOf(sub), !premium || premium.has(sub.auth_user_id), lang)}`);
    return;
  }
  await send(env, chat, line(lang, "help"));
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

  /** Region bukmacherów z ostatniego wejścia na stronę (właściciel, 30.12.2026): bez niego bot nie wysyła kursów ani nazw bukmacherów. Zapisujemy go tylko kontom z Telegramem; kraju spoza listy nie zapisujemy wcale. */
  async setRegion(authUserId: string, region: string | null, linking = false) {
    if (typeof authUserId !== "string" || !/^[0-9a-f-]{36}$/i.test(authUserId)) return { ok: false }; const k = REGION_KEY + authUserId, db = this.env.DB;
    if (!region) { if (await db.prepare("SELECT 1 FROM bot_state WHERE k = ?").bind(k).first()) await db.prepare("DELETE FROM bot_state WHERE k = ?").bind(k).run(); return { ok: true }; }
    if (!linking && !(await db.prepare("SELECT 1 FROM subscriptions WHERE auth_user_id = ? AND chat_id IS NOT NULL").bind(authUserId).first())) return { ok: true };
    await db.prepare("INSERT INTO bot_state (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE v <> excluded.v").bind(k, region).run(); return { ok: true };
  }

  /** Strefa urządzenia z ostatniego wejścia, dla godzin meczów i cichych godzin przy ustawieniu „auto”. Zapisujemy ją tylko kontom z Telegramem. */
  async setZone(authUserId: string, zone: string, linking = false) {
    if (typeof authUserId !== "string" || !/^[0-9a-f-]{36}$/i.test(authUserId) || typeof zone !== "string" || zone.length > 60) return { ok: false }; const db = this.env.DB;
    if (!linking && !(await db.prepare("SELECT 1 FROM subscriptions WHERE auth_user_id = ? AND chat_id IS NOT NULL").bind(authUserId).first())) return { ok: true };
    await db.prepare("INSERT INTO bot_state (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE v <> excluded.v").bind(ZONE_KEY + authUserId, zone).run(); return { ok: true };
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
    const row = await this.env.DB.prepare("SELECT chat_id FROM subscriptions WHERE auth_user_id = ?").bind(authUserId).first<{ chat_id: string | null }>(), { lang } = await readerFor(this.env, authUserId);
    await this.env.DB.prepare("UPDATE subscriptions SET chat_id = NULL, active = 0, updated_at = ? WHERE auth_user_id = ?").bind(Date.now(), authUserId).run(); await this.setRegion(authUserId, null); await this.env.DB.prepare("DELETE FROM bot_state WHERE k = ?").bind(ZONE_KEY + authUserId).run();
    if (row?.chat_id && this.env.TELEGRAM_BOT_TOKEN) await send(this.env, row.chat_id, line(lang, "unlinked"));
    return { ok: true };
  }

  /** Wiersze śledzenia Value Bets (od daty startu meczu), dla panelu admina w User API. */
  async valueTrackRows(sinceMs: number, limit: number) {
    const since = Number.isFinite(Number(sinceMs)) ? Number(sinceMs) : 0;
    const n = Math.min(Math.max(Math.trunc(Number(limit) || 0), 1), 2000);
    return { ok: true, rows: await trackRows(this.env.DB, since, n) };
  }

  // 22.12.2026: usunięcie konta Owltips — kasuje powiązanie, kody i historię wysłanych alertów tego użytkownika.
  /** `locale` podaje User API, bo ustawień usuniętego konta nie ma już w bazie. */
  async forgetUser(authUserId: string, locale?: string | null) {
    if (typeof authUserId !== "string" || !/^[0-9a-f-]{36}$/i.test(authUserId)) return { ok: false };
    const row = await this.env.DB.prepare("SELECT chat_id FROM subscriptions WHERE auth_user_id = ?").bind(authUserId).first<{ chat_id: string | null }>();
    await this.env.DB.batch([
      this.env.DB.prepare("DELETE FROM subscriptions WHERE auth_user_id = ?").bind(authUserId),
      this.env.DB.prepare("DELETE FROM link_codes WHERE auth_user_id = ?").bind(authUserId),
      this.env.DB.prepare("DELETE FROM sent WHERE auth_user_id = ?").bind(authUserId),
      this.env.DB.prepare("DELETE FROM bot_state WHERE k IN (?, ?)").bind(REGION_KEY + authUserId, ZONE_KEY + authUserId),
    ]);
    if (row?.chat_id && this.env.TELEGRAM_BOT_TOKEN) await send(this.env, row.chat_id, line(langOf(locale), "deleted"));
    return { ok: true };
  }

  async sendTest(authUserId: string) {
    const row = await this.env.DB.prepare("SELECT * FROM subscriptions WHERE auth_user_id = ?").bind(authUserId).first<SubRow>();
    if (!row?.chat_id || !this.env.TELEGRAM_BOT_TOKEN) return { ok: false, error: "not_linked" };
    const premium = await premiumOf(this.env, [authUserId]), { lang } = await readerFor(this.env, authUserId, premium);
    const r = await send(this.env, row.chat_id, `<b>${line(lang, "test")}</b>\n\n${line(lang, "works")}\n\n${prefsSummary(prefsOf(row), !premium || premium.has(authUserId), lang)}`);
    return { ok: r.ok, error: r.ok ? undefined : `telegram_${r.status}` };
  }

  /** Wywoływane przez user-api zaraz po publikacji typu i po głosach, od których zależy próg na TAK. W ciszy nocnej typ czeka na najbliższą partię kursów po jej końcu. */
  async sendTips() {
    const env = this.env; if (!env.TELEGRAM_BOT_TOKEN) return { ok: true, skipped: "token_missing" };
    const subs = (await env.DB.prepare("SELECT * FROM subscriptions WHERE active = 1 AND chat_id IS NOT NULL").all<SubRow>()).results ?? [];
    const tips = subs.length ? await newTips(env) : []; if (!tips.length) return { ok: true, subscribers: subs.length };
    const premium = await premiumOf(env, subs.map((x) => x.auth_user_id)); if (!premium) return { ok: false, error: "access_unavailable" };
    const summary: Summary = { ok: true, subscribers: subs.length, tips_sent: 0, crowd_sent: 0 }, now = new Date(), device = await devices(env);
    for (const sub of subs) { const prefs = prefsOf(sub), who = reader(sub.auth_user_id, premium, device.get(sub.auth_user_id)); if (inQuietHours(prefs, now, who.zone)) continue;
      for (const job of tipJobs(tips, prefs, premium.has(sub.auth_user_id))) if (!(await deliver(env, sub, job, summary, who))) break; }
    console.log(JSON.stringify({ event: "telegram_tips_sent", ...summary })); return summary;
  }

  /** Wywoływane przez odds-orchestrator po opublikowaniu nowej partii kursów. */
  async dispatch() {
    const env = this.env; // Spadki odbiorców spoza Polski wysyła dispatchAbroad, bo ich kursy zbieramy po polskiej części partii (31.12.2026).
    const news = env.NEWS ? await env.NEWS.collect().catch((e: unknown) => ({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 120) })) : null;
    // 22.12.2026: śledzenie skuteczności Value Bets (niezależne od subskrybentów i tokenu bota).
    const tracking = await trackValue(env.DB, env.PUBLIC_SNAPSHOTS).catch((e: unknown) => ({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 120) }));
    console.log(JSON.stringify({ event: "value_tracking", ...tracking }));
    if (!env.TELEGRAM_BOT_TOKEN) return { ok: true, skipped: "token_missing", news, tracking };
    await ensureWebhook(env).catch(() => null);
    const subs = (await env.DB.prepare("SELECT * FROM subscriptions WHERE active = 1 AND chat_id IS NOT NULL").all<SubRow>()).results ?? [];
    if (!subs.length) return { ok: true, subscribers: 0, news, tracking };
    const premium = await premiumOf(env, subs.map((x) => x.auth_user_id));
    if (!premium) return { ok: false, error: "access_unavailable", subscribers: subs.length, news, tracking };
    const now = new Date();
    // Wszystkie dyscypliny, tak jak na stronie (właściciel, 30.12.2026, 23:32): tenis, piłka, NBA, Euroliga, NHL, NFL i Formuła 1. Błąd jednej listy nie zabiera pozostałych.
    const lost = (list: string) => (e: unknown) => { console.error(JSON.stringify({ event: "telegram_drops_failed", list, message: String((e as Error)?.message ?? e).slice(0, 160) })); return [] as DroppingOddsEvent[]; };
    const dropEvents = (await Promise.all([readDroppingOddsFromSnapshots(env.PUBLIC_SNAPSHOTS, now).then((s) => { if (!s.ok) throw new Error(s.error); return s.events; }).catch(lost("tennis")),
      readFootballDrops(env.PUBLIC_SNAPSHOTS, now.getTime()).catch(lost("football")), readUsDrops(env.PUBLIC_SNAPSHOTS, now.getTime()).catch(lost("us"))])).flat();
    const summary = { ok: true, subscribers: subs.length, quiet: 0, dropping_sent: 0, tips_sent: 0, crowd_sent: 0, deactivated: 0, errors: 0 };
    const tips = await newTips(env), region = await regions(env), device = await devices(env);
    for (const sub of subs) {
      const prefs = prefsOf(sub), who = reader(sub.auth_user_id, premium, device.get(sub.auth_user_id)), paid = premium.has(sub.auth_user_id), home = alertRegion(premium.locales?.[sub.auth_user_id], region.get(sub.auth_user_id) ?? null) === HOME_COUNTRY;
      if (inQuietHours(prefs, now, who.zone)) { summary.quiet += 1; continue; }
      const jobs = [...tipJobs(tips, prefs, paid), ...(paid && home ? [{ kind: "dropping", list: dropCandidates(dropEvents, prefs), text: dropDigest }] : [])] as Job[];
      for (const job of jobs) if (!(await deliver(env, sub, job, summary, who))) break;
    }
    await env.DB.prepare("DELETE FROM sent WHERE sent_at < ?").bind(Date.now() - 14 * DAY_MS).run();
    console.log(JSON.stringify({ event: "telegram_alerts_dispatched", ...summary }));
    return { ...summary, news };
  }

  /** Spadki dla odbiorców spoza Polski, po przeliczeniu porównań innych krajów: z firm ich kraju, a bez nich średni spadek u wszystkich bukmacherów (właściciel, 30.12.2026, 23:27). */
  async dispatchAbroad() {
    const env = this.env; if (!env.TELEGRAM_BOT_TOKEN) return { ok: true, skipped: "token_missing" };
    const subs = (await env.DB.prepare("SELECT * FROM subscriptions WHERE active = 1 AND chat_id IS NOT NULL").all<SubRow>()).results ?? []; if (!subs.length) return { ok: true, subscribers: 0 };
    const premium = await premiumOf(env, subs.map((x) => x.auth_user_id)); if (!premium) return { ok: false, error: "access_unavailable" };
    const region = await regions(env), device = await devices(env), now = new Date(), summary = { ok: true, subscribers: 0, quiet: 0, dropping_sent: 0, deactivated: 0, errors: 0 } as Summary & Record<string, any>, lists = new Map<string, DroppingOddsEvent[]>();
    for (const sub of subs) {
      const country = alertRegion(premium.locales?.[sub.auth_user_id], region.get(sub.auth_user_id) ?? null); if (country === HOME_COUNTRY || !premium.has(sub.auth_user_id)) continue;
      summary.subscribers += 1; const prefs = prefsOf(sub), who = reader(sub.auth_user_id, premium, device.get(sub.auth_user_id)); if (inQuietHours(prefs, now, who.zone)) { summary.quiet += 1; continue; }
      const scope = country ?? "all"; if (!lists.has(scope)) lists.set(scope, await abroadDrops(env, country, now.getTime()));
      await deliver(env, sub, { kind: "dropping", list: dropCandidates(lists.get(scope)!, prefs), text: dropDigest } as Job, summary, who);
    }
    console.log(JSON.stringify({ event: "telegram_abroad_dispatched", ...summary })); return summary;
  }
}
