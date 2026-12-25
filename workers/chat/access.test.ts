import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ DurableObject: class { constructor(public ctx: any, public env: any) {} }, WorkerEntrypoint: class {} }));
class Socket { sent: any[] = []; closed: number | null = null; private a: any = null; send(m: string) { this.sent.push(JSON.parse(m)); } close(c?: number) { this.closed = c ?? 1000; } serializeAttachment(a: any) { this.a = a; } deserializeAttachment() { return this.a; } }
const { ChatRoom, Feed } = await import("./index");
let sockets: Socket[];
const env = { AUTH: { profile: vi.fn(async (t: string) => t === "dobry" || t === "premium" ? { ok: true, id: "u1", nickname: "Sowa", role: "user", vip: t === "premium" } : { ok: false }) } } as any;
const row = { id: 1, ts: 1, nick: "Ala", badge: null, text: "tajne" };
const ctx = () => ({ storage: { sql: { exec: (q: string) => ({ toArray: () => q.startsWith("SELECT id, ts") ? [row] : [], one: () => ({ id: 2 }), rowsWritten: 1 }) } }, getWebSockets: () => sockets, acceptWebSocket() {}, setWebSocketAutoResponse() {} }) as any;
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
    expect(guest.sent).toEqual([]); expect(free.sent.map((m) => m.type)).toEqual(["odds"]); expect(premium.sent.map((m) => m.type)).toEqual(["vote", "tips", "drops", "odds"]);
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
