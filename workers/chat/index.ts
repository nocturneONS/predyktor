import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { CHANNELS, RETIRED, MAX_MESSAGES, badgeFor, canModerate, parseBanHours, canJoin, cleanText, isChannel, rateCheck, type Channel, type ChatMessage, type ChatUser } from "./lib";

// Czat live Owltips (Etap 14). Jeden Durable Object na kanał; WebSocket z hibernacją.
// Sesję sprawdza User API (ChatAuthRpc) — czat nie zna e-maili ani haseł.
interface AuthRpc {
  profile(token: string): Promise<{ ok: boolean; id?: string; nickname?: string | null; role?: string; vip?: boolean; mod?: boolean; avatar?: string | null; banned_until?: string | null; error?: string }>;
  removeAvatar(input: { targetId: string; adminId: string }): Promise<{ ok: boolean; error?: string }>;
  setModerator(input: { targetId: string; adminId: string; on: boolean }): Promise<{ ok: boolean; mod?: boolean; vip?: boolean; badge?: ChatMessage["badge"]; error?: string }>;
  ban(input: { targetId: string; adminId: string; hours: number; channel?: string; text?: string }): Promise<{ ok: boolean; banned_until?: string; error?: string }>;
}
interface Env {
  ROOMS: DurableObjectNamespace<ChatRoom>;
  FEED: DurableObjectNamespace<Feed>;
  AUTH: AuthRpc;
  ALLOWED_ORIGINS?: string;
}
/** Zdarzenie na stronie. key służy tylko do pominięcia powtórki i nie wychodzi do przeglądarek. */
export type FeedEvent = { type: "vote"; nick: string; tip_id: string; key: string } | { type: "tips" } | { type: "odds" } | { type: "drops"; items: unknown[] };
/** Karta słuchająca powiadomień i licznika nieprzeczytanych wpisów na czacie. */
interface Listener { member?: boolean; premium?: boolean; user?: ChatUser }
interface Attachment { channel: Channel; user?: ChatUser; bannedUntil?: number }

const send = (ws: WebSocket, data: unknown) => { try { ws.send(JSON.stringify(data)); } catch { /* zamknięty */ } };

/** Zmiana awatara na wszystkich kanałach (poza tym, który już ją zastosował). */
async function relayAvatar(env: Env, uid: string, avatar: string | null, skip?: Channel) {
  await Promise.all(CHANNELS.filter((c) => c !== skip).map((c) => env.ROOMS.get(env.ROOMS.idFromName(c)).fetch("https://chat.internal/internal/avatar", { method: "POST", body: JSON.stringify({ uid, avatar }) })
    .catch((error: unknown) => console.error("PREDYKTOR chat avatar relay failed", c, error))));
}

