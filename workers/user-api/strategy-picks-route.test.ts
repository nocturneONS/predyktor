import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ neon: vi.fn() }));
vi.mock("@neondatabase/serverless", () => ({ neon: mocks.neon }));
import userApi from "./index";

const origin = "https://nocturneons.github.io";
const userId = "00000000-0000-4000-8000-000000000009";
let role = "user";
let plan: string | null = null;

const kickoff = new Date(Date.now() + 3600_000).toISOString();
const allocations = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [String(100 + i), {
  match: { status: "pending", kickoffUtc: new Date(Date.parse(kickoff) + i * 60_000).toISOString(), playerA: "A", playerB: "B" },
  zeus: { odds: 1.8, oddsSource: "sts", selection: "A WIN" },
}]));
const bucket = { get: async (key: string) => key === "dashboard/latest/strategies.json"
  ? { text: async () => JSON.stringify({ generated_at: new Date().toISOString(), allocations }) } : null };

function call(auth = true) {
  return userApi.fetch(new Request("https://api.example/strategy-picks", {
    headers: { Origin: origin, ...(auth ? { Authorization: "Bearer t" } : {}) },
  }), {
    NEON_DATABASE_URL: "postgres://user-db", SUPABASE_URL: "https://auth.example.invalid",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", ALLOWED_ORIGINS: origin, DEPLOYMENT_ENV: "production",
    PUBLIC_SNAPSHOTS: bucket,
  } as unknown as Parameters<typeof userApi.fetch>[1]);
}

beforeEach(() => {
  mocks.neon.mockReset();
  mocks.neon.mockImplementation(() => async (strings: TemplateStringsArray) => {
    const text = strings.join("?");
    if (text.includes("app_private.sync_user_profile")) return [{ auth_user_id: userId, role, status: "active" }];
    if (text.includes("FROM app_private.user_entitlements")) return plan ? [{ plan, valid_until: null }] : [];
    return [];
  });
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => new Response(JSON.stringify({ id: userId, email: "u@example.invalid" }),
    { status: 200, headers: { "content-type": "application/json" } })));
});

describe("GET /strategy-picks", () => {
  it("serves guests (no sign-in) the Free scope only", async () => {
    role = "user"; plan = null;
    const response = await call(false);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ plan: "free", limit: 3, count: 3 });
  });
  it("gives Free the first 3 picks, private and uncached", async () => {
    role = "user"; plan = null;
    const response = await call();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = await response.json() as any;
    expect(body).toMatchObject({ plan: "free", limit: 3, total_count: 5, count: 3 });
    expect(Object.keys(body.allocations)).toEqual(["100", "101", "102"]);
  });
  it("gives Premium every pick", async () => {
    role = "user"; plan = "premium";
    const body = await (await call()).json() as any;
    expect(body).toMatchObject({ plan: "premium", limit: null, count: 5 });
  });
});
