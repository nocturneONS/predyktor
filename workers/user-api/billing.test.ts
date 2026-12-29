import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ neon: vi.fn(), queries: [] as Array<{ text: string; values: unknown[] }> }));
vi.mock("@neondatabase/serverless", () => ({ neon: mocks.neon }));
import { HDKey } from "@scure/bip32";
import { checksumAddress, depositAddress } from "../shared/deposit-address";
import { formatUnits } from "./billing";
import userApi from "./index";

// Publicznie znany seed testowy („test test … junk”, Hardhat/Anvil). Nigdy nie trzymać na nim środków.
const SEED = Uint8Array.from("9dfc3c64c2f8bede1533b6a79f8570e5943e0b8fd1cf77107adf7b72cef42185d564a3aee24cab43f80e3c4538087d70fc824eabbad596a23c97b6ee8322ccc0".match(/../g)!, (h) => parseInt(h, 16));
const account = HDKey.fromMasterSeed(SEED).derive("m/44'/60'/0'");
const XPUB = account.publicExtendedKey;
const FIRST = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", SECOND = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const OK = { consent: true, consent_version: "2026-12-25", terms_version: "2026-12-25", lang: "pl" };
const uid = "00000000-0000-4000-8000-000000000001", oid = "00000000-0000-4000-8000-0000000000aa";
const origin = "https://nocturneons.github.io";
const row = (over = {}) => ({ id: oid, plan: "month", asset: "usdc-polygon", symbol: "USDC", network: "polygon", chain_id: "137",
  contract: "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359", decimals: 6, amount_units: "19990000", received_units: "0", address: SECOND.toLowerCase(), address_index: "1",
  status: "pending", review_reason: null, created_at: "x", expires_at: "y", paid_at: null, ...over });
let responder: (text: string) => unknown[];

function call(method: string, path: string, body?: unknown, over: Record<string, unknown> = {}, auth = true) {
  return userApi.fetch(new Request("https://api.example" + path, { method, headers: { ...(auth ? { Authorization: "Bearer t" } : {}), Origin: origin, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body) }), {
    NEON_DATABASE_URL: "postgres://user-db", SUPABASE_URL: "https://auth.example.invalid", SUPABASE_PUBLISHABLE_KEY: "k", ALLOWED_ORIGINS: origin,
    DEPLOYMENT_ENV: "production", BILLING_ENABLED: "true", BILLING_DEPOSIT_XPUB: XPUB, ...over } as Parameters<typeof userApi.fetch>[1]);
}
beforeEach(() => {
  mocks.queries.length = 0;
  responder = (t) => t.includes("prepare_order") ? [{ existing_order: null, address_index: "1" }] : t.includes("create_order") ? [{ id: oid }] : t.includes("user_orders") ? [row()] : [];
  mocks.neon.mockImplementation(() => async (s: TemplateStringsArray, ...values: unknown[]) => {
    const text = s.join("?"); mocks.queries.push({ text, values });
    return text.includes("sync_user_profile") ? [{ auth_user_id: uid, role: "user", status: "active" }] : responder(text);
  });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ id: uid, email: "a@example.invalid" }), { status: 200 })));
});
afterEach(() => vi.unstubAllGlobals());

describe("adres z klucza publicznego", () => {
  it("zgadza się ze znanymi adresami portfela i jest inny dla każdego numeru", () => {
    expect(depositAddress(XPUB, 0)).toBe(FIRST);
    expect(depositAddress(XPUB, 1)).toBe(SECOND);
    expect(new Set(Array.from({ length: 200 }, (_, i) => depositAddress(XPUB, i))).size).toBe(200);
  });
  it("odrzuca klucz prywatny, zły poziom, uszkodzony klucz i zły numer, bez wypisywania klucza", () => {
    for (const bad of [account.privateExtendedKey, "", XPUB.slice(0, -1) + (XPUB.endsWith("1") ? "2" : "1")]) {
      let message = ""; try { depositAddress(bad, 0); } catch (e) { message = (e as Error).message; }
      expect(message).toBe("deposit_xpub_invalid");
    }
    expect(() => depositAddress(HDKey.fromMasterSeed(SEED).publicExtendedKey, 0)).toThrow("not_account_level");
    for (const i of [-1, 1.5, 2 ** 31, NaN]) expect(() => depositAddress(XPUB, i)).toThrow("deposit_index_invalid");
    expect(() => checksumAddress("0x12")).toThrow();
  });
});

