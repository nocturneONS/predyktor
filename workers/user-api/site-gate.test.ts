import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ neon: vi.fn(), staff: false }));
vi.mock("@neondatabase/serverless", () => ({ neon: mocks.neon }));
import userApi from "./index";
import { siteClosed, validPass } from "./site-gate";

const OPEN = "2027-01-13T23:00:01Z", secret = "tajny-klucz-testowy", pass = (exp: number) => exp + "." + createHmac("sha256", secret).update("owl-gate:" + exp).digest("hex");
const NEWS = { feed: async () => ({ topics: { general: [], injury: [], transfer: [] }, trending: [], latest: [], next: null }), publicPost: async () => ({ ok: true, post: { id: "1", title: "T" } }) };
const env = (over = {}) => ({ NEON_DATABASE_URL: "postgres://u", NEON_ADMIN_DATABASE_URL: "postgres://a", SUPABASE_URL: "https://auth.example.invalid", SUPABASE_PUBLISHABLE_KEY: "k", DEPLOYMENT_ENV: "production", SITE_OPEN_AT: OPEN, GATE_SECRET: secret, NEWS, ...over }) as any;
const get = (path: string, headers: Record<string, string> = {}, e = env()) => userApi.fetch(new Request("https://api.example" + path, { headers }), e);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-26T00:00:00Z") }); mocks.staff = false;
  mocks.neon.mockImplementation(() => async (s: TemplateStringsArray) => s.join("?").includes("AS staff FROM") ? [{ staff: mocks.staff }] : []);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ id: "00000000-0000-4000-8000-000000000001", email: "a@example.invalid" })));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
describe("strona przed otwarciem", () => {
  it("zamyka każdą trasę dla gościa i zwykłego konta", async () => {
    for (const p of ["/news/feed", "/news", "/news/slugs", "/news/post?slug=abc", "/standings?id=atp", "/tip-statistics", "/history/stats", "/community/ranking", "/value", "/tips", "/me", "/nickname-available?name=Sowa", "/admin/news"]) for (const h of [{}, { authorization: "Bearer t" }]) {
      const r = await get(p, h as any); expect([p, r.status, ((await r.json()) as any).error]).toEqual([p, 403, "not_open"]);
    }
  });
  it("wpuszcza admina i redaktora, a przepustkę tylko do odczytu newsów", async () => {
    mocks.staff = true; expect((await get("/news/feed", { authorization: "Bearer t" })).status).toBe(200); mocks.staff = false;
    const good = { "x-owl-gate": pass(Date.now() + 60e3) };
    expect((await get("/news/post?slug=abc", good)).status).toBe(200); expect((await get("/tip-statistics", good)).status).toBe(403); expect((await get("/admin/news", good)).status).toBe(403);
    expect((await get("/news/feed", { "x-owl-gate": pass(Date.now() - 1) })).status).toBe(403);
    expect(await validPass(pass(Date.now() + 60e3).replace(/.$/, (c) => c === "0" ? "1" : "0"), secret)).toBe(false); expect(await validPass(pass(Date.now() + 60e3), undefined)).toBe(false);
  });
  it("zostawia test dostępności i otwiera się sama co do sekundy", async () => {
    expect((await get("/health")).status).toBe(200); expect((await get("/history/stats", { "user-agent": "synthetic-monitoring-agent/1" })).status).toBe(200);
    vi.setSystemTime(Date.parse(OPEN) - 1); expect(siteClosed(env())).toBe(true); expect((await get("/news/feed")).status).toBe(403);
    vi.setSystemTime(Date.parse(OPEN)); expect((await get("/news/feed")).status).toBe(200);
    expect(siteClosed({})).toBe(false);
  });
  it("data otwarcia to 14.01.2027, 00:00:01 czasu polskiego", async () => {
    const at = /SITE_OPEN_AT = "([^"]+)"/.exec((await import("node:fs")).readFileSync("wrangler.user-api.toml", "utf8"))![1]!;
    expect(new Date(at).toLocaleString("pl-PL", { timeZone: "Europe/Warsaw" })).toBe("14.01.2027, 00:00:01");
  });
});
