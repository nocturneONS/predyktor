// Piłka nożna we wspólnym mechanizmie kursów. Bukmacher dostarcza listę meczów i surowe rynki (adapter);
// wybór lig, rozpoznanie rynków i zapis są wspólne. Czego nie rozpoznamy jednoznacznie, tego nie zapisujemy.

export type Pick = "home" | "draw" | "away" | "over25" | "under25" | "btts_yes" | "btts_no";
export type Price = { pick: Pick; price: number | null };
export type FootballMatch = { id: string; league: string; tournament: string; start: string; home: string; away: string };
export type FootballRead = { match: FootballMatch; prices: Price[] };
/** line: linia rynku, gdy bukmacher podaje ją osobno; labels: wszystkie nazwy wyniku (np. "1", "Arsenal"). */
export type RawMarket = { name: string; line?: unknown; outcomes: Array<{ labels: unknown[]; odds: number | null; line?: unknown }> };
export type RawMatch = { id: string; country: string; tournament: string; start: unknown; home: string; away: string };

export const FOOTBALL_BATCH = 5;
export const HORIZON_MS = 7 * 86400e3;
export const norm = (v: unknown): string => String(v ?? "").toLowerCase().replace(/ł/g, "l").replace(/ı/g, "i").normalize("NFKD")
  .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

const LEAGUES: Array<[code: string, country: string, names: RegExp]> = [
  ["E0", "anglia", /^premier league$/], ["E1", "anglia", /^(efl )?championship$|^2 liga$/],
  ["SC0", "szkocja", /^((scottish|szkocka) )?premiership$/], ["D1", "niemcy", /^(1 )?bundesliga$/],
  ["I1", "wlochy", /^serie a$/], ["SP1", "hiszpania", /^(la ?liga|primera division)( ea sports)?$/], ["F1", "francja", /^ligue 1$/],
  ["N1", "holandia", /^eredivisie$/], ["B1", "belgia", /^((jupiler )?pro league|jupiler league|(1 liga|first division|division 1) a)$/],
  ["P1", "portugalia", /^(primeira liga|liga portugal)$/], ["T1", "turcja", /^super ?lig(a)?$/], ["G1", "grecja", /^super ?(league|liga)( 1)?$/],
  ["MLS", "usa", /^(mls|major league soccer)( usa)?$/],
];
export const FOOTBALL_LEAGUES = new Set(LEAGUES.map((l) => l[0]));

/** Kraj i liga po dokładnych nazwach. Zapis "1.Anglia" i "Belgia 1. liga" też znaczy najwyższą ligę kraju. */
export function leagueCode(country: unknown, name: unknown): string | null {
  const c = norm(country).replace(/^(stany zjednoczone( ameryki)?|ameryka|us|united states)$/, "usa"); const n = norm(String(name ?? "").replace(/\b(20)?\d\d\/(20)?\d\d\b/g, ""));
  // MLS (właściciel, 30.12.2026, 12:34): nazwa jest jednoznaczna także bez kraju. MLS Next Pro i puchary odpadają.
  if ((!c || c === "usa" || /^(usa kanada|usa i kanada|ameryka polnocna)$/.test(c)) && /^((usa|stany zjednoczone) )?(mls|major league soccer)( usa)?( 20\d\d)?$/.test(n)) return "MLS";
  for (const [code, land, names] of LEAGUES) {
    if (c && c !== land) continue;
    const rest = n.startsWith(land + " ") ? n.slice(land.length + 1) : n;
    if (rest === n && !c) continue; // bez kraju w nazwie nie zgadujemy
    const level = code === "E1" ? "2" : "1";
    if (names.test(rest) || rest === level + " liga" || n === level + " " + land) return code;
  }
  return null;
}

export function toMatch(raw: RawMatch, now: number, horizonMs = HORIZON_MS): FootballMatch | null {
  const league = leagueCode(raw.country, raw.tournament);
  const text = String(raw.start ?? "").trim();
  const start = raw.start instanceof Date ? raw.start.getTime() : /^\d{10,13}$/.test(text) ? Number(text) * (text.length === 10 ? 1000 : 1)
    : Date.parse(/(Z|[+-]\d\d:?\d\d)$/i.test(text) ? text : text.replace(" ", "T") + "Z");
  const home = String(raw.home ?? "").trim(); const away = String(raw.away ?? "").trim();
  if (!league || !raw.id || !(start > now && start <= now + horizonMs) || !home || !away || norm(home) === norm(away)) return null;
  return { id: String(raw.id), league, tournament: String(raw.tournament).trim(), start: new Date(start).toISOString(), home, away };
}

const MARKETS: Array<["1x2" | "goals" | "btts", RegExp]> = [
  ["1x2", /^((wynik|rezultat)( meczu| koncowy| spotkania)?( 1x2)?( z wylaczeniem dogrywki)?|mecz|1x2|zwyciezca meczu)$/],
  ["goals", /^((laczna |calkowita )?(liczba|suma|ilosc) (goli|bramek)( w meczu)?|(gole|bramki|mecz)( suma)?( powyzej ponizej)?|powyzej ponizej( goli)?|gole w meczu)$/],
  ["btts", /^(((obie|obydwie) druzyny|oba zespoly) (strzela|zdobeda)( gola| bramke)?|obie strzela|btts)$/],
];
const kindOf = (name: string) => MARKETS.filter((m) => m[1].test(norm(name))).map((m) => m[0]);
const number = (v: unknown) => { const n = Number(String(v ?? "").replace(",", ".")); return v === null || v === undefined || v === "" || !Number.isFinite(n) ? null : n; };

