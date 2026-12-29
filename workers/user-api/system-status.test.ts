import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appendJournal, JOURNAL_KEY, newsPart, picksPart, providerPart, readJournal, telegramPart, type BatchEntry } from "../shared/batch-journal";
import { clearGrafanaCache, readGrafana, type GrafanaData } from "./grafana";
import { batchSlots, buildStatus, plainError, type Local } from "./system-status";

const T = (s: string) => Date.parse(s), NOW = T("2026-12-23T12:40:00Z"); // 13:40 w Warszawie, partia 13:23
const P = ["sts", "efortuna", "lvbet", "superbet", "betfan", "betclic"], FB = ["sts", "efortuna", "lvbet", "superbet", "betclic"];
const entry = (over: Partial<BatchEntry> = {}): BatchEntry => ({ run_key: "k", source: "cron", started_at: "2026-12-23T12:23:00Z", finished_at: "2026-12-23T12:30:00Z", ok: true, error: null,
  providers: Object.fromEntries(P.map((p) => [p, { ok: true, seconds: 30, matches: 0, error: null, football: FB.includes(p) ? { discovered: 59, prices: 400, errors: 0, error: null } : null }])), catalogue_events: 0,
  database: { ok: true, ms: 300 }, pipeline_at: "2026-12-23T12:05:00Z", archive_ok: true, retention_ok: null, telegram: { ok: true, subscribers: 1, sent: 0, errors: 0, error: null }, news: { ok: true, feeds: 4, added: 2, errors: [] },
  picks: { ok: true, evaluated: 0, proposals: 0, error: null }, value: { ok: true, count: 40, error: null }, models: { football_at: "2026-12-23T11:28:00Z", tennis_at: null }, ...over });
const local = (over: Partial<Local> = {}): Local => ({ database: { ok: true, ms: 200, size_bytes: 111e6, error: null }, football: { predicted_at: "2026-12-23T12:03:00Z", upcoming: 59, without_prediction: 0, waiting: 0, results_at: "2026-12-23T12:01:00Z" },
  tennis: { predicted_at: "2026-12-20T12:01:00Z", upcoming: 0, waiting: 0 }, picks: { finished_at: "2026-12-23T12:30:00Z", error: null }, pipeline_at: "2026-12-23T12:05:00Z", differences: { generated_at: "2026-12-23T12:30:00Z", count: 40 }, news_pending: 3, ai: { today: 100, cap: 9000 }, ...over });
const g: GrafanaData = { state: "ok", alerts: [], alert_rules: 6, providers: {}, sites: Object.fromEntries(["owltips-strona", "user-api", "supabase-auth"].map((j) => [j, { now: 1, days: [1, 1, 1, 0.77, 1, 1, 1] }])) };
const run = (j: BatchEntry[], l = local(), gr = g, now = NOW) => { const s = buildStatus(j, l, gr, now, FB, "https://g.example"); return { ...s, by: Object.fromEntries(s.nodes.map((n) => [n.id, n])) }; };

