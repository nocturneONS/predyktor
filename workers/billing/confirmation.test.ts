import { beforeEach, describe, expect, it, vi } from "vitest";
import { BillingSettleRpc } from "./settler";
import { confirmationEmail, EMAIL_LANGS, type Confirmation } from "./confirmation-email";

const id = "00000000-0000-4000-8000-0000000000aa";
const base: Confirmation = { email: "klient@example.com", lang: "pl", plan_code: "month", period_days: 30, amount_units: "19990000", decimals: 6, symbol: "USDC", network: "polygon", created_at: "2026-12-25T12:18:12Z",
  consent_at: "2026-12-25T12:18:12Z", consent_text: "Zgadzam się <b>& już</b>", terms_version: "2026-12-25", terms_text: "REGULAMIN\n§1. Żółć", transactions: ["0xabc"] };
const db = vi.hoisted(() => ({ log: [] as string[], values: [] as any[][], claim: null as any, due: [] as any[], fail: "" }));
vi.mock("@neondatabase/serverless", () => ({ neon: () => async (s: TemplateStringsArray, ...values: any[]) => {
  const name = /billing\.(\w+)/.exec(s.join("?"))![1]; db.log.push(name); db.values.push(values);
  if (db.fail === name) throw new Error("db_down");
  return name === "claim_confirmation" ? (db.claim ? [db.claim] : []) : name === "confirmations_due" ? db.due : name === "settle_due" ? [{ count: 1 }] : [{ status: "paid" }];
} }));
const settler = (send?: any, env = "production") => new BillingSettleRpc({} as any, { BILLING_SETTLER_DATABASE_URL: "postgres://a:b@ep-x.y/z", STAGING_NEON_EXPECTED_ENDPOINT_ID: "ep-x", DEPLOYMENT_ENV: env, EMAIL: send && { send } } as any);
beforeEach(() => { db.log = []; db.values = []; db.claim = base; db.due = []; db.fail = ""; vi.spyOn(console, "error").mockImplementation(() => {}); });

describe("treść potwierdzenia", () => {
  it("ma wszystko, co potwierdza umowę, a dane nie stają się kodem HTML", () => {
    const m = confirmationEmail(id, base, false);
    expect(m).toMatchObject({ to: "klient@example.com", from: { email: "no-reply@owltips.app" }, replyTo: "support@owltips.app", subject: "Potwierdzenie zakupu Premium" });
    for (const part of [id, "30 dni", "19.99 USDC (Polygon)", "2026-12-25 12:18 UTC", "0xabc", "Zgadzam się <b>& już</b>", "2026-12-25 jest w załączniku", "support@owltips.app"]) expect(m.text).toContain(part);
    expect(m.html).toContain("Zgadzam się &lt;b&gt;&amp; już&lt;/b&gt;"); expect(m.html).not.toContain("<b>& już");
    expect(new TextDecoder("utf-8", { ignoreBOM: true }).decode(m.attachments[0].content)).toBe("\ufeffREGULAMIN\n§1. Żółć\n"); expect(m.attachments[0].filename).toBe("owltips-regulamin-2026-12-25.txt");
    expect(confirmationEmail(id, base, true).subject).toMatch(/^\[TEST\] /);
  });
  it("w 7 językach, bez pustych pól; nieznany język po angielsku; dożywotni bez liczby dni", () => {
    expect(EMAIL_LANGS.sort()).toEqual(["de", "en", "es", "it", "pl", "pt", "uk"]);
    const subjects = EMAIL_LANGS.map((lang) => { const m = confirmationEmail(id, { ...base, lang }, false); expect(m.text + m.html).not.toMatch(/undefined|null|\{v\}/); return m.subject; });
    expect(new Set(subjects).size).toBe(7);
    for (const lang of ["fr", null, "constructor"]) expect(confirmationEmail(id, { ...base, lang }, false).subject).toBe("Premium purchase confirmation");
    const life = confirmationEmail(id, { ...base, period_days: null }, false); expect(life.text).toContain("bez daty końca"); expect(life.text).not.toContain("doliczymy");
  });
  it("nie wysyła niepełnego dokumentu", () => { for (const k of ["consent_text", "consent_at", "terms_text", "terms_version"] as const) expect(() => confirmationEmail(id, { ...base, [k]: null }, false)).toThrow("confirmation_incomplete"); });
});

describe("kolejność", () => {
  it("najpierw e-mail, potem Premium", async () => {
    const send = vi.fn(async (_m: any) => { db.log.push("EMAIL"); return { messageId: "m1" }; });
    expect(await settler(send).settle(id)).toEqual({ ok: true, status: "paid" });
    expect(db.log).toEqual(["claim_confirmation", "EMAIL", "record_confirmation", "settle_order"]); expect(db.values[1]).toEqual([id, "m1", null]);
  });
  it("nic do wysłania: samo rozliczenie", async () => { db.claim = null; const send = vi.fn(); await settler(send).settle(id); expect(send).not.toHaveBeenCalled(); expect(db.log).toEqual(["claim_confirmation", "settle_order"]); });
  it("awaria poczty, brak podłączenia i błąd bazy nie zatrzymują Premium", async () => {
    const down = async () => { throw Object.assign(new Error("x klient@example.com"), { code: "E_DELIVERY_FAILED" }); };
    expect((await settler(down).settle(id)).status).toBe("paid"); expect(db.values[1]).toEqual([id, null, "E_DELIVERY_FAILED"]);
    db.log = []; db.values = []; expect((await settler().settle(id)).status).toBe("paid"); expect(db.values[1][2]).toBe("email_binding_missing");
    db.fail = "claim_confirmation"; expect((await settler(down).settle(id)).status).toBe("paid");
    db.fail = "confirmations_due"; expect((await settler(down).settleDue()).count).toBe(1);
  });
  it("uzgodnienie dosyła zaległe przed rozliczeniem", async () => { db.due = [{ id }]; await settler(async () => ({ messageId: "m" })).settleDue(); expect(db.log).toEqual(["confirmations_due", "claim_confirmation", "record_confirmation", "settle_due"]); });
});
