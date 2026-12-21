import { DurableObject } from "cloudflare:workers";
import { CHANNELS, MAX_MESSAGES, RETENTION_MS, badgeFor, parseBanHours, canJoin, cleanText, isChannel, rateCheck, type Channel, type ChatMessage, type ChatUser } from "./lib";

// Czat live OwlTips (Etap 14). Jeden Durable Object na kanał; WebSocket z hibernacją.
// Sesję sprawdza User API (ChatAuthRpc) — czat nie zna e-maili ani haseł.
interface AuthRpc {
  profile(token: string): Promise<{ ok: boolean; id?: string; nickname?: string | null; role?: string; vip?: boolean; banned_until?: string | null; error?: string }>;
  ban(input: { targetId: string; adminId: string; hours: number; channel?: string; text?: string }): Promise<{ ok: boolean; banned_until?: string; error?: string }>;
}
interface Env {
  ROOMS: DurableObjectNamespace<ChatRoom>;
  AUTH: AuthRpc;
  ALLOWED_ORIGINS?: string;
}
interface Attachment { channel: Channel; user?: ChatUser; bannedUntil?: number }

const send = (ws: WebSocket, data: unknown) => { try { ws.send(JSON.stringify(data)); } catch { /* zamknięty */ } };

export class ChatRoom extends DurableObject<Env> {
  private last = new Map<string, { ts: number; text: string }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS messages(
      id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, uid TEXT NOT NULL,
      nick TEXT NOT NULL, badge TEXT, text TEXT NOT NULL)`);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    // Wewnętrzne (tylko z innego obiektu czatu): ban nałożony na innym kanale.
    if (url.pathname === "/internal/ban" && request.method === "POST") {
      const { uid, until } = await request.json() as { uid: string; until: number };
      this.applyBan(uid, Number(until));
      return new Response("ok");
    }
    const channel = url.searchParams.get("channel");
    if (!isChannel(channel)) return new Response("bad channel", { status: 400 });
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({ channel } satisfies Attachment);
    // Bez uwierzytelnienia w 10 s połączenie jest zamykane (sprawdza alarm/kolejna wiadomość).
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  private prune(now = Date.now()) {
    const sql = this.ctx.storage.sql;
    sql.exec("DELETE FROM messages WHERE ts < ?", now - RETENTION_MS);
    sql.exec("DELETE FROM messages WHERE id NOT IN (SELECT id FROM messages ORDER BY id DESC LIMIT ?)", MAX_MESSAGES);
  }

  private history(): ChatMessage[] {
    this.prune();
    return this.ctx.storage.sql.exec("SELECT id, ts, nick, badge, text FROM messages ORDER BY id ASC").toArray()
      .map((r: any) => ({ id: Number(r.id), ts: Number(r.ts), nick: String(r.nick), badge: (r.badge || null) as ChatMessage["badge"], text: String(r.text) }));
  }

  private authed(): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => (ws.deserializeAttachment() as Attachment | null)?.user);
  }

  private broadcast(data: unknown) { for (const ws of this.authed()) send(ws, data); }

  /** Ban działa od razu na otwarte połączenia tej osoby (czytanie zostaje, pisanie zablokowane). */
  private applyBan(uid: string, until: number) {
    for (const ws of this.authed()) {
      const a = ws.deserializeAttachment() as Attachment;
      if (a.user?.uid !== uid) continue;
      ws.serializeAttachment({ ...a, bannedUntil: until } satisfies Attachment);
      send(ws, { type: "banned", until: new Date(until).toISOString() });
    }
  }
  private presence() { this.broadcast({ type: "presence", online: this.authed().length }); }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (typeof raw !== "string" || raw.length > 4096) { ws.close(1009, "too_big"); return; }
    let msg: any; try { msg = JSON.parse(raw); } catch { send(ws, { type: "error", error: "bad_json" }); return; }
    const att = ws.deserializeAttachment() as Attachment;

    if (msg?.type === "auth") {
      const res = await this.env.AUTH.profile(String(msg.token ?? ""));
      if (!res.ok || !res.id) { send(ws, { type: "error", error: "unauthorized" }); ws.close(4001, "unauthorized"); return; }
      const user: ChatUser = { uid: res.id, nick: res.nickname ?? null, role: String(res.role ?? "user"), vip: Boolean(res.vip) };
      if (!canJoin(user, att.channel)) { send(ws, { type: "error", error: "vip_only" }); ws.close(4003, "vip_only"); return; }
      const bannedUntil = res.banned_until ? Date.parse(res.banned_until) : 0;
      ws.serializeAttachment({ channel: att.channel, user, bannedUntil } satisfies Attachment);
      send(ws, { type: "ready", channel: att.channel, nick: user.nick, admin: user.role === "admin", need_nickname: !user.nick,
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
      const row = this.ctx.storage.sql.exec("INSERT INTO messages(ts, uid, nick, badge, text) VALUES (?, ?, ?, ?, ?) RETURNING id",
        now, user.uid, user.nick, badge, clean.text).one() as any;
      this.prune(now);
      if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(now + 3600_000);
      this.broadcast({ type: "msg", message: { id: Number(row.id), ts: now, nick: user.nick, badge, text: clean.text } satisfies ChatMessage });
      return;
    }

    if (msg?.type === "delete") {
      if (user.role !== "admin") { send(ws, { type: "error", error: "admin_only" }); return; }
      const id = Number(msg.id);
      if (!Number.isInteger(id)) return;
      this.ctx.storage.sql.exec("DELETE FROM messages WHERE id = ?", id);
      this.broadcast({ type: "deleted", id });
      return;
    }
    if (msg?.type === "ban") {
      if (user.role !== "admin") { send(ws, { type: "error", error: "admin_only" }); return; }
      const id = Number(msg.id), hours = parseBanHours(msg.hours);
      if (!Number.isInteger(id) || hours === null) { send(ws, { type: "error", error: "invalid_hours" }); return; }
      const row = this.ctx.storage.sql.exec("SELECT uid, nick, text FROM messages WHERE id = ?", id).toArray()[0] as any;
      if (!row) { send(ws, { type: "error", error: "message_gone" }); return; }
      const res = await this.env.AUTH.ban({ targetId: String(row.uid), adminId: user.uid, hours, channel: att.channel, text: String(row.text) });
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

  // Co godzinę: usunięcie wiadomości starszych niż 24 h nawet bez ruchu na kanale.
  async alarm() {
    this.prune();
    const left = Number((this.ctx.storage.sql.exec("SELECT count(*) AS n FROM messages").one() as any).n);
    if (left > 0) await this.ctx.storage.setAlarm(Date.now() + 3600_000);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") return new Response(JSON.stringify({ service: "predyktor-chat", status: "ok" }), { headers: { "content-type": "application/json" } });
    if (url.pathname !== "/ws") return new Response("not found", { status: 404 });
    const origins = new Set(String(env.ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean));
    const origin = request.headers.get("Origin") ?? "";
    if (!origins.has(origin)) return new Response("origin not allowed", { status: 403 });
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("expected websocket", { status: 426 });
    const channel = url.searchParams.get("channel");
    if (!isChannel(channel)) return new Response("bad channel", { status: 400 });
    return env.ROOMS.get(env.ROOMS.idFromName(channel)).fetch(request);
  },
};