export class ChatRoom extends DurableObject<Env> {
  private last = new Map<string, { ts: number; text: string }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS messages(
      id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, uid TEXT NOT NULL,
      nick TEXT NOT NULL, badge TEXT, text TEXT NOT NULL)`);
    // 25.12.2026: awatar autora; pokoje założone wcześniej dostają kolumnę przy pierwszym uruchomieniu.
    try { ctx.storage.sql.exec("ALTER TABLE messages ADD COLUMN avatar TEXT"); } catch { /* kolumna już jest */ }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    // Wewnętrzne (tylko z innego obiektu czatu): ban nałożony na innym kanale.
    if (url.pathname === "/internal/ban" && request.method === "POST") {
      const { uid, until } = await request.json() as { uid: string; until: number };
      this.applyBan(uid, Number(until));
      return new Response("ok");
    }
    if (url.pathname === "/internal/purge" && request.method === "POST") {
      const { uid } = await request.json() as { uid: string };
      return Response.json({ removed: this.purge(String(uid)) });
    }
    if (url.pathname === "/internal/role" && request.method === "POST") {
      const { uid, mod, badge, nick, vip } = await request.json() as { uid: string; mod: boolean; badge: ChatMessage["badge"]; nick: string; vip?: boolean };
      this.applyRole(uid, mod, badge, nick, vip);
      return new Response("ok");
    }
    if (url.pathname === "/internal/avatar" && request.method === "POST") {
      const { uid, avatar } = await request.json() as { uid: string; avatar: string | null };
      this.applyAvatar(uid, avatar);
      return new Response("ok");
    }
    const channel = url.searchParams.get("channel");
    if (!isChannel(channel)) return new Response("bad channel", { status: 400 });
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({ channel } satisfies Attachment);
    // 24.12.2026: czat tylko dla zalogowanych. Do sprawdzenia sesji połączenie nic nie dostaje (ani historii, ani nowych wiadomości).
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  // Zostaje tylko 20 najnowszych wiadomości; starsze są usuwane od razu (nie archiwizujemy czatu).
  private prune() {
    this.ctx.storage.sql.exec("DELETE FROM messages WHERE id NOT IN (SELECT id FROM messages ORDER BY id DESC LIMIT ?)", MAX_MESSAGES);
  }

  private history(): ChatMessage[] {
    this.prune();
    return this.ctx.storage.sql.exec("SELECT id, ts, nick, badge, text, avatar FROM messages ORDER BY id ASC").toArray()
      .map((r: any) => ({ id: Number(r.id), ts: Number(r.ts), nick: String(r.nick), badge: (r.badge || null) as ChatMessage["badge"], text: String(r.text), avatar: r.avatar ?? null }));
  }

  private authed(): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => (ws.deserializeAttachment() as Attachment | null)?.user);
  }

  private broadcast(data: unknown) { for (const ws of this.authed()) send(ws, data); }

  /** Ban działa od razu na otwarte połączenia tej osoby (czytanie zostaje, pisanie zablokowane). */
  // Usunięcie konta: znikają wiadomości użytkownika, a jego otwarte połączenia są zamykane; pozostali dostają nową historię.
  private purge(uid: string): number {
    const removed = this.ctx.storage.sql.exec("DELETE FROM messages WHERE uid = ?", uid).rowsWritten;
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (a?.user?.uid === uid) { try { ws.close(4001, "account_deleted"); } catch { /* zamknięty */ } }
    }
    if (removed) { const messages = this.history(); for (const ws of this.authed()) { const a = ws.deserializeAttachment() as Attachment | null; if (a) send(ws, { type: "history", channel: a.channel, messages }); } }
    return removed;
  }

  private applyBan(uid: string, until: number) {
    for (const ws of this.authed()) {
      const a = ws.deserializeAttachment() as Attachment;
      if (a.user?.uid !== uid) continue;
      ws.serializeAttachment({ ...a, bannedUntil: until } satisfies Attachment);
      send(ws, { type: "banned", until: new Date(until).toISOString() });
    }
  }
  /** Rola Moderator zmieniona: od razu na otwartych połączeniach tej osoby i na plakietkach jej wiadomości. */
  private applyRole(uid: string, mod: boolean, badge: ChatMessage["badge"], nick: string, vip?: boolean) {
    this.ctx.storage.sql.exec("UPDATE messages SET badge = ? WHERE uid = ? AND (badge IS NULL OR badge != 'admin')", badge, uid);
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (a?.user?.uid !== uid) continue;
      const user = { ...a.user, mod, ...(vip === undefined ? {} : { vip }) };
      if (!canJoin(user, a.channel)) { const e = a.channel === "mod" ? "mod_only" : "vip_only"; send(ws, { type: "error", error: e }); ws.close(4003, e); continue; }
      ws.serializeAttachment({ ...a, user } satisfies Attachment);
      send(ws, { type: "role", mod });
    }
    this.broadcast({ type: "badge", nick, badge });
  }
  /** Nowy albo usunięty awatar: od razu przy wiadomościach tej osoby i na jej otwartych połączeniach. */
  private applyAvatar(uid: string, avatar: string | null) {
    const nick = this.ctx.storage.sql.exec("SELECT nick FROM messages WHERE uid = ? LIMIT 1", uid).toArray()[0]?.nick;
    this.ctx.storage.sql.exec("UPDATE messages SET avatar = ? WHERE uid = ?", avatar, uid);
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (a?.user?.uid === uid) ws.serializeAttachment({ ...a, user: { ...a.user, avatar } } satisfies Attachment);
    }
    if (nick) this.broadcast({ type: "avatar", nick, avatar });
  }
  private presence() { this.broadcast({ type: "presence", online: this.authed().length }); }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (typeof raw !== "string" || raw.length > 4096) { ws.close(1009, "too_big"); return; }
    let msg: any; try { msg = JSON.parse(raw); } catch { send(ws, { type: "error", error: "bad_json" }); return; }
    const att = ws.deserializeAttachment() as Attachment;

    if (msg?.type === "auth") {
      const res = await this.env.AUTH.profile(String(msg.token ?? ""));
      if (!res.ok || !res.id) { send(ws, { type: "error", error: "unauthorized" }); ws.close(4001, "unauthorized"); return; }
      const user: ChatUser = { uid: res.id, nick: res.nickname ?? null, role: String(res.role ?? "user"), vip: Boolean(res.vip), mod: Boolean(res.mod), avatar: res.avatar ?? null };
      if (!canJoin(user, att.channel)) { const e = att.channel === "mod" ? "mod_only" : "vip_only"; send(ws, { type: "error", error: e }); ws.close(4003, e); return; }
      const bannedUntil = res.banned_until ? Date.parse(res.banned_until) : 0;
      ws.serializeAttachment({ channel: att.channel, user, bannedUntil } satisfies Attachment);
      send(ws, { type: "ready", channel: att.channel, nick: user.nick, admin: user.role === "admin", mod: !!user.mod, need_nickname: !user.nick,
        banned_until: bannedUntil > Date.now() ? new Date(bannedUntil).toISOString() : null, messages: this.history() });
      this.presence();
      return;
    }
    const user = att.user;
    if (!user) { send(ws, { type: "error", error: "unauthorized" }); ws.close(4001, "unauthorized"); return; }

    if (msg?.type === "msg") {
      if (!user.nick) { send(ws, { type: "error", error: "need_nickname" }); return; }
      if ((att.bannedUntil ?? 0) > Date.now()) { send(ws, { type: "error", error: "banned", until: new Date(att.bannedUntil!).toISOString() }); return; }
      const clean = cleanText(msg.text);
      if (!clean.ok) { send(ws, { type: "error", error: clean.error }); return; }
      const now = Date.now();
      const limited = rateCheck(this.last.get(user.uid), now, clean.text);
      if (limited) { send(ws, { type: "error", error: limited }); return; }
      this.last.set(user.uid, { ts: now, text: clean.text });
      const badge = badgeFor(user);
      const row = this.ctx.storage.sql.exec("INSERT INTO messages(ts, uid, nick, badge, text, avatar) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
        now, user.uid, user.nick, badge, clean.text, user.avatar ?? null).one() as any;
      this.prune();
      // Kropka „nowe wpisy” u osób z zamkniętym czatem; błąd nie może zatrzymać wiadomości.
      this.ctx.waitUntil(this.env.FEED.get(this.env.FEED.idFromName("site")).chatMessage(att.channel, Number(row.id), user.uid).catch((error: unknown) => console.error("PREDYKTOR chat unread failed", error)));
      this.broadcast({ type: "msg", message: { id: Number(row.id), ts: now, nick: user.nick, badge, text: clean.text, avatar: user.avatar ?? null } satisfies ChatMessage });
      return;
    }

    if (msg?.type === "delete") {
      if (!canModerate(user)) { send(ws, { type: "error", error: "admin_only" }); return; }
      const id = Number(msg.id);
      if (!Number.isInteger(id)) return;
      this.ctx.storage.sql.exec("DELETE FROM messages WHERE id = ?", id);
      this.broadcast({ type: "deleted", id });
      return;
    }
    if (msg?.type === "set_mod") {
      if (user.role !== "admin") { send(ws, { type: "error", error: "admin_only" }); return; }
      const id = Number(msg.id), on = msg.on === true;
      if (!Number.isInteger(id) || typeof msg.on !== "boolean") return;
      const row = this.ctx.storage.sql.exec("SELECT uid, nick FROM messages WHERE id = ?", id).toArray()[0] as any;
      if (!row) { send(ws, { type: "error", error: "message_gone" }); return; }
      const res = await this.env.AUTH.setModerator({ targetId: String(row.uid), adminId: user.uid, on });
      if (!res.ok) { send(ws, { type: "error", error: res.error || "mod_failed" }); return; }
      const payload = { uid: String(row.uid), mod: on, badge: res.badge ?? null, nick: String(row.nick), vip: res.vip };
      this.applyRole(payload.uid, payload.mod, payload.badge, payload.nick, payload.vip);
      for (const other of CHANNELS.filter((c) => c !== att.channel)) {
        try {
          await this.env.ROOMS.get(this.env.ROOMS.idFromName(other)).fetch("https://chat.internal/internal/role", { method: "POST", body: JSON.stringify(payload) });
        } catch (error) { console.error("PREDYKTOR chat role relay failed", other, error); }
      }
      send(ws, { type: "mod_ok", nick: payload.nick, on });
      return;
    }
    if (msg?.type === "avatar_remove") {
      if (!canModerate(user)) { send(ws, { type: "error", error: "admin_only" }); return; }
      const row = this.ctx.storage.sql.exec("SELECT uid FROM messages WHERE id = ?", Number(msg.id) || 0).toArray()[0] as any;
      if (!row) { send(ws, { type: "error", error: "message_gone" }); return; }
      const uid = String(row.uid), res = await this.env.AUTH.removeAvatar({ targetId: uid, adminId: user.uid });
      if (!res.ok) { send(ws, { type: "error", error: res.error || "avatar_failed" }); return; }
      this.applyAvatar(uid, null);
      await relayAvatar(this.env, uid, null, att.channel);
      return;
    }
    if (msg?.type === "ban") {
      if (!canModerate(user)) { send(ws, { type: "error", error: "admin_only" }); return; }
      const id = Number(msg.id), hours = parseBanHours(msg.hours);
      if (!Number.isInteger(id) || hours === null) { send(ws, { type: "error", error: "invalid_hours" }); return; }
      const row = this.ctx.storage.sql.exec("SELECT uid, nick, text FROM messages WHERE id = ?", id).toArray()[0] as any;
      if (!row) { send(ws, { type: "error", error: "message_gone" }); return; }
      const res = await this.env.AUTH.ban({ targetId: String(row.uid), adminId: user.uid, hours, channel: att.channel });
      if (!res.ok || !res.banned_until) { send(ws, { type: "error", error: res.error || "ban_failed" }); return; }
      const until = Date.parse(res.banned_until);
      this.applyBan(String(row.uid), until);
      for (const other of CHANNELS.filter((c) => c !== att.channel)) {
        try {
          await this.env.ROOMS.get(this.env.ROOMS.idFromName(other)).fetch("https://chat.internal/internal/ban", {
            method: "POST", body: JSON.stringify({ uid: String(row.uid), until }) });
        } catch (error) { console.error("PREDYKTOR chat ban relay failed", other, error); }
      }
      send(ws, { type: "ban_ok", nick: String(row.nick), hours, until: res.banned_until });
      return;
    }
    send(ws, { type: "error", error: "unknown_type" });
  }

  async webSocketClose(ws: WebSocket) { try { ws.close(); } catch { /* już zamknięty */ } this.presence(); }
  async webSocketError() { this.presence(); }

  // Alarm z wcześniejszej wersji (czyszczenie co godzinę) — już niepotrzebny; usuwamy go przy okazji.
  async alarm() { this.prune(); await this.ctx.storage.deleteAlarm(); }
}

// Powiadomienia na stronie (23.12.2026): jeden obiekt, wszystkie otwarte karty słuchają. Od 25.12.2026 spadki, głosy i nowe typy
// wychodzą wyłącznie do kart z sesją Premium albo admina; zwykłe konto dostaje tylko sygnał o nowych kursach, gość nic. Dzięki temu strona nie odpytuje bazy co chwilę.
// Od 27.12.2026 słucha każdy zalogowany: przychodzi tu też numer ostatniego wpisu na czacie (bez treści), a karta odsyła numer przeczytanego.
const FEED_MAX = 5000;
export class Feed extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS seen(key TEXT PRIMARY KEY, ts INTEGER NOT NULL)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS chat_last(channel TEXT PRIMARY KEY, id INTEGER NOT NULL)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS chat_read(uid TEXT NOT NULL, channel TEXT NOT NULL, id INTEGER NOT NULL, PRIMARY KEY (uid, channel))");
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }
  async fetch(): Promise<Response> {
    if (this.ctx.getWebSockets().length >= FEED_MAX) return new Response("busy", { status: 503 });
    const pair = new WebSocketPair(); this.ctx.acceptWebSocket(pair[1]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  /** Ten sam głos (klikany wiele razy) daje jedno powiadomienie na dobę. */
  async publish(event: FeedEvent): Promise<number> {
    let out: Record<string, unknown> = { ...event };
    if (event.type === "vote") {
      const now = Date.now(); this.ctx.storage.sql.exec("DELETE FROM seen WHERE ts < ?", now - 86400e3);
      if (!this.ctx.storage.sql.exec("INSERT OR IGNORE INTO seen(key, ts) VALUES (?, ?)", event.key, now).rowsWritten) return 0;
      out = { type: "vote", nick: event.nick, tip_id: event.tip_id };
    }
    const to = this.ctx.getWebSockets().filter((ws) => { const a = ws.deserializeAttachment() as Listener | null; return event.type === "odds" ? a?.member : a?.premium; }); for (const ws of to) send(ws, out); return to.length;
  }
  private listeners(ok: (user: ChatUser) => boolean): WebSocket[] { return this.ctx.getWebSockets().filter((ws) => { const u = (ws.deserializeAttachment() as Listener | null)?.user; return !!u && ok(u); }); }
  private last(channel: Channel): number { return Number((this.ctx.storage.sql.exec("SELECT id FROM chat_last WHERE channel = ?", channel).toArray()[0] as any)?.id ?? 0); }
  /** Numer przeczytanego wpisu tylko rośnie i nie przekracza ostatniego; trafia też do innych kart tej osoby. */
  private markRead(uid: string, channel: Channel, id: number) {
    const to = Math.min(id, this.last(channel)); if (!(to > 0)) return;
    if (this.ctx.storage.sql.exec("INSERT INTO chat_read(uid, channel, id) VALUES (?, ?, ?) ON CONFLICT(uid, channel) DO UPDATE SET id = excluded.id WHERE excluded.id > chat_read.id", uid, channel, to).rowsWritten)
      for (const ws of this.listeners((u) => u.uid === uid)) send(ws, { type: "chat", read: { [channel]: to } });
  }
  /** Nowy wpis na czacie: sam kanał i numer, tylko do osób, które mogą ten kanał czytać. Autor ma swój wpis od razu przeczytany. */
  async chatMessage(channel: Channel, id: number, uid: string): Promise<void> {
    this.ctx.storage.sql.exec("INSERT INTO chat_last(channel, id) VALUES (?, ?) ON CONFLICT(channel) DO UPDATE SET id = MAX(id, excluded.id)", channel, id);
    this.markRead(uid, channel, id);
    for (const ws of this.listeners((u) => u.uid !== uid && canJoin(u, channel))) send(ws, { type: "chat", last: { [channel]: id } });
  }
  async forget(uid: string): Promise<void> { this.ctx.storage.sql.exec("DELETE FROM chat_read WHERE uid = ?", uid); }
  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    let msg: any = null; try { msg = typeof raw === "string" && raw.length <= 4096 ? JSON.parse(raw) : null; } catch { /* zły JSON */ }
    const known = ws.deserializeAttachment() as Listener | null;
    if (msg?.type === "read" && known?.user && isChannel(msg.channel) && Number.isSafeInteger(msg.id) && canJoin(known.user, msg.channel)) { this.markRead(known.user.uid, msg.channel, msg.id); return; }
    if (msg?.type !== "auth" || known?.member) { try { ws.close(1008, "read_only"); } catch { /* zamknięty */ } return; }
    const res = await this.env.AUTH.profile(String(msg.token ?? "")).catch(() => ({ ok: false } as Awaited<ReturnType<AuthRpc["profile"]>>));
    if (!res.ok || !res.id) { try { ws.close(4001, "unauthorized"); } catch { /* zamknięty */ } return; }
    const user: ChatUser = { uid: res.id, nick: null, role: String(res.role ?? "user"), vip: Boolean(res.vip), mod: Boolean(res.mod) };
    ws.serializeAttachment({ member: true, premium: user.vip || user.role === "admin", user } satisfies Listener);
    const own = (rows: any[]) => Object.fromEntries(rows.filter((r) => isChannel(r.channel) && canJoin(user, r.channel)).map((r) => [r.channel, Number(r.id)]));
    send(ws, { type: "chat", last: own(this.ctx.storage.sql.exec("SELECT channel, id FROM chat_last").toArray()), read: own(this.ctx.storage.sql.exec("SELECT channel, id FROM chat_read WHERE uid = ?", user.uid).toArray()) });
  }
  async webSocketClose(ws: WebSocket) { try { ws.close(); } catch { /* już zamknięty */ } }
}

// RPC dla User API (usunięcie konta, powiadomienia). Bez publicznego adresu: dostępne tylko przez service binding.
export class ChatAdminRpc extends WorkerEntrypoint<Env> {
  async notify(event: FeedEvent): Promise<{ ok: boolean; sent?: number }> {
    if (!event || !["vote", "tips", "odds", "drops"].includes(event.type)) return { ok: false };
    return { ok: true, sent: await this.env.FEED.get(this.env.FEED.idFromName("site")).publish(event) };
  }
  /** Zmiana roli w Panelu admina → Użytkownicy: otwarte okna czatu dostają ją od razu. */
  async setRole(input: { uid: string; mod: boolean; vip: boolean; badge: ChatMessage["badge"]; nick: string }): Promise<{ ok: boolean }> {
    if (!/^[0-9a-f-]{36}$/i.test(String(input?.uid))) return { ok: false };
    for (const channel of CHANNELS) await this.env.ROOMS.get(this.env.ROOMS.idFromName(channel)).fetch("https://chat.internal/internal/role", { method: "POST", body: JSON.stringify(input) });
    return { ok: true };
  }
  async setAvatar(uid: string, avatar: string | null): Promise<{ ok: boolean }> {
    if (typeof uid !== "string" || !/^[0-9a-f-]{36}$/i.test(uid) || (avatar !== null && !/^[0-9a-f]{32}\.(?:webp|jpg)$/.test(String(avatar)))) return { ok: false };
    await relayAvatar(this.env, uid, avatar); return { ok: true };
  }
  async purgeUser(uid: string): Promise<{ ok: boolean; removed?: number }> {
    if (typeof uid !== "string" || !/^[0-9a-f-]{36}$/i.test(uid)) return { ok: false };
    let removed = 0;
    for (const channel of [...CHANNELS, ...RETIRED]) {
      const res = await this.env.ROOMS.get(this.env.ROOMS.idFromName(channel)).fetch("https://chat.internal/internal/purge", { method: "POST", body: JSON.stringify({ uid }) });
      removed += Number(((await res.json()) as { removed?: number }).removed ?? 0);
    }
    await this.env.FEED.get(this.env.FEED.idFromName("site")).forget(uid);
    return { ok: true, removed };
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") return new Response(JSON.stringify({ service: "predyktor-chat", status: "ok" }), { headers: { "content-type": "application/json" } });
    if (url.pathname !== "/ws" && url.pathname !== "/feed") return new Response("not found", { status: 404 });
    const origins = new Set(String(env.ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean));
    const origin = request.headers.get("Origin") ?? "";
    if (!origins.has(origin)) return new Response("origin not allowed", { status: 403 });
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("expected websocket", { status: 426 });
    if (url.pathname === "/feed") return env.FEED.get(env.FEED.idFromName("site")).fetch(request);
    const channel = url.searchParams.get("channel");
    if (!isChannel(channel)) return new Response("bad channel", { status: 400 });
    return env.ROOMS.get(env.ROOMS.idFromName(channel)).fetch(request);
  },
};
