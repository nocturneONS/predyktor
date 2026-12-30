import { describe, expect, it, vi } from "vitest";
import { collectFootball } from "../odds-orchestrator/football";
import { competition } from "../betclic/football";
import { country, rawMarkets as efortunaMarkets, sides } from "../efortuna/football";
import { detailMarkets } from "../sts/football";
import { catalogue, eventToMatch, rawMarkets as superbetMarkets } from "../superbet/football";
import { groupIndex, toRaw } from "../lvbet/football";
import { leagueCode, readPrices, toMatch, validFootballRefs, type RawMarket } from "./football";
import { oneByOne } from "./football-routes";

const NOW = Date.parse("2026-12-23T10:00:00Z"); const m = { home: "Arsenal", away: "Chelsea" };
const o = (label: string, odds: number | null, line?: unknown) => ({ labels: [label], odds, line });
const values = (markets: RawMarket[]) => Object.fromEntries(readPrices(markets, m).prices.map((p) => [p.pick, p.price]));

describe("ligi: prawdziwe zapisy z oferty sześciu bukmacherów (23.12.2026)", () => {
  it.each([
    ["Anglia", "Premier League", "E0"], ["Anglia", "Championship", "E1"], ["Szkocja", "Szkocka Premiership", "SC0"], ["Belgia", "Jupiler League", "B1"], ["Belgia", "Pro League", "B1"],
    ["Portugalia", "Primeira Liga ", "P1"], ["Portugalia", "Liga Portugal", "P1"], ["Turcja", "Super Lig", "T1"], ["Włochy", "Serie A", "I1"], ["Hiszpania", "LaLiga", "SP1"], ["Hiszpania", "La Liga", "SP1"],
    ["Anglia", "1.Anglia", "E0"], ["Anglia", "2.Anglia", "E1"], ["Włochy", "1.Włochy", "I1"], ["Grecja", "1.Grecja", "G1"],
    ["", "Belgia 1. liga", "B1"], ["USA", "MLS", "MLS"], ["Stany Zjednoczone", "Major League Soccer", "MLS"], ["USA", "1.USA", "MLS"], ["", "MLS", "MLS"], ["", "USA MLS", "MLS"], ["USA", "MLS 2027", "MLS"], ["", "Anglia Championship", "E1"], ["", "Anglia Premier League", "E0"],
  ])("%s / %s", (c, n, code) => expect(leagueCode(c, n)).toBe(code));
  it.each([
    ["Anglia", "Premier League - Kobiety"], ["USA", "MLS Next Pro"], ["USA", "USL Championship"], ["USA", "MLS. Zwycięzca"], ["Brazylia", "MLS"], ["Anglia", "Premier League. Zwycięzca"], ["Anglia", "Premier League (bez marży!)"], ["Anglia", "League One"], ["Szkocja", "Championship"], ["Niemcy", "2. Bundesliga"], ["Brazylia", "Serie A"],
    ["Turcja", "Super Lig - kobiety"], ["Turcja", "1.Turcja - K."], ["Szkocja", "2.Szkocja"], ["Anglia", "3.Anglia"], ["Grecja", "Super League 2"], ["", "Premier League"], ["", "Szkocja Championship"], ["", "Tunezja 1. liga"], ["", "Uganda Premier League"], ["Anglia Amatorzy", "National League"],
  ])("odrzuca %s / %s", (c, n) => expect(leagueCode(c, n)).toBeNull());
});

