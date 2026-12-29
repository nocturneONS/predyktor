import { describe, expect, it, vi } from "vitest";
import { PER_IP, contact as real } from "./contact";
const verify = vi.fn(async (_u: any, o: any) => Response.json(JSON.parse(o.body).response === "dobry" ? { success: true, hostname: "owltips.app" } : JSON.parse(o.body).response === "obcy" ? { success: true, hostname: "inna.pl" } : { success: false, "error-codes": ["invalid-input-response"] }));
const contact = (env: any, ip: string, x: any) => real(env, ip, x, Date.now(), verify as any);
const setup = (fail = false) => { const n = new Map<string, number>(), send = vi.fn(async (_m: any) => { if (fail) throw Object.assign(Error("x"), { code: "E_LIMIT" }); });
  const db = { prepare: (q: string) => ({ bind: (...a: any[]) => ({ run: async () => ({}), first: async () => { if (!q.startsWith("INSERT")) return null; const k = a[1]; n.set(k, (n.get(k) ?? 0) + 1); return { n: n.get(k) }; } }) }) };
  return { env: { WAITLIST: db, GATE_SECRET: "s", TURNSTILE_SECRET: "t", EMAIL: { send } } as any, send, n }; };
const ok = { email: "Jan@Example.com", message: "Dzień dobry,\r\nmam pytanie.", lang: "pl", captcha: "dobry" };
describe("formularz kontaktowy", () => {
  it("wysyła na support@ z odpowiedzią do piszącego, bez adresu IP w liczniku", async () => {
    const { env, send, n } = setup(); expect(await contact(env, "1.2.3.4", ok)).toEqual({ status: 200, body: { ok: true } });
    expect(send.mock.calls[0]![0]).toMatchObject({ to: "support@owltips.app", replyTo: "Jan@Example.com", from: { email: "no-reply@owltips.app" } }); expect(send.mock.calls[0]![0].text).toContain("Dzień dobry,\nmam pytanie."); expect([...n.keys()].join()).not.toContain("1.2.3.4");
  });
  it("odrzuca zły adres, próbę dopisania nagłówka, za krótką i za długą treść; bota zbywa bez wysyłki", async () => {
    const { env, send } = setup();
    for (const x of [{ ...ok, email: "a@b" }, { ...ok, email: "a@b.pl\nBcc: c@d.pl" }]) expect((await contact(env, "1", x)).body.error).toBe("invalid_email");
    for (const message of ["krótko", "x".repeat(3001)]) expect((await contact(env, "1", { ...ok, message })).body.error).toBe("invalid_message");
    expect((await contact(env, "1", { ...ok, website: "x" })).status).toBe(200); expect(send).not.toHaveBeenCalled();
  });
  it("bez ważnego potwierdzenia nic nie wysyła i nie rusza liczników", async () => {
    const { env, send, n } = setup(); for (const captcha of [undefined, "", "zły", "obcy", "x".repeat(3000)]) expect(await contact(env, "1", { ...ok, captcha })).toEqual({ status: 403, body: { error: "captcha" } });
    expect(send).not.toHaveBeenCalled(); expect(n.size).toBe(0); expect((await contact({ ...env, TURNSTILE_SECRET: undefined }, "1", ok)).status).toBe(503);
  });
  it("limit na adres i błąd poczty", async () => {
    const a = setup(); for (let i = 0; i < PER_IP; i++) expect((await contact(a.env, "1", ok)).status).toBe(200); expect((await contact(a.env, "1", ok)).status).toBe(429); expect((await contact(a.env, "2", ok)).status).toBe(200);
    expect((await contact(setup(true).env, "1", ok)).body.error).toBe("not_sent");
  });
});