describe("zamówienia", () => {
  it("kwoty bez liczb zmiennoprzecinkowych", () => {
    expect(["19990000", "199000000", "5", "0", "9990001"].map((u) => formatUnits(u, 6))).toEqual(["19.99", "199.00", "0.000005", "0.00", "9.990001"]);
  });
  it("bez włącznika tras nie ma, bez klucza 503, bez logowania 401", async () => {
    expect((await call("GET", "/billing/options", undefined, { BILLING_ENABLED: undefined })).status).toBe(404);
    expect((await call("POST", "/billing/orders", { plan: "month", asset: "usdc-polygon", ...OK }, { BILLING_DEPOSIT_XPUB: undefined })).status).toBe(503);
    expect((await call("GET", "/billing/orders", undefined, {}, false)).status).toBe(401);
  });
  it("tworzy zamówienie z adresem z klucza; ceny z żądania nie bierze", async () => {
    const r = await call("POST", "/billing/orders", { plan: "month", asset: "usdc-polygon", amount: 1, price_cents: 1, ...OK });
    expect(r.status).toBe(201);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect((await r.json() as any).order).toMatchObject({ address: SECOND, amount: "19.99", missing: "19.99", network: "polygon", status: "pending" });
    expect(mocks.queries.find((q) => q.text.includes("create_order"))!.values).toEqual([uid, "month", "usdc-polygon", "1", SECOND, "2026-12-25", "2026-12-25", "pl"]);
  });
  it("powtórne kliknięcie zwraca to samo zamówienie", async () => {
    const base = responder; responder = (t) => t.includes("prepare_order") ? [{ existing_order: oid, address_index: null }] : base(t);
    expect((await call("POST", "/billing/orders", { plan: "month", asset: "usdc-polygon", ...OK })).status).toBe(200);
    expect(mocks.queries.some((q) => q.text.includes("create_order"))).toBe(false);
  });
  it("nie pokazuje adresu podmienionego w bazie", async () => {
    responder = () => [row({ address: FIRST.toLowerCase() })];
    const r = await call("GET", "/billing/orders/" + oid);
    expect(r.status).toBeGreaterThanOrEqual(500);
    expect((await r.text()).toLowerCase()).not.toContain(FIRST.toLowerCase());
  });
  it("odmowy bazy mają właściwy kod, złe dane 400, cudze zamówienie 404", async () => {
    for (const [code, status] of [["already_lifetime", 409], ["too_many_orders", 429], ["asset_unavailable", 400], ["statement_outdated", 409]] as const) {
      responder = (t) => { if (t.includes("prepare_order")) throw new Error(code); return []; };
      const r = await call("POST", "/billing/orders", { plan: "month", asset: "usdc-polygon", ...OK });
      expect([r.status, (await r.text()).includes(code)]).toEqual([status, true]);
    }
    for (const body of [{}, { plan: "month" }, { plan: "x' OR 1=1", asset: "usdc-polygon" }, { plan: 5, asset: 5 }]) expect((await call("POST", "/billing/orders", body)).status).toBe(400);
    responder = () => [];
    expect((await call("GET", "/billing/orders/" + oid)).status).toBe(404);
  });
});

