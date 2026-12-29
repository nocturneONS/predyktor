import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { agentOf, recordSport, recordTime, recordView, reportFilters, reportRange, siteReport, sourceOf, warsawDay } from "./site-stats";

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36", IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605 Version/19 Mobile/15E148 Safari/604.1";
let db: DatabaseSync, d1: any;
const T = Date.parse("2026-12-25T12:00:00Z"), min = 60e3;
beforeEach(() => {
  db = new DatabaseSync(":memory:"); db.exec(readFileSync("workers/user-api/site-stats.sql", "utf8"));
  const st = (q: string, a: any[] = []): any => ({ bind: (...b: any[]) => st(q, b), all: async () => ({ results: db.prepare(q).all(...a) }), first: async () => db.prepare(q).get(...a) ?? null, run: async () => { db.prepare(q).run(...a); return {}; } });
  d1 = { prepare: (q: string) => st(q), batch: async (l: any[]) => { const o = []; for (const x of l) o.push(await x.all()); return o; } };
});
const req = (ip: string, ua = CHROME, cf: any = { country: "PL", city: "Kraków" }, h: Record<string, string> = {}) => Object.assign(new Request("https://api/stats/view", { method: "POST", headers: { "user-agent": ua, "cf-connecting-ip": ip, ...h } }), { cf });

