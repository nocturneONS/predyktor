import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextCheck, parseMatch, pickLeagues, readPrices } from "./lib";
import { run } from "./index";

// Kształt odpowiedzi jak w tenisie (ten sam interfejs Superbetu); nazwy rynków piłkarskich potwierdzi pierwszy przebieg.
const { DatabaseSync } = (process as any).getBuiltinModule("node:sqlite");
const NOW = Date.parse("2026-12-23T10:00:00Z"); const HOUR = 3600e3;
const T = (tournamentId: number, n: string) => ({ tournamentId, localNames: { "pl-PL": n } });
const catalog = { error: false, data: [
  { categoryId: 1, localNames: { "pl-PL": "Anglia" }, competitions: [T(10, "Premier League"), T(11, "Championship"), T(12, "Premier League 2"), T(13, "Premier League Kobiet"), T(14, "Premier League - zwycięzca")] },
  { categoryId: 2, localNames: { "pl-PL": "Włochy" }, competitions: [T(20, "Serie A 26/27"), T(21, "Serie B")] },
  { categoryId: 3, localNames: { "pl-PL": "Brazylia" }, competitions: [T(30, "Serie A")] },
  { categoryId: 4, localNames: { "pl-PL": "Niemcy" }, competitions: [T(40, "Bundesliga"), T(41, "Bundesliga"), T(42, "2. Bundesliga")] },
] };
const odd = (info: string, price: number, line = "l", extra: object = {}, status = 1) => ({ uuid: `${info}-${line}-${price}`, price, status, metadata: { info, market_line_uuid: line, ...extra } });
const markets = (home = 1.5) => [
  { id: 1, name: "Wynik meczu", odds: [odd("Arsenal", home, "l", { code: "1" }), odd("Remis", 4.2, "l", { code: "0" }), odd("Chelsea", 6, "l", { code: "2" })] },
  { id: 2, name: "Liczba goli", odds: [odd("Powyżej 2.5", 1.8, "a"), odd("Poniżej 2.5", 2, "a"), odd("Powyżej 3.5", 3, "b"), odd("Poniżej 3.5", 1.35, "b")] },
  { id: 3, name: "Obie drużyny strzelą gola", odds: [odd("Tak", 1.7), odd("Nie", 2.1)] },
  { id: 4, name: "1. połowa - liczba goli", odds: [odd("Powyżej 2.5", 9, "z")] },
  { id: 5, name: "Arsenal - liczba goli", odds: [odd("Powyżej 2.5", 3.3, "y")] },
];
const event = (id: string, hours: number, over: object = {}) => ({ event_id: id, fixture: { sport_id: 5, category_id: 1, tournament_id: 10, utc_date: new Date(NOW + hours * HOUR).toISOString(), event_name: "Arsenal·Chelsea", ...over } });

describe("wybór lig i meczów", () => {
  it("bierze tylko dokładne ligi, pomija kobiety, drugie zespoły i niejednoznaczne", () => {
    const r = pickLeagues(catalog);
    expect(r.leagues.map((l) => [l.code, l.tournamentId])).toEqual([["E0", "10"], ["E1", "11"], ["I1", "20"]]);
    expect(r.ambiguous).toEqual(["D1"]);
  });
  it("odrzuca mecze rozpoczęte, spoza lig i innego sportu", () => {
    const by = new Map(pickLeagues(catalog).leagues.map((l) => [l.tournamentId, l]));
    const p = (h: number, o = {}) => parseMatch(event("5", h, o), by, NOW, 168 * HOUR);
    expect(p(5)).toMatchObject({ league: "E0", home: "Arsenal", away: "Chelsea" });
    expect([p(-1), p(200), p(5, { sport_id: 2 }), p(5, { tournament_id: 12 }), p(5, { event_name: "Premier League" })]).toEqual([null, null, null, null, null]);
  });
});

