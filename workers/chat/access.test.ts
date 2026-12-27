import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ DurableObject: class { constructor(public ctx: any, public env: any) {} }, WorkerEntrypoint: class {} }));
class Socket { sent: any[] = []; closed: number | null = null; private a: any = null; send(m: string) { this.sent.push(JSON.parse(m)); } close(c?: number) { this.closed = c ?? 1000; } serializeAttachment(a: any) { this.a = a; } deserializeAttachment() { return this.a; } }
const { ChatRoom, Feed } = await import("./index");
let sockets: Socket[];
const env = { AUTH: { profile: vi.fn(async (t: string) => t === "dobry" || t === "premium" ? { ok: true, id: "u1", nickname: "Sowa", role: "user", vip: t === "premium" } : { ok: false }) } } as any;
env.FEED = { idFromName: (n: string) => n, get: () => ({ chatMessage: async () => {} }) };
const row = { id: 1, ts: 1, nick: "Ala", badge: null, text: "tajne" };
const ctx = () => ({ storage: { sql: { exec: (q: string) => ({ toArray: () => q.startsWith("SELECT id, ts") ? [row] : [], one: () => ({ id: 2 }), rowsWritten: 1 }) } }, getWebSockets: () => sockets, acceptWebSocket() {}, setWebSocketAutoResponse() {}, waitUntil() {} }) as any;
vi.stubGlobal("WebSocketRequestResponsePair", class {});
beforeEach(() => { sockets = [new Socket(), new Socket()]; });

describe("dostęp bez logowania (24.12.2026)", () => {
  it("czat: gość ani zły token nie dostają żadnej wiadomości", async () => {
    const room = new ChatRoom(ctx(), env), [guest, member] = sockets as [Socket, Socket]; guest.serializeAttachment({ channel: "general" }); member.serializeAttachment({ channel: "general" });
    await room.webSocketMessage(guest as any, JSON.stringify({ type: "guest" }));
    expect(guest.closed).toBe(4001); expect(JSON.stringify(guest.sent)).not.toContain("tajne");
    await room.webSocketMessage(member as any, JSON.stringify({ type: "auth", token: "dobry" }));
    expect(JSON.stringify(member.sent)).toContain("tajne");
    await room.webSocketMessage(member as any, JSON.stringify({ type: "msg", text: "czesc wszystkim" }));
    expect(guest.sent.filter((m) => m.type === "msg" || m.type === "history")).toEqual([]);
    const bad = new Socket(); bad.serializeAttachment({ channel: "general" }); await room.webSocketMessage(bad as any, JSON.stringify({ type: "auth", token: "zly" }));
    expect(bad.closed).toBe(4001); expect(JSON.stringify(bad.sent)).not.toContain("tajne");
  });
  it("powiadomienia: spadki, głosy i nowe typy tylko dla Premium (25.12.2026)", async () => {
    sockets = [new Socket(), new Socket(), new Socket()];
    const feed = new Feed(ctx(), env), [guest, free, premium] = sockets as [Socket, Socket, Socket];
    await feed.webSocketMessage(free as any, JSON.stringify({ type: "auth", token: "dobry" }));
    await feed.webSocketMessage(premium as any, JSON.stringify({ type: "auth", token: "premium" }));
    await feed.publish({ type: "vote", nick: "Ala", tip_id: "t", key: "k" }); await feed.publish({ type: "tips" }); await feed.publish({ type: "drops", items: [] }); await feed.publish({ type: "odds" });
    expect(guest.sent).toEqual([]); expect(free.sent.map((m) => m.type)).toEqual(["chat", "odds"]); expect(premium.sent.map((m) => m.type)).toEqual(["chat", "vote", "tips", "drops", "odds"]);
    await feed.webSocketMessage(guest as any, JSON.stringify({ type: "auth", token: "zly" })); expect(guest.closed).toBe(4001);
  });
  it("awatar: zmiana trafia do otwartych połączeń, cudzy usuwa tylko moderacja", async () => {
    const room = new ChatRoom({ ...ctx(), storage: { sql: { exec: (q: string) => ({ toArray: () => q.startsWith("SELECT nick") ? [{ nick: "Ala" }] : q.startsWith("SELECT uid") ? [{ uid: "u2" }] : [], one: () => ({ id: 2 }), rowsWritten: 1 }) } } } as any, { ...env,
      AUTH: { removeAvatar: vi.fn(async () => ({ ok: true })) }, ROOMS: { idFromName: (c: string) => c, get: () => ({ fetch: async () => new Response("ok") }) } } as any), [user, admin] = sockets as [Socket, Socket];
    user.serializeAttachment({ channel: "general", user: { uid: "u1", nick: "Ala", role: "user", vip: false } }); admin.serializeAttachment({ channel: "general", user: { uid: "a", nick: "Szef", role: "admin", vip: true } });
    await room.fetch(new Request("https://chat.internal/internal/avatar", { method: "POST", body: JSON.stringify({ uid: "u1", avatar: "x.webp" }) }));
    expect(admin.sent.at(-1)).toEqual({ type: "avatar", nick: "Ala", avatar: "x.webp" });
    await room.webSocketMessage(user as any, JSON.stringify({ type: "msg", text: "dzien dobry" })); expect(admin.sent.at(-1).message.avatar).toBe("x.webp");
    await room.webSocketMessage(user as any, JSON.stringify({ type: "avatar_remove", id: 1 })); expect(user.sent.at(-1)).toEqual({ type: "error", error: "admin_only" });
    await room.webSocketMessage(admin as any, JSON.stringify({ type: "avatar_remove", id: 1 })); expect(user.sent.at(-1)).toEqual({ type: "avatar", nick: "Ala", avatar: null });
  });
});