describe("statystyki strony (25.12.2026)", () => {
  it("łączy wejścia w wizytę, a po 30 minutach przerwy zaczyna nową", async () => {
    const a = await recordView(d1, req("1.1.1.1"), { section: "news", path: "/", ref: "https://www.google.pl/", plan: "guest", lang: "pl" }, T);
    await recordTime(d1, { view: a, ms: 45000 }, T + min);
    const b = await recordView(d1, req("1.1.1.1"), { section: "value", path: "#value", plan: "free" }, T + 10 * min); await recordTime(d1, { view: b, ms: 99 * min }, T + 11 * min);
    await recordView(d1, req("1.1.1.1"), { section: "news", path: "/" }, T + 60 * min);
    await recordView(d1, req("2.2.2.2", IPHONE, { country: "DE" }), { section: "post", path: "/news/usa", source: "X", campaign: "start <b>" }, T + 61 * min);
    const r = await siteReport(d1, reportRange(new URLSearchParams("days=7"), T + 62 * min)!, {}, T + 62 * min);
    expect(r.totals).toEqual({ visitors: 2, visits: 3, views: 4, ms: 45000 + min, single: 2 }); expect(r.previous.visits).toBe(0); expect(r.now).toBe(2);
    expect(r.series).toHaveLength(7); expect(r.series[6]).toEqual({ day: "2026-12-25", visitors: 2, visits: 3, views: 4 });
    expect(r.sources).toEqual([{ k: "Google", n: 1 }, { k: "direct", n: 1 }, { k: "x", n: 1 }]); expect(r.campaigns).toEqual([{ k: "start b", n: 1 }]);
    expect(r.countries).toEqual([{ k: "PL", n: 2 }, { k: "DE", n: 1 }]); expect(r.devices).toEqual([{ k: "desktop", n: 2 }, { k: "phone", n: 1 }]);
    expect(r.sections[0]).toMatchObject({ k: "news", n: 2, visits: 2, avg_ms: 45000 }); expect(r.plans.find((p: any) => p.k === "free")).toEqual({ k: "free", n: 1 });
  });
  it("nie zapisuje adresu IP, a następnego dnia tej samej osoby nie da się rozpoznać", async () => {
    await recordView(d1, req("9.8.7.6"), { section: "news", path: "/" }, T); await recordView(d1, req("9.8.7.6"), { section: "news", path: "/" }, T + 24 * 60 * min);
    const v = db.prepare("SELECT * FROM visits").all() as any[]; expect(new Set(v.map((x) => x.visitor)).size).toBe(2); expect(JSON.stringify(v)).not.toContain("9.8.7.6");
    expect(db.prepare("SELECT day, salt IS NULL AS gone FROM days ORDER BY day").all().map((d: any) => d.gone)).toEqual([1, 0]);
  });
  it("pomija boty, sprzeciw przeglądarki, nieznane sekcje i zalew z jednego adresu", async () => {
    expect(await recordView(d1, req("3.3.3.3", "Googlebot/2.1"), { section: "news", path: "/" }, T)).toBeNull(); expect(await recordView(d1, req("3.3.3.3", CHROME, {}, { "sec-gpc": "1" }), { section: "news", path: "/" }, T)).toBeNull();
    expect(await recordView(d1, req("3.3.3.3"), { section: "admin", path: "#admin" }, T)).toBeNull();
    let n = 0; for (let i = 0; i < 60; i++) if (await recordView(d1, req("4.4.4.4"), { section: "news", path: "<script>" }, T)) n++; expect(n).toBe(40); expect((db.prepare("SELECT DISTINCT path FROM views").all() as any[]).map((x) => x.path)).toEqual(["/"]);
  });
  it("rozpoznaje źródła, urządzenia i dzień w Polsce", () => {
    expect(["https://t.co/x", "https://owltips.app/news/a", "", "https://l.instagram.com/", "https://forum.example.pl/w?id=1"].map((r) => sourceOf(r, null))).toEqual(["X", "direct", "direct", "Instagram", "forum.example.pl"]); expect(sourceOf("https://google.com", "newsletter")).toBe("newsletter");
    expect(agentOf(IPHONE)).toEqual({ os: "iOS", browser: "Safari", device: "phone" }); expect(warsawDay(Date.parse("2026-12-25T23:30:00Z"))).toBe("2026-12-26");
  });
  it("liczy dyscypliny i treści, porównuje okresy i zawęża raport (etap 10)", async () => {
    const q = (x: string) => reportRange(new URLSearchParams(x), T)!, id = "00000000-0000-4000-8000-0000000000aa";
    await recordView(d1, req("1.1.1.1"), { section: "news", path: "/" }, T - 7 * 24 * 60 * min);
    await recordView(d1, req("1.1.1.1"), { section: "tips", path: "/tips/nba/" + id, plan: "premium", sport: "nba" }, T);
    const v = await recordView(d1, req("2.2.2.2", IPHONE, { country: "DE" }), { section: "value", path: "#value", plan: "free", sport: "curling" }, T);
    for (const sport of ["nba", "nba", "nhl", "curling"]) await recordSport(d1, { view: v, sport }, T + min);
    await recordView(d1, req("2.2.2.2", IPHONE, { country: "DE" }), { section: "strategies", path: "/strategies/hedging", plan: "free" }, T + 2 * min);
    const all = await siteReport(d1, q("days=7"), {}, T + 3 * min);
    expect(all.sports).toEqual([{ k: "nba", n: 2 }, { k: "nhl", n: 1 }]); expect(all.sports_by_section).toContainEqual({ k: "nhl", section: "value", n: 1 });
    expect(all.content.tips).toMatchObject([{ k: "/tips/nba/" + id, n: 1 }]); expect(all.content.strategies).toMatchObject([{ k: "/strategies/hedging" }]); expect(all.previous.visits).toBe(1); expect(all.series_before[6]).toMatchObject({ day: "2026-12-18", visits: 1, views: 1 });
    expect(all.signed_in[6]).toEqual({ day: "2026-12-25", free: 1, premium: 1 });
    const de = await siteReport(d1, q("from=2026-12-25&to=2026-12-25"), reportFilters(new URLSearchParams("country=DE&device=phone&evil=1")), T + 3 * min);
    expect(de.filters).toEqual({ country: "DE", device: "phone" }); expect(de.totals).toMatchObject({ visits: 1, views: 2 }); expect(de.sports).toEqual([{ k: "nba", n: 1 }, { k: "nhl", n: 1 }]); expect(de.content.tips).toEqual([]);
    expect((await siteReport(d1, q("days=1"), { path: "/strategies/hedging" }, T)).sections.map((x: any) => x.k)).toEqual(["strategies", "value"]);
    expect((await siteReport(d1, q("days=1"), { country: "x' OR 1=1 --" }, T)).totals.visits).toBe(0);
  });
  it("odrzuca zły zakres dat", () => {
    const q = (x: string) => reportRange(new URLSearchParams(x), T);
    for (const bad of ["days=5", "from=2026-12-20", "from=2026-12-26&to=2026-12-20", "from=2026-12-20&to=2026-12-26", "from=2026-02-30&to=2026-03-02", "from=2025-01-01&to=2026-12-01"]) expect(q(bad), bad).toBeNull();
    expect(q("from=2026-12-01&to=2026-12-10")).toEqual({ from: "2026-12-01", to: "2026-12-10", days: 10, before: "2026-11-21" });
  });
});