describe("Stan systemu", () => {
  it("terminy partii: nieparzyste godziny, minuta 23, czas warszawski", () => {
    expect(batchSlots(NOW)).toEqual({ last: T("2026-12-23T12:23:00Z"), next: T("2026-12-23T14:23:00Z") });
    expect(batchSlots(T("2026-12-23T12:22:59Z")).last).toBe(T("2026-12-23T10:23:00Z"));
    expect(batchSlots(T("2026-07-01T10:00:00Z")).last).toBe(T("2026-07-01T09:23:00Z"));
  });
  it("wszystko działa = wszystko zielone", () => { const s = run([entry()]); expect(s.nodes.filter((n) => n.state !== "ok").map((n) => [n.id, n.headline])).toEqual([]); expect(s.summary).toEqual({ ok: 19, warn: 0, error: 0, unknown: 0 }); expect(s.by.api.history[3]).toBe("warn"); });
  it("bez dziennika i klucza nic z tych źródeł nie jest zielone", () => {
    const s = run([], local(), { ...g, state: "missing_key", sites: {} });
    for (const id of [...P, "news", "archive", "value", "telegram", "site", "api", "login"]) expect([id, s.by[id].state]).toEqual([id, "unknown"]);
    expect(s.by.site.headline).toBe("Brak klucza Grafany"); expect(s.by.database.state).toBe("ok");
  });
  it("błąd bukmachera: prosty opis, skutek i ślad w elementach zależnych", () => {
    const e = entry({ ok: false }); e.providers.betfan = providerPart({ status: "errored", error: { message: "BETFAN HTTP 429 error-1015" } }, false, 5);
    const s = run([e]); expect(s.by.betfan).toMatchObject({ state: "error", error: "Serwis ogranicza liczbę zapytań. Zwykle mija samo.", technical: "BETFAN HTTP 429 error-1015" }); expect(s.by.betfan.effect).toBeTruthy();
    expect(s.by.value).toMatchObject({ state: "warn", affected_by: ["BETFAN"] }); expect(s.by.site.affected_by).toEqual([]);
  });
  it("błąd samej piłki to ostrzeżenie", () => { const e = entry(); e.providers.sts.football = { discovered: 59, prices: 0, errors: 3, error: "timeout" }; const n = run([e]).by.sts; expect(n).toMatchObject({ state: "warn", error: "Brak odpowiedzi na czas." }); expect(n.history[6]).toBe("warn"); });
  it("spóźniona partia: czerwony po 40 minutach, wcześniej „w trakcie”", () => {
    const old = entry({ finished_at: "2026-12-23T10:30:00Z" }); expect(run([old]).batch).toMatchObject({ running: true, late: false }); expect(run([old]).by.sts.state).toBe("ok");
    const late = run([old], local(), g, T("2026-12-23T13:10:00Z")); expect(late.batch.late).toBe(true); expect(late.by.sts).toMatchObject({ state: "error", headline: "Partia z 13:23 nie zakończyła się na czas" });
  });
  it("przebieg dzienny, który nie ruszył, i zaległe wyniki", () => {
    const at = T("2026-12-23T14:30:00Z"), l = local({ pipeline_at: "2026-12-23T00:05:00Z", tennis: { predicted_at: null, upcoming: 0, waiting: 2 }, football: { predicted_at: "2026-12-23T00:03:00Z", upcoming: 59, without_prediction: 0, waiting: 0, results_at: null } });
    const s = run([entry({ finished_at: "2026-12-23T14:29:00Z" })], l, g, at); expect(s.by.pipeline).toMatchObject({ state: "warn", headline: "Nie ruszył o 13:00" }); expect(s.by.football_model.headline).toBe("Prognozy są stare"); expect(s.by.results.headline).toBe("Czeka na wynik: 2");
  });
  it("awaria bazy przechodzi na elementy zależne; limity ostrzegają od 80%", () => {
    const s = run([entry()], local({ database: { ok: false, ms: 9, size_bytes: 900 * 1048576, error: "fetch failed" }, football: null, tennis: null, picks: null }));
    expect(s.by.database.state).toBe("error"); expect(s.by.api.affected_by).toEqual(["Baza danych"]); expect(s.by.football_model.state).toBe("unknown"); expect(s.limits[0]).toMatchObject({ pct: 88, state: "warn" });
  });
  it("tłumaczy błędy", () => { expect(plainError("HTTP 503")).toContain("Awaria"); expect(plainError("403 forbidden")).toContain("Odmowa"); expect(plainError(null)).toBeNull(); });
  it("lista bukmacherów piłkarskich jest taka sama w obu usługach", () => { const f = (p: string) => /FOOTBALL_PROVIDERS = "(.*)"/.exec(readFileSync(p, "utf8"))![1]; expect(f("wrangler.user-api.toml")).toBe(f("wrangler.odds-orchestrator.toml")); });
});