describe("nieprzeczytane wpisy na czacie (27.12.2026)", () => {
  // Prawdziwy SQLite, żeby sprawdzić też zapytania.
  const real = async () => { const { DatabaseSync } = await import("node:sqlite"); const db = new DatabaseSync(":memory:");
    return { ...ctx(), storage: { sql: { exec: (q: string, ...v: any[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) { const rows = st.all(...v); return { toArray: () => rows }; } return { toArray: () => [], rowsWritten: Number(st.run(...v).changes) }; } } } } as any; };
  const who: Record<string, any> = { ala: { ok: true, id: "ala", role: "user", vip: false }, vip: { ok: true, id: "vip", role: "user", vip: true } }, auth = { ...env, AUTH: { profile: async (t: string) => who[t] ?? { ok: false } } };
  const login = async (feed: any, t: string) => { const s = new Socket(); sockets.push(s); await feed.webSocketMessage(s, JSON.stringify({ type: "auth", token: t })); return s; };
  it("numer wpisu bez treści, VIP tylko dla Premium, przeczytane pamiętane na koncie", async () => {
    sockets = []; const feed = new Feed(await real(), auth) as any, ala = await login(feed, "ala"), vip = await login(feed, "vip"), guest = new Socket(); sockets.push(guest);
    expect(ala.sent).toEqual([{ type: "chat", last: {}, read: {} }]);
    await feed.chatMessage("general", 7, "vip"); await feed.chatMessage("vip", 3, "x");
    expect(ala.sent.slice(1)).toEqual([{ type: "chat", last: { general: 7 } }]); expect(vip.sent.slice(1)).toEqual([{ type: "chat", read: { general: 7 } }, { type: "chat", last: { vip: 3 } }]); expect(guest.sent).toEqual([]);
    await feed.webSocketMessage(ala, JSON.stringify({ type: "read", channel: "vip", id: 3 })); expect(ala.closed).toBe(1008);
    const again = await login(feed, "ala"); await feed.webSocketMessage(again, JSON.stringify({ type: "read", channel: "general", id: 999 })); expect(again.sent.at(-1)).toEqual({ type: "chat", read: { general: 7 } });
    const n = again.sent.length; await feed.webSocketMessage(again, JSON.stringify({ type: "read", channel: "general", id: 5 })); expect(again.sent).toHaveLength(n);
    expect((await login(feed, "ala")).sent[0]).toEqual({ type: "chat", last: { general: 7 }, read: { general: 7 } });
    await feed.forget("ala"); expect((await login(feed, "ala")).sent[0].read).toEqual({});
  });
});
