import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ neon: vi.fn(), queries: [] as Array<{ text: string; values: unknown[] }> }));
vi.mock("@neondatabase/serverless", () => ({ neon: mocks.neon }));

import userApi from "./index";

const adminId = "00000000-0000-4000-8000-000000000001";
const targetId = "00000000-0000-4000-8000-000000000002";
const tipId = "00000000-0000-4000-8000-0000000000aa";
const origin = "https://nocturneons.github.io";
const profile: { auth_user_id: string; email: string; display_name: string | null; role: string; status: string } = { auth_user_id: adminId, email: "a@example.invalid", display_name: "A", role: "admin", status: "active" };

let responder: (text: string, values: unknown[]) => unknown[] = () => [];

function env() {
  return {
    NEON_DATABASE_URL: "postgres://user-db", NEON_ADMIN_DATABASE_URL: "postgres://admin-db",
    SUPABASE_URL: "https://auth.example.invalid", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
    ALLOWED_ORIGINS: origin, DEPLOYMENT_ENV: "production",
  } as Parameters<typeof userApi.fetch>[1];
}

function call(method: string, path: string, body?: unknown) {
  return userApi.fetch(new Request("https://api.example" + path, {
    method, headers: { Authorization: "Bearer t", Origin: origin, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env());
}

beforeEach(() => {
  mocks.queries.length = 0;
  responder = () => [];
  mocks.neon.mockReset();
  mocks.neon.mockImplementation(() => async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?");
    mocks.queries.push({ text, values });
    if (text.includes("app_private.sync_user_profile")) return [profile];
    return responder(text, values);
  });
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => new Response(JSON.stringify({ id: adminId, email: profile.email }),
    { status: 200, headers: { "content-type": "application/json" } })));
});

const postId = "00000000-0000-4000-8000-0000000000cc";
const put = vi.fn(async () => ({}));
const news = {
  getPost: vi.fn(async () => ({ ok: true, post: { id: postId, slug: "berrettini-nie-zagra", lead: "L", match_label: null } })),
  setCover: vi.fn(async (_id: string, key: string) => ({ ok: true, post: { id: postId, cover_key: key } })),
  publishPost: vi.fn(async () => ({ ok: true, published_now: true, post: { id: postId, slug: "berrettini-nie-zagra", lead: "Lead wpisu", match_label: null } })),
  publicPost: vi.fn(async (slug: string) => slug === "jest" ? { ok: true, post: { slug } } : { ok: false, error: "not_found" }),
  countRead: vi.fn(async () => ({ ok: true })),
  feed: vi.fn(async () => ({ ok: true, topics: { general: [{ id: "a", kind: "post" }], injury: [], transfer: [] }, trending: [{ id: "b", kind: "post" }], latest: [{ id: "c", kind: "post" }, { id: "d", kind: "post" }], next: "5_d" })),
};
const alerts = { notifyNews: vi.fn(async () => ({ ok: true, sent: 2 })) };
const envN = () => ({ ...env(), NEWS: news, ALERTS: alerts, PUBLIC_SNAPSHOTS: { put, get: async () => null } }) as any;
const callN = (method: string, path: string, body?: BodyInit, type = "application/json") => userApi.fetch(new Request("https://api.example" + path, {
  method, headers: { Authorization: "Bearer t", Origin: origin, "content-type": type }, body }), envN());