describe("dziennik partii", () => {
  it("dopisuje, nie dubluje i trzyma 100 wpisów; błąd zapisu nie rzuca wyjątku", async () => {
    const m = new Map<string, string>(), b = { get: async (k: string) => (m.has(k) ? { text: async () => m.get(k)! } : null), put: async (k: string, v: string) => { m.set(k, v); } };
    for (let i = 0; i < 103; i++) await appendJournal(b, entry({ run_key: "r" + i })); await appendJournal(b, entry({ run_key: "r102" }));
    const j = await readJournal(b); expect([j.length, j[99].run_key]).toEqual([100, "r102"]); expect(m.get(JOURNAL_KEY)!.length).toBeLessThan(300_000);
    expect(await appendJournal({ get: async () => null, put: async () => { throw new Error("x"); } }, entry())).toEqual({ ok: false });
  });
  it("wyciąga liczby z wyników kroków", () => {
    expect(providerPart({ status: "complete", output: { providers: [{ discovered: 7 }], football: { discovered: 59, prices: 413, errors: ["a: b"] }, cs2: { discovered: 8, prices: 34, errors: [] } } }, true, 12)).toEqual({ ok: true, seconds: 12, matches: 7, error: null, football: { discovered: 59, prices: 413, errors: 1, error: "a: b" }, nba: null, nhl: null, cs2: { discovered: 8, prices: 34, errors: 0, error: null }, nfl: null, euroleague: null, f1: null });
    expect(telegramPart({ ok: true, subscribers: 2, value_sent: 1, move_sent: 2, errors: 0 })).toMatchObject({ ok: true, sent: 3 }); expect(newsPart({ feeds: 3, new: 1, errors: ["x:500"] })).toMatchObject({ ok: false, added: 1 }); expect(newsPart(null)).toBeNull();
    expect(picksPart({ ok: true, evaluated: 1, proposals_new: 0, differences: { football: 5, tennis: 1, football_model_at: "x", tennis_model_at: null } })).toMatchObject({ value: { ok: true, count: 6 }, models: { football_at: "x" } });
  });
});

describe("Grafana", () => {
  beforeEach(clearGrafanaCache);
  const env = { GRAFANA_URL: "https://g.example/", GRAFANA_READ_TOKEN: "t" };
  it("czyta alerty i dostępność, klucz tylko w nagłówku", async () => {
    const urls: string[] = []; const end = Math.floor(NOW / 1000);
    const f = vi.fn(async (u: string, i: any) => { urls.push(u); expect(i.headers.authorization).toBe("Bearer t");
      return Response.json(u.includes("/rules") ? { data: { groups: [{ rules: [{ name: "Kursy", state: "firing", labels: { project: "predyktor", severity: "critical" }, alerts: [{ activeAt: "2026-12-23T10:00:00Z", annotations: { summary: "s" } }] }, { name: "Inny", state: "firing", labels: {} }] }] } }
        : u.includes("query_range") ? { data: { result: [{ metric: { job: "user-api", provider: "sts" }, values: [[end - 86400, "0.5"], [end, "1.0000001"]] }] } } : { data: { result: [{ metric: { job: "user-api" }, value: [end, "1"] }] } }); });
    const d = await readGrafana(env, NOW, f as any); expect(d.alerts).toEqual([{ name: "Kursy", severity: "critical", since: "2026-12-23T10:00:00Z", summary: "s" }]); expect(d.sites["user-api"]).toEqual({ now: 1, days: [null, null, null, null, null, 0.5, 1] });
    await readGrafana(env, NOW + 1000, f as any); expect(f).toHaveBeenCalledTimes(4); expect(urls.join()).not.toContain("Bearer");
  });
  it("brak klucza, odrzucony klucz, brak odpowiedzi", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await readGrafana({}, NOW)).state).toBe("missing_key"); expect((await readGrafana(env, NOW, (async () => new Response("", { status: 401 })) as any)).state).toBe("unauthorized"); expect((await readGrafana(env, NOW, (async () => { throw new Error("down"); }) as any)).state).toBe("unreachable");
  });
});