describe("wiadomość do monitora wpłat", () => {
  it("wychodzi po utworzeniu i przy oglądaniu, nie po zapłacie, a jej błąd nie psuje zamówienia", async () => {
    const watch = vi.fn(async (_order: unknown) => ({ ok: true })), times = { created_at: "2026-12-25T10:00:00Z", expires_at: "2026-12-25T11:00:00Z" };
    const base = responder; let extra: Record<string, unknown> = times;
    responder = (t) => t.includes("user_orders") ? [row(extra)] : base(t);
    const env = { BILLING_MONITOR: { watch } };
    expect((await call("POST", "/billing/orders", { plan: "month", asset: "usdc-polygon", ...OK }, env)).status).toBe(201);
    expect(watch).toHaveBeenCalledWith({ id: oid, address: SECOND.toLowerCase(), chain_id: 137, created_at: 1798192800, expires_at: 1798196400 });
    await call("GET", "/billing/orders/" + oid, undefined, env); expect(watch).toHaveBeenCalledTimes(2);
    extra = { ...times, status: "paid", paid_at: "z" }; await call("GET", "/billing/orders/" + oid, undefined, env); expect(watch).toHaveBeenCalledTimes(2);
    extra = times; watch.mockRejectedValue(new Error("x"));
    expect((await call("POST", "/billing/orders", { plan: "month", asset: "usdc-polygon", ...OK }, env)).status).toBe(201);
  });
});