describe("wpisy blogowe — trasy (22.12.2026)", () => {
  it("zdjęcie: tylko WebP do 1,5 MB, zapis w R2 pod news/covers/", async () => {
    const webp = new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80, 1, 2, 3]);
    const ok = await callN("POST", `/admin/news/posts/${postId}/cover`, webp, "image/webp");
    expect(ok.status).toBe(200);
    expect((put.mock.calls[0] as any)[0]).toMatch(/^news\/covers\/berrettini-nie-zagra-\d+\.webp$/);
    const inText = await (await callN("POST", `/admin/news/posts/${postId}/image`, webp, "image/webp")).json() as any;
    expect(inText.name).toMatch(/^w-berrettini-nie-zagra-\d{13}\.webp$/); expect(news.setCover).toHaveBeenCalledTimes(1);
    const png = await callN("POST", `/admin/news/posts/${postId}/cover`, new Uint8Array([137, 80, 78, 71, 0, 0, 0, 0, 0, 0, 0, 0, 0]), "image/webp");
    expect(png.status).toBe(400);
  });
  it("publikacja nie wysyła alertu na Telegram (usunięte 26.12.2026)", async () => {
    const r = await callN("POST", `/admin/news/posts/${postId}/publish`, "{}");
    expect(r.status).toBe(200);
    expect(alerts.notifyNews).not.toHaveBeenCalled(); expect(await r.json()).not.toHaveProperty("alert");
  });
  it("publiczny wpis po adresie, bez logowania", async () => {
    const pub = (slug: string) => userApi.fetch(new Request("https://api.example/news/post?slug=" + slug, { headers: { Origin: origin } }), envN());
    expect((await pub("jest")).status).toBe(200);
    expect((await pub("brak")).status).toBe(404);
    expect((await pub("..%2Fx")).status).toBe(400);
  });
  it("tłumaczenia: prawdziwe powiązanie AI_WRITER, odczyt z ?lang i praca w tle po publikacji", async () => {
    const ai = { translations: vi.fn(async () => []), translateMissing: vi.fn(async () => ({ done: 1, failed: 0, skipped: 0 })) }, waited: Promise<unknown>[] = [];
    const listPosts = vi.fn(async (st: string) => ({ ok: true, posts: st === "published" ? [{ id: postId }] : [] })), published = vi.fn(async () => ({ ok: true, items: [] }));
    const e = { ...envN(), AI_WRITER: ai, NEWS: { ...news, listPosts, published } } as any;
    await userApi.fetch(new Request("https://api.example/news/post?slug=jest&lang=de", { headers: { Origin: origin } }), e);
    expect(ai.translations).toHaveBeenCalledWith("post", expect.any(Array), "de");
    const r = await userApi.fetch(new Request(`https://api.example/admin/news/posts/${postId}/publish`, { method: "POST", headers: { Authorization: "Bearer t", Origin: origin, "content-type": "application/json" }, body: "{}" }), e, { waitUntil: (p) => { waited.push(p); } });
    expect(r.status).toBe(200); await Promise.all(waited);
    expect(new Set(ai.translateMissing.mock.calls.map((c: any[]) => c[2])).size).toBe(5);
  });
});

describe("strona główna newsów (25.12.2026)", () => {
  const guest = (path: string, init: RequestInit = {}) => userApi.fetch(new Request("https://api.example" + path, { ...init, headers: { Origin: origin, "content-type": "application/json", "cf-connecting-ip": "203.0.113.7" } }), envN());
  it("gość dostaje sekcje, a zły kursor nie sięga do bazy", async () => {
    const r = await guest("/news/feed?limit=4&before=9_x&skip=a,b,;DROP"); expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ topics: { general: [{ id: "a", kind: "post" }], injury: [], transfer: [] }, trending: [{ id: "b", kind: "post" }], latest: [{ id: "c", kind: "post" }, { id: "d", kind: "post" }], next: "5_d" });
    expect(news.feed).toHaveBeenLastCalledWith(4, "9_x", ["a", "b"]);
    const n = news.feed.mock.calls.length; expect((await guest("/news/feed?before=zle")).status).toBe(400); expect(news.feed.mock.calls.length).toBe(n);
  });
  it("odczyt: powtórka z tego samego adresu nie podbija licznika", async () => {
    for (let i = 0; i < 3; i++) expect((await guest("/news/read", { method: "POST", body: JSON.stringify({ slug: "jest" }) })).status).toBe(200);
    expect(news.countRead).toHaveBeenCalledTimes(1);
    expect((await guest("/news/read", { method: "POST", body: JSON.stringify({ slug: "../x" }) })).status).toBe(400);
  });
});
