import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import userApi from "./index";
import { confirm, flush, join, leave, MAIL_CAP, message, report, TEXT, TRIES_CAP } from "./waitlist";
let db: DatabaseSync, sent: any[], env: any; const T = Date.parse("2026-12-26T10:00:00Z"), min = 60e3, day = 86400e3;
beforeEach(() => {
  db = new DatabaseSync(":memory:"); db.exec(readFileSync("workers/user-api/waitlist.sql", "utf8")); sent = [];
  const st = (q: string, a: any[] = []): any => ({ bind: (...b: any[]) => st(q, b), all: async () => ({ results: db.prepare(q).all(...a) }), first: async () => db.prepare(q).get(...a) ?? null, run: async () => { db.prepare(q).run(...a); return {}; } });
  env = { WAITLIST: { prepare: (q: string) => st(q), batch: async (l: any[]) => { const o = []; for (const x of l) o.push(await x.all()); return o; } }, EMAIL: { send: vi.fn(async (m: any) => { sent.push(m); return {}; }) }, GATE_SECRET: "s", DEPLOYMENT_ENV: "production", SUPABASE_URL: "https://auth.example.invalid", SUPABASE_PUBLISHABLE_KEY: "k", SITE_OPEN_AT: "2027-01-13T23:00:01Z", ALLOWED_ORIGINS: "https://owltips.app" };
});
afterEach(() => vi.useRealTimers());
const ok = (email: string, lang = "pl") => ({ email, lang }), link = (m: any, k = "confirm") => new RegExp("#" + k + "=(\\S+)").exec(m.text)![1];
describe("lista oczekujących", () => {
  it("zapis, potwierdzenie linkiem i wypisanie", async () => {
    expect(await join(env, "1.1.1.1", ok(" Ala@Example.com "), T)).toEqual({ status: 200, body: { ok: true } });
    expect(sent[0]).toMatchObject({ to: "ala@example.com", from: { email: "no-reply@owltips.app" }, subject: TEXT.pl!.subject }); expect((await report(env, true, T)).confirmed).toBe(0);
    expect((await confirm(env, link(sent[0]).replace(/.$/, (c) => c === "0" ? "1" : "0"), T)).status).toBe(404); expect((await confirm(env, link(sent[0]), T + min)).status).toBe(200); expect((await confirm(env, link(sent[0]), T + day)).status).toBe(200);
    expect(await report(env, true, T)).toEqual({ confirmed: 1, pending: 0, queued: 0, langs: [{ k: "pl", n: 1 }], mail_today: 1, mail_cap: MAIL_CAP, people: [{ email: "ala@example.com", lang: "pl", confirmed: T + min }] });
    expect(JSON.stringify(await report(env, false, T))).not.toContain("example.com");
    expect((await leave(env, link(sent[0], "leave"))).status).toBe(200); expect((await report(env, false, T)).confirmed).toBe(0); expect((await confirm(env, link(sent[0]), T)).status).toBe(404);
  });
  it("odrzuca zły adres i brak zgody; ta sama odpowiedź dla adresu z listy i dla bota", async () => {
    for (const e of ["", "a@b", "a b@c.pl", "=cmd@x.pl", "a..b@c.pl", "a@c.pl\nBcc: x@y.pl", "x@y.pl,z@y.pl"]) expect((await join(env, "1", ok(e), T)).status).toBe(400);
    const same = { status: 200, body: { ok: true } };
    expect(await join(env, "1", { ...ok("bot@b.pl"), website: "x" }, T)).toEqual(same); expect(sent).toHaveLength(0);
    await join(env, "1", ok("a@b.pl"), T); await confirm(env, link(sent[0]), T); expect(await join(env, "1", ok("a@b.pl"), T + day)).toEqual(same); expect(sent).toHaveLength(1);
  });
  it("nie zalewa cudzej skrzynki: przerwa 10 minut i najwyżej 3 wiadomości", async () => {
    for (let i = 0; i < 9; i++) await join(env, "ip" + i, ok("a@b.pl"), T + i * 6 * min); expect(sent).toHaveLength(3);
    for (let i = 0; i < TRIES_CAP; i++) expect((await join(env, "9.9.9.9", ok("u" + i + "@b.pl"), T)).status).toBe(200); expect((await join(env, "9.9.9.9", ok("z@b.pl"), T)).status).toBe(429);
    expect(JSON.stringify(db.prepare("SELECT * FROM tries").all())).not.toContain("9.9.9.9");
  });
  it("po wyczerpaniu dziennej puli i po chwilowym błędzie zapis czeka w kolejce", async () => {
    db.prepare("INSERT INTO tries VALUES ('2026-12-26', 'mail', ?)").run(MAIL_CAP); expect((await join(env, "1", ok("a@b.pl"), T)).body.ok).toBe(true); expect(sent).toHaveLength(0); expect((await report(env, false, T)).queued).toBe(1); expect(await flush(env, T + 5 * min)).toBe(0);
    env.EMAIL.send.mockRejectedValueOnce(Object.assign(Error("x"), { code: "E_DAILY_LIMIT_EXCEEDED" })); expect(await flush(env, T + day)).toBe(0); expect((await report(env, false, T)).queued).toBe(1);
    expect(await flush(env, T + day + min)).toBe(1); expect(sent[0].to).toBe("a@b.pl"); expect(await flush(env, T + day + 2 * min)).toBe(0);
  });
  it("niepotwierdzone znikają po 14 dniach, potwierdzone zostają", async () => {
    await join(env, "1", ok("a@b.pl"), T); await join(env, "1", ok("c@b.pl"), T); await confirm(env, link(sent[1]), T); await join(env, "1", ok("d@b.pl"), T + 14 * day + 1);
    expect(db.prepare("SELECT email FROM people ORDER BY email").all().map((r: any) => r.email)).toEqual(["c@b.pl", "d@b.pl"]);
  });
  it("wiadomość w 7 językach: te same daty, oba linki", async () => {
    expect(Object.keys(TEXT).sort()).toEqual(["de", "en", "es", "it", "pl", "pt", "us"]);
    for (const l of Object.keys(TEXT)) { const m = await message("s", { id: "0".repeat(24), email: "a@b.pl", lang: l }); expect(m.text + m.html).not.toMatch(/undefined/); expect(m.text).toContain("/privacy/"); expect(m.html).toContain("/privacy/"); expect(m.html).toContain('alt="Owltips"'); expect(m.html.length).toBeLessThan(12000); expect(m.html).toContain("18"); expect(m.html.match(/<table/g)!.length).toBe(m.html.match(/<\/table>/g)!.length); expect((m.text.match(/#(confirm|leave)=/g) || []).length).toBe(2); expect(TEXT[l]!.gift.match(/\d+/g)).toEqual(["14", "2027", "14", "20"]); }
  });
  it("trasy: tylko z naszej strony, działa przed otwarciem, po otwarciu zostaje wypisanie, lista tylko dla admina", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: T });
    const post = (p: string, b: any, h: any = { origin: "https://owltips.app" }) => userApi.fetch(new Request("https://api.example" + p, { method: "POST", headers: h, body: JSON.stringify(b) }), env);
    const r = await post("/waitlist", ok("a@b.pl")); expect(r.status).toBe(200); expect(r.headers.get("access-control-allow-origin")).toBe("https://owltips.app");
    expect((await post("/waitlist", ok("b@b.pl"), {})).status).toBe(403); expect((await post("/waitlist", ok("b@b.pl"), { origin: "https://zly.example" })).status).toBe(403); expect((await post("/waitlist/confirm", { token: link(sent[0]) })).status).toBe(200);
    expect((await userApi.fetch(new Request("https://api.example/admin/waitlist?people=1"), { ...env, NEON_DATABASE_URL: "postgres://u:p@h/d" })).status).toBe(403);
    vi.setSystemTime(Date.parse(env.SITE_OPEN_AT)); expect((await post("/waitlist", ok("c@b.pl"))).status).toBe(410); expect((await post("/waitlist/leave", { token: link(sent[0], "leave") })).status).toBe(200);
  });
});