describe("zgody i panel admina", () => {
  it("bez wyraźnej zgody nie ma zamówienia ani numeru adresu", async () => {
    for (const over of [{ consent: undefined }, { consent: false }, { consent: "true" }, { consent: 1 }, { consent_version: undefined }, { terms_version: 5 }, { lang: "x'" }]) {
      const r = await call("POST", "/billing/orders", { plan: "month", asset: "usdc-polygon", ...OK, ...over });
      expect([r.status, (await r.text()).includes("consent_required")]).toEqual([400, true]);
    }
    expect(mocks.queries.some((q) => /prepare_order|create_order/.test(q.text))).toBe(false);
  });
  it("powtórne kliknięcie też zapisuje zgodę; opcje podają treść oświadczenia z bazy", async () => {
    const base = responder; responder = (t) => t.includes("prepare_order") ? [{ existing_order: oid, address_index: null }] : base(t);
    await call("POST", "/billing/orders", { plan: "month", asset: "usdc-polygon", ...OK });
    expect(mocks.queries.find((q) => q.text.includes("accept_statements"))!.values).toEqual([uid, oid, "2026-12-25", "2026-12-25", "pl"]);
    responder = (t) => t.includes("'immediate_delivery'") ? [{ version: "v", lang: "de", text: "Ich stimme zu" }] : t.includes("'terms'") ? [{ version: "v", lang: "pl" }] : [];
    expect(await (await call("GET", "/billing/options?lang=de")).json()).toMatchObject({ consent: { lang: "de", text: "Ich stimme zu" }, terms: { version: "v" } });
    responder = () => []; expect((await call("GET", "/billing/options")).status).toBe(503);
  });
  it("panel: tylko admin, tylko gdy włączone; decyzja z powodem", async () => {
    expect((await call("GET", "/admin/billing/orders", undefined, { NEON_ADMIN_DATABASE_URL: "postgres://a" })).status).toBe(403);
    mocks.neon.mockImplementation(() => async (s: TemplateStringsArray, ...values: unknown[]) => { const text = s.join("?"); mocks.queries.push({ text, values }); return text.includes("sync_user_profile") ? [{ auth_user_id: uid, role: "admin", status: "active" }] : responder(text); });
    const env = { NEON_ADMIN_DATABASE_URL: "postgres://a" }, path = "/admin/billing/orders/" + oid;
    expect((await call("GET", "/admin/billing/orders", undefined, { ...env, BILLING_ENABLED: undefined })).status).toBe(404);
    responder = (t) => t.includes("quarter_usd") ? [{ review: 1, quarter_count: 2, quarter_usd: "39.98" }] : [row({ email: "a@b.c", plan_code: "month", received_units: "20000000", review_reason: "overpaid" })];
    const list = await (await call("GET", "/admin/billing/orders?filter=all&q=50%25_", undefined, env)).json() as any;
    expect(list).toMatchObject({ filter: "all", summary: { quarter_usd: "39.98" }, orders: [{ email: "a@b.c", amount: "19.99", received: "20.00", address: SECOND }] });
    expect(mocks.queries.some((q) => q.values.includes("%50\\%\\_%"))).toBe(true);
    expect((await call("POST", path + "/resolve", { action: "grant" }, env)).status).toBe(400);
    responder = () => { throw new Error("no_confirmed_payment"); }; 
    mocks.neon.mockImplementation(() => async (s: TemplateStringsArray, ...values: unknown[]) => { const text = s.join("?"); if (text.includes("admin_resolve")) { mocks.queries.push({ text, values }); throw new Error("no_confirmed_payment"); } return text.includes("sync_user_profile") ? [{ auth_user_id: uid, role: "admin", status: "active" }] : []; });
    expect((await call("POST", path + "/resolve", { action: "grant", note: "x" }, env)).status).toBe(409);
    expect(mocks.queries.at(-1)!.values).toEqual([oid, "grant", "x", uid]);
  });
  it("tryb próby: płatności istnieją tylko dla admina", async () => {
    const trial = { BILLING_ENABLED: "admin", NEON_ADMIN_DATABASE_URL: "postgres://a" };
    for (const path of ["/billing/options", "/billing/orders", "/billing/orders/" + oid]) {
      expect((await call("GET", path, undefined, trial, false)).status).toBe(404); // gość
      expect((await call("GET", path, undefined, trial)).status).toBe(404); // zwykłe konto
    }
    expect((await call("POST", "/billing/orders", { plan: "month", asset: "usdc-polygon", ...OK }, trial)).status).toBe(404);
    expect(mocks.queries.some((q) => q.text.includes("billing."))).toBe(false);
    expect((await call("GET", "/me", undefined, trial, false)).status).toBe(401); // reszta strony bez zmian
    for (const odd of ["TRUE", "1", "Admin", ""]) expect((await call("GET", "/billing/orders", undefined, { BILLING_ENABLED: odd })).status).toBe(404);
    mocks.neon.mockImplementation(() => async (s: TemplateStringsArray, ...values: unknown[]) => { const text = s.join("?"); return text.includes("sync_user_profile") ? [{ auth_user_id: uid, role: "admin", status: "active" }] : responder(text); });
    expect((await call("GET", "/billing/orders", undefined, trial)).status).toBe(200);
    expect((await call("POST", "/billing/orders", { plan: "month", asset: "usdc-polygon", ...OK }, trial)).status).toBe(201);
  });
  it("podgląd adresów kasy: przed włączeniem, tylko dla admina, bez pokazywania klucza", async () => {
    const env = { NEON_ADMIN_DATABASE_URL: "postgres://a", BILLING_ENABLED: undefined };
    expect((await call("GET", "/admin/billing/wallet", undefined, env)).status).toBe(403);
    mocks.neon.mockImplementation(() => async (s: TemplateStringsArray) => s.join("?").includes("sync_user_profile") ? [{ auth_user_id: uid, role: "admin", status: "active" }] : []);
    const text = await (await call("GET", "/admin/billing/wallet", undefined, env)).text(), d = JSON.parse(text);
    expect(d).toMatchObject({ mode: "off", problem: null }); expect(d.addresses.slice(0, 2)).toEqual([{ path: "m/44'/60'/0'/0/0", address: FIRST }, { path: "m/44'/60'/0'/0/1", address: SECOND }]); expect(d.addresses).toHaveLength(3); expect(text).not.toContain("xpub");
    const bad = await (await call("GET", "/admin/billing/wallet", undefined, { ...env, BILLING_DEPOSIT_XPUB: account.privateExtendedKey })).text(); expect(JSON.parse(bad)).toMatchObject({ problem: "deposit_xpub_invalid", addresses: [] }); expect(bad).not.toContain("xprv");
    expect(await (await call("GET", "/admin/billing/wallet", undefined, { ...env, BILLING_DEPOSIT_XPUB: undefined })).json()).toMatchObject({ problem: "missing" });
  });
});
