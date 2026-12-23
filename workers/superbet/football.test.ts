import { describe, expect, it, vi } from "vitest";
import { collectFootball } from "../odds-orchestrator/football";
import { validFootballRefs } from "../shared/football";
import { parseMatch, pickLeagues, readPrices } from "./football";

// Kształt odpowiedzi jak w tenisie (ten sam interfejs Superbetu).
const NOW = Date.parse("2026-12-23T10:00:00Z"); const HOUR = 3600e3;
const T = (tournamentId: number, n: string) => ({ tournamentId, localNames: { "pl-PL": n } });
const catalog = { error: false, data: [
  { categoryId: 1, localNames: { "pl-PL": "Anglia" }, competitions: [T(10, "Premier League"), T(11, "Championship"), T(12, "Premier League 2"), T(13, "Premier League Kobiet"), T(14, "Premier League - zwycięzca")] },
  { categoryId: 2, localNames: { "pl-PL": "Włochy" }, competitions: [T(20, "Serie A 26/27"), T(21, "Serie B")] },
  { categoryId: 3, localNames: { "pl-PL": "Brazylia" }, competitions: [T(30, "Serie A")] },
  { categoryId: 4, localNames: { "pl-PL": "Niemcy" }, competitions: [T(40, "Bundesliga"), T(41, "Bundesliga"), T(42, "2. Bundesliga")] },
] };
const odd = (info: string, price: number, line = "l", extra: object = {}, status = 1) => ({ uuid: `${info}-${line}-${price}`, price, status, metadata: { info, market_line_uuid: line, ...extra } });
const markets = [
  { id: 1, name: "Wynik meczu", odds: [odd("Arsenal", 1.5, "l", { code: "1" }), odd("Remis", 4.2, "l", { code: "0" }), odd("Chelsea", 6, "l", { code: "2" })] },
  { id: 2, name: "Liczba goli", odds: [odd("Powyżej 2.5", 1.8, "a"), odd("Poniżej 2.5", 2, "a"), odd("Powyżej 3.5", 3, "b"), odd("Poniżej 3.5", 1.35, "b")] },
  { id: 3, name: "Obie drużyny strzelą gola", odds: [odd("Tak", 1.7), odd("Nie", 2.1)] },
  { id: 4, name: "1. połowa - liczba goli", odds: [odd("Powyżej 2.5", 9, "z")] },
  { id: 5, name: "Arsenal - liczba goli", odds: [odd("Powyżej 2.5", 3.3, "y")] },
];
const event = (id: string, hours: number, over: object = {}) => ({ event_id: id, fixture: { sport_id: 5, category_id: 1, tournament_id: 10, utc_date: new Date(NOW + hours * HOUR).toISOString(), event_name: "Arsenal·Chelsea", ...over } });
const m = { home: "Arsenal", away: "Chelsea" };

describe("Superbet: piłka nożna", () => {
  it("bierze tylko dokładne ligi, pomija kobiety, drugie zespoły i niejednoznaczne", () => {
    const r = pickLeagues(catalog);
    expect(r.leagues.map((l) => [l.code, l.tournamentId])).toEqual([["E0", "10"], ["E1", "11"], ["I1", "20"]]);
    expect(r.ambiguous).toEqual(["D1"]);
  });
  it("odrzuca mecze rozpoczęte, spoza lig i innego sportu", () => {
    const by = new Map(pickLeagues(catalog).leagues.map((l) => [l.tournamentId, l]));
    const p = (h: number, o = {}) => parseMatch(event("5", h, o), by, NOW, 168 * HOUR);
    expect(p(5)).toMatchObject({ league: "E0", start: "2026-12-23T15:00:00.000Z", home: "Arsenal", away: "Chelsea" });
    expect([p(-1), p(200), p(5, { sport_id: 2 }), p(5, { tournament_id: 12 }), p(5, { event_name: "Premier League" })]).toEqual([null, null, null, null, null]);
  });
  it("czyta trzy rynki, bez połów, drużynowych i innych linii", () => {
    expect(Object.fromEntries(readPrices({ markets }, m).prices.map((p) => [p.pick, p.price]))).toEqual({ home: 1.5, draw: 4.2, away: 6, over25: 1.8, under25: 2, btts_yes: 1.7, btts_no: 2.1 });
  });
  it("dwa różne kursy na to samo = brak zapisu; wstrzymany kurs nie ma ceny", () => {
    const r = readPrices({ markets: [...markets, { id: 9, name: "Obie strzelą", odds: [odd("Tak", 1.6)] }] }, m);
    expect(r.ambiguous).toEqual(["btts_yes"]); expect(r.prices.some((p) => p.pick === "btts_yes")).toBe(false);
    expect(readPrices({ markets: [{ id: 3, name: "Obie strzelą", odds: [odd("Tak", 1.7, "l", {}, 0)] }] }, m).prices).toEqual([{ pick: "btts_yes", price: null }]);
  });
  it("odrzuca błędne odwołania do meczów", () => {
    const ok = { id: "1", league: "E0", tournament: "Premier League", start: "2026-12-26T15:00:00Z", home: "A", away: "B" };
    expect(validFootballRefs([ok])).toEqual([ok]);
    for (const bad of [[], [{ ...ok, league: "XX" }], [{ ...ok, start: "x" }], Array(6).fill(ok)]) expect(() => validFootballRefs(bad)).toThrow();
  });
});

describe("piłka we wspólnej partii", () => {
  const step = { do: async (_n: string, _o: unknown, f: () => Promise<unknown>) => f() } as any;
  it("dzieli mecze na paczki po 5 i liczy sumy mimo błędu jednej paczki", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const sizes: number[] = [];
    const r = await collectFootball(step, "superbet", "https://x.example", "t", {
      read: async () => ({ events: Array.from({ length: 12 }, (_, i) => ({ id: String(i) })) }),
      write: async (_u, _t, b: any) => { sizes.push(b.matches.length); if (sizes.length === 2) throw new Error("HTTP 502"); return { read: b.matches.length, prices: 7 * b.matches.length, changed: 1, errors: [] }; },
    });
    expect(sizes).toEqual([5, 5, 2]);
    expect(r).toMatchObject({ discovered: 12, read: 7, prices: 49, changed: 2 }); expect(r.errors).toHaveLength(1);
  });
  it("awaria piłki nie przerywa partii", async () => {
    const r = await collectFootball(step, "superbet", "https://x.example", "t", { read: async () => { throw new Error("HTTP 403"); }, write: async () => ({}) });
    expect(r).toMatchObject({ discovered: 0, errors: ["discovery: HTTP 403"] });
  });
});
