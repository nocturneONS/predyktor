import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ DurableObject: class { constructor(public ctx: any, public env: any) {} }, WorkerEntrypoint: class {} }));
class Socket { sent: any[] = []; closed: number | null = null; private a: any = null; send(m: string) { this.sent.push(JSON.parse(m)); } close(c?: number) { this.closed = c ?? 1000; } serializeAttachment(a: any) { this.a = a; } deserializeAttachment() { return this.a; } }
const { ChatRoom, Feed } = await import("./index");
let sockets: Socket[];
const env = { AUTH: { profile: vi.fn(async (t: string) => t === "dobry" ? { ok: true, id: "u1", nickname: "Sowa", role: "user" } : { ok: false }) } } as any;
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
  it("powiadomienia: sowy i nowe typy tylko po sprawdzeniu sesji, spadki dla wszystkich", async () => {
    const feed = new Feed(ctx(), env), [guest, member] = sockets as [Socket, Socket];
    await feed.webSocketMessage(member as any, JSON.stringify({ type: "auth", token: "dobry" }));
    await feed.publish({ type: "vote", nick: "Ala", tip_id: "t", key: "k" }); await feed.publish({ type: "tips" }); await feed.publish({ type: "drops", items: [] });
    expect(guest.sent.map((m) => m.type)).toEqual(["drops"]); expect(member.sent.map((m) => m.type)).toEqual(["vote", "tips", "drops"]);
    await feed.webSocketMessage(guest as any, JSON.stringify({ type: "auth", token: "zly" })); expect(guest.closed).toBe(4001);
  });
});
