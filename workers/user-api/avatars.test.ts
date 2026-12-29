import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ neon: vi.fn(), row: null as string | null, blocked: false }));
vi.mock("@neondatabase/serverless", () => ({ neon: mocks.neon }));
import userApi from "./index";
import { imageInfo } from "./avatars";
import fixture from "./avatars.fixture.json";

const userId = "00000000-0000-4000-8000-000000000002", origin = "https://owltips.app";
const img = (k: keyof typeof fixture) => Uint8Array.from(atob(fixture[k]), (c) => c.charCodeAt(0));
let files: Map<string, Uint8Array>; const chat = { setAvatar: vi.fn(async () => ({ ok: true })), purgeUser: vi.fn(async () => ({ ok: true })) };
const env = () => ({ NEON_DATABASE_URL: "postgres://user-db", SUPABASE_URL: "https://auth.example.invalid", SUPABASE_PUBLISHABLE_KEY: "k", ALLOWED_ORIGINS: origin, DEPLOYMENT_ENV: "production", CHAT_ADMIN: chat,
  PUBLIC_SNAPSHOTS: { put: async (k: string, v: Uint8Array) => { files.set(k, v); }, delete: async (k: string) => { files.delete(k); }, get: async (k: string) => files.has(k) ? { body: files.get(k) } : null } }) as any;
const call = (method: string, path: string, body?: any, auth = true) => userApi.fetch(new Request("https://api.example" + path, { method, body, headers: { Origin: origin, ...(auth ? { Authorization: "Bearer t" } : {}) } }), env());

beforeEach(() => {
  files = new Map(); mocks.row = null; mocks.blocked = false; chat.setAvatar.mockClear();
  mocks.neon.mockImplementation(() => async (s: TemplateStringsArray, ...v: any[]) => {
    const q = s.join("?");
    if (q.includes("sync_user_profile")) return [{ auth_user_id: userId, email: "u@example.invalid", display_name: "Sowa7", role: "user", status: "active" }];
    if (q.includes("delete_own_account")) { mocks.row = null; return [{ deleted: true, reason: "deleted" }]; }
    if (q.includes("INSERT INTO app_private.user_avatars")) { if (mocks.blocked) return []; const old = mocks.row; mocks.row = v[1]; return [{ old }]; }
    if (q.includes("DELETE FROM app_private.user_avatars")) { const file = mocks.row; mocks.row = null; return file ? [{ file }] : []; }
    if (q.includes("SELECT file FROM app_private.user_avatars")) return mocks.row ? [{ file: mocks.row }] : [];
    return [];
  });
  vi.stubGlobal("fetch", vi.fn(async (u: any) => String(u).includes("/rpc/") ? new Response(null, { status: 204 }) : Response.json({ id: userId, email: "u@example.invalid" })));
});

describe("awatary (25.12.2026)", () => {
  it("czyta wymiary z nagłówka WebP i JPEG, odrzuca animacje i inne formaty", () => {
    for (const k of ["lossy", "lossless"] as const) expect(imageInfo(img(k))).toEqual({ ext: "webp", width: 150, height: 150 });
    expect(imageInfo(img("alpha"))).toEqual({ ext: "webp", width: 120, height: 120 }); expect(imageInfo(img("x"))?.width).toBe(20);
    for (const k of ["jpg", "prog"] as const) expect(imageInfo(img(k))).toEqual({ ext: "jpg", width: 150, height: 150 });
    expect(imageInfo(img("anim"))).toBeNull(); expect(imageInfo(img("png"))).toBeNull(); expect(imageInfo(new TextEncoder().encode("<svg onload=alert(1)>"))).toBeNull(); expect(imageInfo(new Uint8Array())).toBeNull();
  });
  it("następny awatar zastępuje poprzedni: zostaje jeden plik", async () => {
    const a = (await (await call("PUT", "/me/avatar", img("lossy"))).json() as any).avatar, b = (await (await call("PUT", "/me/avatar", img("jpg"))).json() as any).avatar;
    expect(a).toMatch(/^[0-9a-f]{32}\.webp$/); expect(b).toMatch(/\.jpg$/); expect([...files.keys()]).toEqual(["avatars/" + b]);
    expect(chat.setAvatar).toHaveBeenLastCalledWith(userId, b); expect((await (await call("GET", "/me")).json() as any).profile.avatar).toBe(b);
    const shown = await call("GET", "/avatar/" + b, undefined, false); expect([shown.status, shown.headers.get("content-type"), shown.headers.get("x-content-type-options")]).toEqual([200, "image/jpeg", "nosniff"]);
    expect((await call("GET", "/avatar/" + a, undefined, false)).status).toBe(404); expect((await call("GET", "/avatar/..%2Fvalue.webp", undefined, false)).status).toBe(404);
  });
  it("odrzuca za duży, niekwadratowy i niebędący obrazem plik; bez logowania nie zapisuje", async () => {
    for (const body of [img("big"), img("wide"), img("png"), new Uint8Array(60_001)]) expect((await call("PUT", "/me/avatar", body)).status).toBeGreaterThanOrEqual(400);
    expect((await call("PUT", "/me/avatar", img("lossy"), false)).status).toBe(401); expect(files.size).toBe(0);
  });
  it("zbyt szybka zmiana nie zostawia pliku, a usunięcie konta i awatara kasuje plik", async () => {
    mocks.blocked = true; expect((await call("PUT", "/me/avatar", img("lossy"))).status).toBe(429); expect(files.size).toBe(0);
    mocks.blocked = false; await call("PUT", "/me/avatar", img("lossy")); expect(files.size).toBe(1);
    expect((await call("DELETE", "/me/avatar")).status).toBe(200); expect(files.size).toBe(0); expect(chat.setAvatar).toHaveBeenLastCalledWith(userId, null);
    await call("PUT", "/me/avatar", img("lossy")); expect((await call("DELETE", "/me", JSON.stringify({ confirm: "Sowa7" }))).status).toBe(200); expect(files.size).toBe(0);
  });
});
