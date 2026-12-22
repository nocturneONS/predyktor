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
    const png = await callN("POST", `/admin/news/posts/${postId}/cover`, new Uint8Array([137, 80, 78, 71, 0, 0, 0, 0, 0, 0, 0, 0, 0]), "image/webp");
    expect(png.status).toBe(400);
  });
  it("publikacja teraz wysyła alert z linkiem do wpisu", async () => {
    const r = await callN("POST", `/admin/news/posts/${postId}/publish`, "{}");
    expect(r.status).toBe(200);
    expect((alerts.notifyNews.mock.calls[0] as any)[0]).toMatchObject({ url: "https://owltips.app/news/berrettini-nie-zagra", summary: "Lead wpisu" });
  });
  it("publiczny wpis po adresie, bez logowania", async () => {
    const pub = (slug: string) => userApi.fetch(new Request("https://api.example/news/post?slug=" + slug, { headers: { Origin: origin } }), envN());
    expect((await pub("jest")).status).toBe(200);
    expect((await pub("brak")).status).toBe(404);
    expect((await pub("..%2Fx")).status).toBe(400);
  });
});