describe("kursy", () => {
  const m = { home: "Arsenal", away: "Chelsea" };
  it("czyta trzy rynki, bez połów, drużynowych i innych linii", () => {
    const r = readPrices({ markets: markets() }, m);
    expect(Object.fromEntries(r.prices.map((p) => [p.pick, p.price]))).toEqual({ home: 1.5, draw: 4.2, away: 6, over25: 1.8, under25: 2, btts_yes: 1.7, btts_no: 2.1 });
  });
  it("dwa różne kursy na to samo = brak zapisu", () => {
    const r = readPrices({ markets: [...markets(), { id: 9, name: "Obie strzelą", odds: [odd("Tak", 1.6)] }] }, m);
    expect(r.ambiguous).toEqual(["btts_yes"]); expect(r.prices.some((p) => p.pick === "btts_yes")).toBe(false);
  });
  it("wstrzymany kurs nie ma ceny", () => {
    expect(readPrices({ markets: [{ id: 3, name: "Obie strzelą", odds: [odd("Tak", 1.7, "l", {}, 0)] }] }, m).prices).toEqual([{ pick: "btts_yes", price: null }]);
  });
  it("częściej bliżej meczu", () => {
    const h = [1, 10, 48, 120].map((x) => Math.round((nextCheck(NOW + x * HOUR, NOW) - NOW) / 60e3));
    expect(h).toEqual([29, 59, 179, 479]);
  });
});

/** Minimalny D1 na prawdziwym SQLite. */
function d1() {
  const db = new DatabaseSync(":memory:"); db.exec(readFileSync("workers/football/schema.sql", "utf8"));
  const prepare = (sql: string) => { let a: unknown[] = []; const s = {
    bind: (...v: unknown[]) => { a = v; return s; }, run: async () => db.prepare(sql).run(...a),
    first: async () => db.prepare(sql).get(...a) ?? null, all: async () => ({ results: db.prepare(sql).all(...a) }) }; return s; };
  return { db, DB: { prepare, batch: async (l: any[]) => { for (const s of l) await s.run(); } } as unknown as D1Database };
}

describe("przebieg", () => {
  let home = 1.5; let offer: unknown[] | null = null; let status = 200;
  beforeEach(() => {
    home = 1.5; offer = null; status = 200;
    vi.stubGlobal("setTimeout", ((f: () => void) => { queueMicrotask(f); return 0; }) as never);
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubGlobal("fetch", async (u: string) => {
      if (u.includes("/tournaments")) return Response.json(catalog);
      if (u.includes("active-prematch")) return Response.json({ events: [event("100", 30), event("101", 5)] });
      if (status !== 200) return new Response("no", { status });
      const id = /events=(\d+)/.exec(u)![1];
      return Response.json({ events: [{ ...event(id, 5), markets: offer ?? markets(home) }] });
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("zapisuje kurs otwarcia, zmianę i historię tylko przy zmianie", async () => {
    const { db, DB } = d1();
    expect(await run({ DB }, NOW)).toMatchObject({ discovered: 2, read: 2, prices: 14, errors: [] });
    expect(await run({ DB }, NOW + 15 * 60e3)).toMatchObject({ discovered: null, due: 0 });
    home = 1.4;
    expect(await run({ DB }, NOW + HOUR)).toMatchObject({ read: 1 }); // mecz za 5 h; ten za 30 h czeka
    expect(db.prepare("SELECT price, open_price, active, changed_at FROM odds WHERE match_id='101' AND pick='home'").get()).toMatchObject({ price: 1.4, open_price: 1.5, active: 1, changed_at: NOW + HOUR });
    expect(db.prepare("SELECT count(*) n FROM odds_history WHERE match_id='101'").get().n).toBe(8);
    offer = [];
    await run({ DB }, NOW + 2 * HOUR);
    expect(db.prepare("SELECT count(*) n FROM odds WHERE match_id='101' AND active=1").get().n).toBe(0);
    expect(db.prepare("SELECT price FROM odds WHERE match_id='101' AND pick='home'").get().price).toBe(1.4);
  });
  it("przy odmowie źródła przerywa i nie gubi meczów", async () => {
    const { db, DB } = d1(); status = 429;
    const r = await run({ DB }, NOW);
    expect(r.read).toBe(0); expect(r.errors).toHaveLength(1);
    expect(db.prepare("SELECT count(*) n FROM matches WHERE last_checked IS NULL").get().n).toBe(2);
  });
});
