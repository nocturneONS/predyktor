import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ neon: vi.fn(), respond: (_: string): unknown[] => [] }));
vi.mock("@neondatabase/serverless", () => ({ neon: mocks.neon }));
import userApi, { AccessRpc } from "./index";

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const origin = "https://owltips.app", past = "2020-01-01T00:00:00Z", future = "2099-01-01T00:00:00Z";
let role = "user", plan: unknown[] = [];
const alerts = { getStatus: vi.fn(async () => ({ ok: true })), createLinkCode: vi.fn(async () => ({ ok: true })), updatePrefs: vi.fn(async () => ({ ok: true })), unlink: vi.fn(async () => ({ ok: true })), sendTest: vi.fn(async () => ({ ok: true })) };
// Data otwarcia w przeszłości: test dotyczy planu, nie zamknięcia strony przed premierą.
const env = () => ({ NEON_DATABASE_URL: "postgres://u", SUPABASE_URL: "https://auth.example.invalid", SUPABASE_PUBLISHABLE_KEY: "k", ALLOWED_ORIGINS: origin, DEPLOYMENT_ENV: "production", SITE_OPEN_AT: past, ALERTS: alerts }) as any;
const call = (method: string, path = "") => userApi.fetch(new Request("https://api.example/alerts/telegram" + path, { method, headers: { Authorization: "Bearer t", Origin: origin, "content-type": "application/json" }, body: method === "PATCH" ? "{}" : undefined }), env());

beforeEach(() => {
  role = "user"; plan = []; Object.values(alerts).forEach((f) => f.mockClear());
  mocks.respond = (text) => text.includes("sync_user_profile") ? [{ auth_user_id: id(1), email: "u@example.invalid", display_name: "Sowa7", role, status: "active" }] : text.includes("user_entitlements") ? plan : [];
  mocks.neon.mockImplementation(() => async (s: TemplateStringsArray) => mocks.respond(s.join("?")));
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ id: id(1), email: "u@example.invalid" }), { status: 200 })));
});

describe("alerty Telegram dla każdego konta (28.12.2026)", () => {
  it.each([["bez planu", []], ["po wygaśnięciu", [{ plan: "premium", valid_until: past }]]])("Free %s: ma alerty, a plan idzie z serwera", async (_n, rows) => {
    plan = rows;
    for (const [m, p] of [["GET", ""], ["POST", "/link"], ["PATCH", ""], ["POST", "/test"]]) expect((await call(m, p)).status, m + p).toBe(200);
    expect(alerts.createLinkCode).toHaveBeenCalledWith(id(1), "free", false); expect(alerts.updatePrefs).toHaveBeenCalledWith(id(1), {}, "free", false, undefined);
    expect(await (await call("GET")).json()).toMatchObject({ premium: false });
    expect((await call("DELETE")).status).toBe(200); expect(alerts.unlink).toHaveBeenCalledWith(id(1));
  });
  it("Premium i admin mają dostęp", async () => {
    plan = [{ plan: "premium", valid_until: future }]; expect((await call("GET")).status).toBe(200);
    plan = []; role = "admin"; expect((await call("POST", "/link")).status).toBe(200);
  });
});

describe("AccessRpc.premiumUsers", () => {
  it("zostawia ważne Premium, admina i obsługę; błąd bazy to ok: false", async () => {
    const rpc = new (AccessRpc as any)({}, env()) as AccessRpc;
    const row = (n: number, x = {}) => ({ id: id(n), role: "user", plan: null, valid_until: null, staff: false, ...x });
    mocks.respond = () => [row(1), row(2, { plan: "premium", valid_until: future }), row(3, { plan: "premium", valid_until: past }), row(4, { role: "admin" }), row(5, { staff: true })];
    expect(await rpc.premiumUsers([1, 2, 3, 4, 5].map(id))).toMatchObject({ ok: true, ids: [id(2), id(4), id(5)] });
    expect(await rpc.premiumUsers(["zle"])).toMatchObject({ ok: true, ids: [] });
    mocks.respond = () => { throw new Error("down"); };
    expect(await rpc.premiumUsers([id(1)])).toEqual({ ok: false, ids: [] });
  });
});

it("nowy typ dla bota: najwyższy kurs z publikacji, bez nazw bukmacherów (31.12.2026, 20:33)", async () => {
  const rpc = new (AccessRpc as any)({}, env()) as AccessRpc, row = (n: number, priced: unknown) => ({ id: id(n), label: "Typ", market_key: "NBA_WINNER", line: null, priced });
  mocks.respond = () => [row(1, { odds: 1.8, books: [{ provider: "sts", current: 1.8 }, { provider: "betclic", current: 1.92 }] }), row(2, { odds: 1.5, books: null }), row(3, null)];
  const r = await rpc.newTips(); expect(r.tips.map((t) => t.odds)).toEqual([1.92, 1.5, null]); expect(JSON.stringify(r)).not.toMatch(/sts|betclic|books|priced/);
});