describe("mecze i rynki", () => {
  it("odrzuca mecze rozpoczęte, zbyt odległe i bez drużyn", () => {
    const raw = { id: "1", country: "Anglia", tournament: "Premier League", home: "A", away: "B" };
    expect(toMatch({ ...raw, start: "2026-12-26 15:00:00" }, NOW)).toMatchObject({ league: "E0", start: "2026-12-26T15:00:00.000Z" });
    expect(toMatch({ ...raw, start: 1798297200 }, NOW)?.start).toBe("2026-12-26T15:00:00.000Z");
    for (const x of [{ start: "2026-12-23T09:00:00Z" }, { start: "2027-01-03T09:00:00Z" }, { start: "" }, { start: "2026-12-26T15:00:00Z", away: "" }]) expect(toMatch({ ...raw, ...x }, NOW)).toBeNull();
  });
  it("czyta trzy rynki w różnych zapisach", () => {
    expect(values([
      { name: "Wynik meczu (z wyłączeniem dogrywki)", outcomes: [o("Arsenal", 1.5), o("Remis", 4.2), o("Chelsea", 6)] },
      { name: "Gole Powyżej/Poniżej", outcomes: [o("Powyżej 1,5", 1.2), o("Powyżej 2,5", 1.8), o("Poniżej 2,5", 2)] },
      { name: "Oba zespoły strzelą gola", outcomes: [o("Tak", 1.7), o("Nie", 2.1)] },
    ])).toEqual({ home: 1.5, draw: 4.2, away: 6, over25: 1.8, under25: 2, btts_yes: 1.7, btts_no: 2.1 });
    expect(values([{ name: "Liczba goli", line: 2.5, outcomes: [o("Powyżej", 1.8), o("Poniżej", 2)] }, { name: "Liczba goli", line: 3.5, outcomes: [o("Powyżej", 3)] }])).toEqual({ over25: 1.8, under25: 2 });
  });
  it("pomija połowy, gole drużyny, zakład bez remisu i inne linie", () => {
    expect(values([
      { name: "1. połowa - liczba goli", outcomes: [o("Powyżej 2.5", 9)] }, { name: "Liczba goli - Arsenal", outcomes: [o("Powyżej 2,5", 3)] }, { name: "Zwycięzca meczu", outcomes: [o("Arsenal", 1.2), o("Chelsea", 4)] },
      { name: "Wynik meczu & oba zespoły strzelą", outcomes: [o("Arsenal / Tak", 3)] }, { name: "Liczba goli", outcomes: [o("Powyżej 2.5", 1.8, 3.5)] },
    ])).toEqual({});
  });
  it("sprzeczne kursy = brak zapisu, a wstrzymana kopia rynku nie przeszkadza", () => {
    const yes = (odds: number | null) => ({ name: "Obie strzelą", outcomes: [o("Tak", odds)] });
    expect(readPrices([yes(1.7), yes(1.6)], m)).toMatchObject({ prices: [], ambiguous: ["btts_yes"] });
    expect(values([yes(null), yes(1.7)])).toEqual({ btts_yes: 1.7 }); expect(values([yes(null)])).toEqual({ btts_yes: null });
  });
  it("kursy niepodobne do zakładu z marżą są odrzucane", () => {
    const r = readPrices([{ name: "Mecz", outcomes: [o("1", 4), o("X", 5), o("2", 6)] }, { name: "Obie strzelą", outcomes: [o("Tak", 1.7), o("Nie", 2.1)] }], m);
    expect(r.prices.map((p) => p.pick)).toEqual(["btts_yes", "btts_no"]); expect(r.ambiguous).toEqual(["home", "draw", "away"]);
  });
  it("odrzuca błędne odwołania do meczów", () => {
    const ok = { id: "ufo:mtch:1-a", league: "E0", tournament: "Premier League", start: "2026-12-26T15:00:00Z", home: "A", away: "B" };
    expect(validFootballRefs([ok])).toEqual([ok]);
    for (const bad of [[], [{ ...ok, league: "XX" }], [{ ...ok, id: "1/../x" }], [{ ...ok, start: "x" }], Array(6).fill(ok)]) expect(() => validFootballRefs(bad)).toThrow();
  });
});

