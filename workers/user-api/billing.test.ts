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
    expect((await call("POST", "/billing/orders", { plan: "month", asset: "usdc-polygon" }, { BILLING_DEPOSIT_XPUB: undefined })).status).toBe(503);
    expect((await call("GET", "/billing/orders", undefined, {}, false)).status).toBe(401);
  });
  it("tworzy zamówienie z adresem z klucza; ceny z żądania nie bierze", async () => {
    const r = await call("POST", "/billing/orders", { plan: "month", asset: "usdc-polygon", amount: 1, price_cents: 1 });
    expect(r.status).toBe(201);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect((await r.json() as any).order).toMatchObject({ address: SECOND, amount: "19.99", missing: "19.99", network: "polygon", status: "pending" });
    expect(mocks.queries.find((q) => q.text.includes("create_order"))!.values).toEqual([uid, "month", "usdc-polygon", "1", SECOND]);
  });
  it("powtórne kliknięcie zwraca to samo zamówienie", async () => {
    const base = responder; responder = (t) => t.includes("prepare_order") ? [{ existing_order: oid, address_index: null }] : base(t);
    expect((await call("POST", "/billing/orders", { plan: "month", asset: "usdc-polygon" })).status).toBe(200);
    expect(mocks.queries.some((q) => q.text.includes("create_order"))).toBe(false);
  });
  it("nie pokazuje adresu podmienionego w bazie", async () => {
    responder = () => [row({ address: FIRST.toLowerCase() })];
    const r = await call("GET", "/billing/orders/" + oid);
    expect(r.status).toBeGreaterThanOrEqual(500);
    expect((await r.text()).toLowerCase()).not.toContain(FIRST.toLowerCase());
  });
  it("odmowy bazy mają właściwy kod, złe dane 400, cudze zamówienie 404", async () => {
    for (const [code, status] of [["already_lifetime", 409], ["too_many_orders", 429], ["asset_unavailable", 400]] as const) {
      responder = (t) => { if (t.includes("prepare_order")) throw new Error(code); return []; };
      const r = await call("POST", "/billing/orders", { plan: "month", asset: "usdc-polygon" });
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
    expect((await call("POST", "/billing/orders", { plan: "month", asset: "usdc-polygon" }, env)).status).toBe(201);
    expect(watch).toHaveBeenCalledWith({ id: oid, address: SECOND.toLowerCase(), chain_id: 137, created_at: 1798192800, expires_at: 1798196400 });
    await call("GET", "/billing/orders/" + oid, undefined, env); expect(watch).toHaveBeenCalledTimes(2);
    extra = { ...times, status: "paid", paid_at: "z" }; await call("GET", "/billing/orders/" + oid, undefined, env); expect(watch).toHaveBeenCalledTimes(2);
    extra = times; watch.mockRejectedValue(new Error("x"));
    expect((await call("POST", "/billing/orders", { plan: "month", asset: "usdc-polygon" }, env)).status).toBe(201);
  });
});