export function readPrices(markets: RawMarket[], match: { home: string; away: string }): { prices: Price[]; ambiguous: Pick[]; hints: string[] } {
  const found = new Map<Pick, Set<number | null>>();
  const add = (pick: Pick, price: number | null) => found.set(pick, (found.get(pick) ?? new Set()).add(price !== null && price > 1 ? price : null));
  const home = norm(match.home); const away = norm(match.away);
  for (const m of markets) {
    for (const kind of kindOf(m.name)) for (const o of m.outcomes) {
      const l = o.labels.filter((v) => v != null && v !== "").map(norm);
      const has = (...x: string[]) => l.some((s) => x.includes(s));
      if (kind === "1x2") {
        // Rynek musi mieć remis: inaczej to np. „zakład bez remisu”.
        if (!m.outcomes.some((q) => q.labels.some((s) => ["x", "0", "remis"].includes(norm(s))))) continue;
        if (has("x", "0", "remis")) add("draw", o.odds); else if (has("1", home)) add("home", o.odds); else if (has("2", away)) add("away", o.odds);
      } else if (kind === "goals") {
        const side = l.some((s) => /^(powyzej|wiecej|over)\b/.test(s)) ? "over25" : l.some((s) => /^(ponizej|mniej|under)\b/.test(s)) ? "under25" : null;
        const lines = [o.line, ...o.labels.map((s) => /(\d+[.,]\d+)/.exec(String(s ?? ""))?.[1])].map(number).filter((v) => v !== null);
        const line = lines.length ? (lines.every((v) => v === lines[0]) ? lines[0] : null) : number(m.line);
        if (side && line === 2.5) add(side, o.odds);
      } else if (has("tak", "yes")) add("btts_yes", o.odds); else if (has("nie", "no")) add("btts_no", o.odds);
    }
  }
  const prices: Price[] = []; const ambiguous: Pick[] = [];
  for (const [pick, set] of found) {
    const open = [...set].filter((v) => v !== null); // ten sam rynek bywa podany drugi raz jako wstrzymany
    if (open.length > 1) ambiguous.push(pick); else prices.push({ pick, price: open[0] ?? null });
  }
  // Kontrola sensu: suma szans kompletnego rynku musi wyglądać jak zakład z marżą. Inaczej pomyliliśmy wyniki lub linie.
  for (const [set, max] of [[["home", "draw", "away"], 1.3], [["over25", "under25"], 1.25], [["btts_yes", "btts_no"], 1.25]] as Array<[Pick[], number]>) {
    const got = set.map((k) => prices.find((p) => p.pick === k)?.price); if (!got.every((v) => v)) continue;
    const total = got.reduce<number>((s, v) => s + 1 / v!, 0);
    if (total < 0.95 || total > max) { ambiguous.push(...set); for (const k of set) prices.splice(prices.findIndex((p) => p.pick === k), 1); }
  }
  const hints = markets.filter((m) => /gol|bram|wynik|rezultat|strzel|1x2|^mecz/i.test(m.name) && m.outcomes.length < 40)
    .map((m) => m.name + (m.line != null ? " [" + m.line + "]" : "") + ": " + m.outcomes.slice(0, 3).map((o) => o.labels.filter(Boolean).join("/") + "@" + o.odds).join(" | "));
  return { prices, ambiguous, hints: [...new Set(hints)] };
}

export function validFootballRefs(value: unknown): FootballMatch[] {
  if (!Array.isArray(value) || !value.length || value.length > FOOTBALL_BATCH) throw new Error("matches must contain 1 to " + FOOTBALL_BATCH + " references");
  return value.map((m, i) => {
    const text = (k: string) => typeof m?.[k] === "string" && m[k].trim().length > 0 && m[k].length <= 120;
    if (!["id", "tournament", "home", "away"].every(text) || !/^[\w:.-]+$/.test(m.id) || !FOOTBALL_LEAGUES.has(m.league) || !(Date.parse(m.start) > 0)) throw new Error("invalid_match_reference at index " + i);
    return { id: m.id, league: m.league, tournament: m.tournament, start: m.start, home: m.home, away: m.away };
  });
}

/** Baza zapamiętuje pierwszy kurs i tylko zmiany; kurs zdjęty z oferty oznacza jako nieaktywny. */
export async function saveFootballOdds(client: Queryable, provider: string, reads: FootballRead[]): Promise<{ matches: number; prices: number; changed: number }> {
  const { rows } = await client.query("SELECT * FROM public.football_save_odds($1, $2::jsonb)", [provider, JSON.stringify(reads)]);
  return { matches: Number(rows[0]?.matches ?? 0), prices: Number(rows[0]?.prices ?? 0), changed: Number(rows[0]?.changed ?? 0) };
}
type Queryable = { query: (text: string, values: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> };