describe("adaptery", () => {
  it("Superbet: katalog, mecz i kursy", () => {
    const t = catalogue({ data: [{ categoryId: 1, localNames: { "pl-PL": "Anglia" }, competitions: [{ tournamentId: 10, localNames: { "pl-PL": "Premier League" } }] }] });
    const tours = new Map(t.map((x) => [x.id, x])); const f = { sport_id: 5, category_id: 1, tournament_id: 10, utc_date: "2026-12-26 15:00:00", event_name: "Arsenal·Chelsea" };
    expect(eventToMatch({ event_id: 7, fixture: f }, tours)).toMatchObject({ id: "7", country: "Anglia", home: "Arsenal", away: "Chelsea" });
    expect(eventToMatch({ event_id: 7, fixture: { ...f, sport_id: 2 } }, tours)).toBeNull();
    const odd = (code: string, info: string, price: number, status = 1) => ({ uuid: code + info, price, status, metadata: { code, info, market_line_uuid: "l" } });
    expect(values(superbetMarkets({ markets: [{ id: 1, name: "Mecz", odds: [odd("1", "Arsenal", 1.5), odd("0", "Remis", 4), odd("2", "Chelsea", 6, 0)] }] }))).toEqual({ home: 1.5, draw: 4, away: null });
  });
  it("LVBet: kraj z grupy nadrzędnej, bez pucharów i ofert specjalnych", () => {
    const g = groupIndex([{ sports_group_id: 1, name: "Piłka nożna", parent_id: null }, { sports_group_id: 5, name: "Turcja", parent_id: 1 }, { sports_group_id: 6, name: "Turcja. Super Lig", parent_id: 5 }, { sports_group_id: 9, name: "Serie A", parent_id: 77 }]);
    expect([...g]).toEqual([["6", { country: "Turcja", name: "Super Lig" }]]);
    const match = { match_id: "bc:1", home: ["A"], away: ["B"], date: "2026-12-26T15:00:00+00:00", sports_groups_ids: [1, 5, 6], state: { is_pre: true, is_live: false } };
    expect(toRaw(match, g)).toMatchObject({ country: "Turcja", tournament: "Super Lig", home: "A" });
    expect(toRaw({ ...match, state: { is_pre: false } }, g)).toBeNull(); expect(toRaw({ ...match, teams_reversed: true }, g)).toBeNull();
  });
  it("eFortuna: kraj z nazwy", () => expect(["1.Włochy", "1.Turcja - K.", "Anglia FA Cup"].map((name) => country({ name }))).toEqual(["Włochy", "", ""]));
  it("eFortuna: gospodarz z nazwy meczu, linia z nazwy rynku", () => {
    const f = { name: "Santa Clara - Estrela Amadora", participants: [{ name: "Estrela Amadora" }, { name: "Santa Clara" }] };
    expect(sides(f)).toEqual(["Santa Clara", "Estrela Amadora"]); expect(sides({ ...f, name: "Santa Clara vs Inny" })).toBeNull();
    const raw = efortunaMarkets([{ name: "Wynik meczu", outcomes: [{ name: "0", longName: "Remis", odds: 3.3 }, { name: "2", longName: "Chelsea", odds: 3.55 }, { name: "1", longName: "Arsenal", odds: 2.01 }] },
      { name: "Mecz: liczba goli 2.5", outcomes: [{ name: "Więcej niż 2.5", odds: 1.9 }, { name: "Mniej niż 2.5", odds: 1.8 }] }, { name: "Mecz: Arsenal - liczba goli 2.5", outcomes: [{ name: "Więcej niż 2.5", odds: 6 }] }, { name: "Mecz: obie drużyny strzelą gola", outcomes: [{ name: "Tak", odds: 1.8 }, { name: "Nie", odds: 1.9 }] }]);
    expect(values(raw)).toEqual({ home: 2.01, draw: 3.3, away: 3.55, over25: 1.9, under25: 1.8, btts_yes: 1.8, btts_no: 1.9 });
    expect(readPrices(raw, { home: "Chelsea", away: "Arsenal" }).ambiguous).toEqual(["home"]);
  });
  it("STS: numery wyników", () => {
    const line = (n: string, o: object) => ({ l: { [n]: { n, o: Object.fromEntries(Object.entries(o).map(([k, O]) => [k, { O }])) } } });
    const frames = [{ B: { S: { "1": { m: {} } } }, P: { a: { f: "f123456", m: { 1: line("Mecz", { 1: 2.02, 2: 3.2, 3: 3.5 }), 2: line("Liczba goli", { "+2.5": 2, "-2.5": 1.75 }), 3: line("Obie drużyny - strzelą gola", { 26: 1.8, 27: 1.9 }), 4: line("1. drużyna - liczba goli", { "+2.5": 4.5 }) } }, b: { f: "f999999", m: { 1: line("Mecz", { 1: 9, 2: 9, 3: 9 }) } } } }];
    expect(values(detailMarkets(frames, "f123456"))).toEqual({ home: 2.02, draw: 3.2, away: 3.5, over25: 2, under25: 1.75, btts_yes: 1.8, btts_no: 1.9 });
  });
  it("Betclic: kraj z numeru rozgrywek tylko dla znanych lig", () => {
    const code = (competitionId: string, competitionName: string) => leagueCode("", competition({ competitionId, competitionName }));
    expect([code("3", "Premier League"), code("7", "LaLiga"), code("28", "Anglia Championship"), code("5", "Niemcy Bundesliga"), code("99", "Premier League"), code("21237", "Uganda Premier League"), code("32", "Liga Betclic"), code("99", "Liga Betclic")]).toEqual(["E0", "SP1", "E1", "D1", null, null, "P1", null]);
  });
  it("odmowa źródła przerywa, inny błąd dotyczy jednego meczu", async () => {
    const list = ["1", "2", "3"].map((id) => ({ id, league: "E0", tournament: "x", start: "", home: "a", away: "b" })); let n = 0;
    const r = await oneByOne(list, async (x) => { n++; if (x.id === "1") throw new Error("event_missing"); if (x.id === "2") throw new Error("HTTP 429"); return []; });
    expect(n).toBe(2); expect(r.size).toBe(2);
  });
});

describe("piłka we wspólnej partii", () => {
  const step = { do: async (_n: string, _o: unknown, f: () => Promise<unknown>) => f() } as any;
  it("dzieli mecze na paczki po 5 i liczy sumy mimo błędu jednej paczki", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {}); const sizes: number[] = [];
    const r = await collectFootball(step, "superbet", "https://x.example", "t", {
      read: async () => ({ events: Array.from({ length: 12 }, (_, i) => ({ id: String(i) })) }),
      write: async (_u, _t, b: any) => { sizes.push(b.matches.length); if (sizes.length === 2) throw new Error("HTTP 502"); return { read: b.matches.length, prices: 7 * b.matches.length, changed: 1, errors: [] }; },
    });
    expect(sizes).toEqual([5, 5, 2]); expect(r).toMatchObject({ discovered: 12, read: 7, prices: 49, changed: 2 }); expect(r.errors).toHaveLength(1);
  });
  it("awaria piłki nie przerywa partii", async () => {
    expect(await collectFootball(step, "superbet", "https://x.example", "t", { read: async () => { throw new Error("HTTP 403"); }, write: async () => ({}) })).toMatchObject({ discovered: 0, errors: ["discovery: HTTP 403"] });
  });
});
