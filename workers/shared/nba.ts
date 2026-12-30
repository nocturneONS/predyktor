// NBA we wspólnym mechanizmie kursów: rozpoznanie ligi, drużyn i rynków wspólne dla wszystkich bukmacherów.
// Czego nie rozpoznamy jednoznacznie, tego nie zapisujemy. Wszystkie rynki liczą się razem z dogrywką.
import { norm, type RawMarket, type RawMatch } from "./football";

export type League = "nba" | "nhl" | "nfl" | "euroleague";
const TEAMS: Record<Exclude<League, "euroleague">, Record<string, string>> = { nba: {
  ATL: "hawks", BOS: "celtics", BKN: "nets", CHA: "hornets", CHI: "bulls", CLE: "cavaliers|cavs", DAL: "mavericks|mavs", DEN: "nuggets", DET: "pistons", GSW: "warriors",
  HOU: "rockets", IND: "pacers", LAC: "clippers", LAL: "lakers", MEM: "grizzlies", MIA: "heat", MIL: "bucks", MIN: "timberwolves|wolves", NOP: "pelicans", NYK: "knicks",
  OKC: "thunder", ORL: "magic", PHI: "76ers|sixers", PHX: "suns", POR: "blazers", SAC: "kings", SAS: "spurs", TOR: "raptors", UTA: "jazz", WAS: "wizards" }, nhl: {
  ANA: "ducks", BOS: "bruins", BUF: "sabres", CAR: "hurricanes", CBJ: "blue jackets", CGY: "flames", CHI: "blackhawks", COL: "avalanche", DAL: "stars", DET: "red wings", EDM: "oilers",
  FLA: "panthers", LAK: "kings", MIN: "wild", MTL: "canadiens", NJD: "devils", NSH: "predators", NYI: "islanders", NYR: "rangers", OTT: "senators", PHI: "flyers", PIT: "penguins",
  SEA: "kraken", SJS: "sharks", STL: "blues", TBL: "lightning", TOR: "maple leafs", UTA: "mammoth|hockey club", VAN: "canucks", VGK: "golden knights|knights", WPG: "jets", WSH: "capitals" },
  // NFL (właściciel, 29.12.2026, 20:15): skróty jak w nflverse, bo stamtąd przychodzą wyniki.
  nfl: { ARI: "cardinals", ATL: "falcons", BAL: "ravens", BUF: "bills", CAR: "panthers", CHI: "bears", CIN: "bengals", CLE: "browns", DAL: "cowboys", DEN: "broncos", DET: "lions", GB: "packers", HOU: "texans", IND: "colts", JAX: "jaguars", KC: "chiefs", LA: "rams", LAC: "chargers", LV: "raiders", MIA: "dolphins", MIN: "vikings", NE: "patriots", NO: "saints", NYG: "giants", NYJ: "jets", PHI: "eagles", PIT: "steelers", SEA: "seahawks", SF: "49ers", TB: "buccaneers|bucs", TEN: "titans", WAS: "commanders" } };
/** Euroliga (właściciel, 29.12.2026, 22:16): kluby mają u bukmacherów różne dopiski (sponsor, miasto, „KK”), więc szukamy słowa w całej nazwie, a nie na końcu. Skróty są nasze. */
const EURO: Record<string, string> = { ASV: "asvel|villeurbanne", BAR: "barcelona", BAS: "baskonia|vitoria", BAY: "bayern", BES: "besiktas", CZV: "zvezda|red star|roter stern|czerwona gwiazda|cz belgrad", DUB: "dubai|dubaj", EFS: "efes", FEN: "fenerbahce", HTA: "hapoel( [a-z]+)? tel|hapoel t a",
  MIL: "milano?|mediolan", MTA: "maccabi|makkabi", OLY: "olympiacos|olympiakos|olimpiakos", PAO: "panathinaikos", PRS: "paris|paryz", PTZ: "partizan", RMA: "real madryt|real madrid|real m", VAL: "valencia|walencja", VIR: "virtus|bologna|bolonia", ZAL: "zalgiris" };
const CODES_EURO = new Set(Object.keys(EURO));
export const CODES = { euroleague: CODES_EURO, nba: new Set(Object.keys(TEAMS.nba)), nhl: new Set(Object.keys(TEAMS.nhl)), nfl: new Set(Object.keys(TEAMS.nfl)) };
export const NBA_BATCH = 5;
/** NBA co dzień, NHL z zapasem na dni bez meczów. */
export const HORIZON: Record<League, number> = { nba: 3 * 86400e3, nhl: 5 * 86400e3, nfl: 8 * 86400e3, euroleague: 8 * 86400e3 };
export type NbaPick = "home" | "away" | "hcp_home" | "hcp_away" | "over" | "under" | NbaExtraPick;
/** Pierwsza kwarta (remis kwarty przegrywa typ na zwycięzcę) oraz zwycięzca meczu razem z sumą punktów; linia sumy przy zakładzie łączonym. */
export type NbaExtraPick = "q1_home" | "q1_away" | "q1_hcp_home" | "q1_hcp_away" | "q1_over" | "q1_under" | "home_over" | "home_under" | "away_over" | "away_under";
export type NbaPrice = { pick: NbaPick; line: number | null; price: number };
export type NbaMatch = { id: string; start: string; home: string; away: string; home_code: string; away_code: string };

/** Fortuna i BETFAN piszą w NFL samo miasto. Nowy Jork i Los Angeles mają po dwie drużyny, więc bez przydomka odpadają. */
const NFL_CITY: Record<string, string> = { "arizona": "ARI", "atlanta": "ATL", "baltimore": "BAL", "buffalo": "BUF", "carolina": "CAR", "chicago": "CHI", "cincinnati": "CIN", "cleveland": "CLE", "dallas": "DAL", "denver": "DEN", "detroit": "DET", "green bay": "GB", "houston": "HOU", "indianapolis": "IND", "jacksonville": "JAX", "kansas city": "KC", "kansas": "KC", "las vegas": "LV", "miami": "MIA", "minnesota": "MIN", "new england": "NE", "new orleans": "NO", "philadelphia": "PHI", "pittsburgh": "PIT", "seattle": "SEA", "san francisco": "SF", "tampa bay": "TB", "tampa": "TB", "tennessee": "TEN", "washington": "WAS" };
export function teamCode(name: unknown, league: League = "nba"): string | null {
  const n = norm(name); if (league === "nfl" && NFL_CITY[n]) return NFL_CITY[n]!;
  if (league === "euroleague") { const e = Object.entries(EURO).filter(([, r]) => new RegExp("(^| )(" + r + ")( |$)").test(n)); return e.length === 1 ? e[0]![0] : null; }
  const hits = Object.entries(TEAMS[league]).filter(([, r]) => new RegExp("(^| )(" + r + ")$").test(n));
  return hits.length === 1 ? hits[0]![0] : null;
}
/** Bez Euroligi kobiet, EuroCup i e-sportu. */
const EURO_NAME = /^((europa|swiat|miedzynarodowe|koszykowka|euro|international|europe) )*(turkish airlines )?(euroliga|euroleague)( mezczyzn| men| m)?( sezon zasadniczy| faza zasadnicza| regular season| play ?offs?| play ?in| faza pucharowa| final four)?$/;
/** Dokładnie liga NBA: bez e-sportu (eNBA, Esports Battle NBA), Meczu Gwiazd i zakładów długoterminowych. */
export const isLeague = (name: unknown, league: League) => (league === "euroleague" ? EURO_NAME : league === "nba" ? /^(usa |koszykowka )?nba( usa| cup)?$/ : league === "nhl" ? /^(usa |hokej )?nhl( usa)?$/ : /^(usa |futbol amerykanski )?nfl( usa| play ?offs?| playoff)?$/).test(norm(String(name ?? "").replace(/\(ogl[^)]*\)/i, "").replace(/\b(20)?\d\d\/(20)?\d\d\b/g, "")));

export function nbaMatch(raw: RawMatch, now: number, league: League = "nba", horizonMs = HORIZON[league]): NbaMatch | null {
  const text = String(raw.start ?? "").trim();
  const start = raw.start instanceof Date ? raw.start.getTime() : /^\d{10,13}$/.test(text) ? Number(text) * (text.length === 10 ? 1000 : 1) : Date.parse(/(Z|[+-]\d\d:?\d\d)$/i.test(text) ? text : text.replace(" ", "T") + "Z");
  const h = teamCode(raw.home, league), a = teamCode(raw.away, league);
  if (!isLeague(raw.tournament, league) || !raw.id || !h || !a || h === a || !(start > now && start <= now + horizonMs)) return null;
  return { id: String(raw.id), start: new Date(start).toISOString(), home: String(raw.home).trim(), away: String(raw.away).trim(), home_code: h, away_code: a };
}

const OT = "( (z|wlacznie z|lacznie z|razem z) dogrywka)?";
const KINDS: Array<["winner" | "handicap" | "total", RegExp]> = [
  ["winner", new RegExp("^(mecz )?(zwyciezca( meczu)?|wygrana)" + OT + "$|^mecz (z|wlacznie z|lacznie z) dogrywka$")],
  ["handicap", new RegExp("^(mecz )?(wynik )?handicap( punktowy| meczu)?" + OT + "$")],
  ["total", new RegExp("^(mecz )?(laczna |calkowita )?(liczba|suma) punktow( w meczu)?" + OT + "$")],
];
export const nbaKind = (name: string) => KINDS.find((k) => k[1].test(norm(name.replace(/\s[+-]?\d+(?:[.,]\d+)?(?=\s|$)/, ""))))?.[0] ?? null;
const SIGNED = /[+-]?\d+(?:[.,]\d+)?/;
/** Liczba na końcu nazwy wyniku: "Miami Heat (6.5)", "1 (-2.5)", "Atlanta Hawks -13,5", "+214.5". */
export const tail = (s: string): number | null => { const m = new RegExp("(?:^|[\\s(])(" + SIGNED.source + ")\\s*\\)?\\s*$").exec(s); return m ? Number(m[1]!.replace(",", ".")) : null; };
export const head = (s: string) => s.replace(new RegExp("[\\s(]*" + SIGNED.source + "\\s*\\)?\\s*$"), "").trim();

/** Zwycięzca oraz jedna główna linia handicapu i sumy: ta, przy której oba kursy są najbliżej siebie. */
export function readNba(markets: RawMarket[], match: Pick<NbaMatch, "home_code" | "away_code">): { prices: NbaPrice[]; hints: string[] } {
  const side = (s: string) => { const h = head(s) || s; const c = teamCode(h) ?? teamCode(s); return h === "1" || c === match.home_code ? 0 : h === "2" || c === match.away_code ? 1 : null; };
  const books: Record<"winner" | "handicap" | "total", Map<number, [Set<number>, Set<number>]>> = { winner: new Map(), handicap: new Map(), total: new Map() };
  const put = (kind: keyof typeof books, line: number, i: number, odds: number | null) => { if (!odds || odds <= 1) return; const m = books[kind]; if (!m.has(line)) m.set(line, [new Set(), new Set()]); m.get(line)![i]!.add(odds); };
  for (const m of markets) {
    const kind = nbaKind(m.name); if (!kind || (kind === "winner" && m.outcomes.length !== 2)) continue;
    for (const o of m.outcomes) {
      const labels = o.labels.filter((v) => v != null && v !== "").map((v) => String(v).trim());
      if (kind === "winner") { const s = labels.map((l) => (l === "1" ? 0 : l === "2" ? 1 : teamCode(l) === match.home_code ? 0 : teamCode(l) === match.away_code ? 1 : null)).find((v) => v !== null); if (s != null) put(kind, 0, s, o.odds); continue; }
      if (kind === "handicap") {
        const l = labels.find((x) => x !== "1" && x !== "2" && tail(x) !== null && side(x) !== null); if (!l) continue;
        const i = side(l)!, line = tail(l)!; put(kind, i === 0 ? line : -line, i, o.odds); continue;
      }
      const over = labels.some((x) => /^(powyzej|wiecej|over)\b/.test(norm(x)) || /^\+\s*\d/.test(x)), under = labels.some((x) => /^(ponizej|mniej|under)\b/.test(norm(x)) || /^-\s*\d/.test(x));
      const line = labels.map((x) => tail(x.replace(/\s*punkt.*$/i, ""))).find((v) => v !== null) ?? Number(m.line);
      if (over !== under && Math.abs(Number(line)) > 100) put(kind, Math.abs(Number(line)), over ? 0 : 1, o.odds);
    }
  }
  const main = (kind: keyof typeof books) => [...books[kind]].flatMap(([line, [a, b]]) => {
    if (a.size !== 1 || b.size !== 1 || (kind !== "winner" && line % 1 === 0)) return []; // dwie różne ceny tej samej linii albo linia ze zwrotem
    const x = [...a][0]!, y = [...b][0]!, sum = 1 / x + 1 / y;
    return sum < 0.97 || sum > 1.2 ? [] : [{ line, x, y, gap: Math.abs(1 / x - 1 / y) }];
  }).sort((p, q) => p.gap - q.gap || p.line - q.line)[0];
  const w = main("winner"), t = main("total"); let h: ReturnType<typeof main> | undefined = main("handicap");
  // Najbardziej wyrównana linia ma podobne kursy; gdy różnią się mocno, głównej linii brakuje w ofercie.
  if (h && h.gap > 0.15) h = undefined;
  // Kontrola sensu: wyraźny faworyt musi mieć ujemny handicap. Inaczej strony są pomylone.
  if (w && h && Math.abs(1 / w.x - 1 / w.y) > 0.25 && (w.x < w.y) !== h.line < 0) h = undefined;
  const prices: NbaPrice[] = [];
  if (w) prices.push({ pick: "home", line: null, price: w.x }, { pick: "away", line: null, price: w.y });
  if (h) prices.push({ pick: "hcp_home", line: h.line, price: h.x }, { pick: "hcp_away", line: -h.line, price: h.y });
  if (t) prices.push({ pick: "over", line: t.line, price: t.x }, { pick: "under", line: t.line, price: t.y });
  prices.push(...readNbaExtra(markets, match, t?.line ?? null));
  const hints = prices.length >= 6 ? [] : [...new Set(markets.filter((m) => m.outcomes.length <= 60 && /zwyci|handicap|punkt|^mecz|wynik/i.test(m.name) && !/po[lł]ow|kwart|zdob|zawodnik|zbi[oó]r|asyst|,/i.test(m.name))
    .map((m) => m.name + ": " + m.outcomes.slice(0, 2).map((o) => o.labels.filter(Boolean).join("/") + "@" + o.odds).join(" | ")))];
  return { prices, hints };
}

const Q1 = /^(1 kwarta|1 kw|x kwarta) /;
const COMBO = /^zwyciezca( meczu)?( i)? (suma|liczba) punktow( z dogrywka)?$/;
const COMBO_OUT = /^(.*?)\s*(powyżej|poniżej|over|under|[+-])\s*\(?\s*(\d+(?:[.,]\d+)?)\s*\)?$/i;
/** Rynki 1. kwarty i "zwycięzca + suma punktów" (24.12.2026, decyzja właściciela). Zakładu "bez dogrywki" nie bierzemy: to inny zakład. */
export function readNbaExtra(markets: RawMarket[], match: Pick<NbaMatch, "home_code" | "away_code">, total: number | null): NbaPrice[] {
  const side = (s: string) => { const h = (head(s) || s).trim(), c = teamCode(h); return h === "1" || c === match.home_code ? 0 : h === "2" || c === match.away_code ? 1 : null; };
  type Pair = [Set<number>, Set<number>]; const put = (m: Map<number, Pair>, line: number, i: 0 | 1, odds: number) => { const p = m.get(line) ?? [new Set<number>(), new Set<number>()] as Pair; m.set(line, p); p[i].add(odds); };
  const win = new Map<number, Pair>(), hcp = new Map<number, Pair>(), sum = new Map<number, Pair>(), combo = new Map<number, Record<string, Set<number>>>();
  for (const m of markets) {
    const n = norm(m.name), labelled = m.outcomes.flatMap((o) => (o.odds && o.odds > 1 ? [{ odds: o.odds, labels: o.labels.filter((v) => v != null && v !== "").map((v) => String(v).trim()) }] : []));
    if (COMBO.test(n)) {
      for (const o of labelled) for (const l of o.labels) {
        const x = COMBO_OUT.exec(l); if (!x) continue;
        const i = side(x[1]!.replace(/[\s/&]+$/, "").replace(/\s+(wygra|i|and)$/i, "").replace(/[\s/&]+$/, "").replace(/\s+wygra$/i, "")), over = /^(powyżej|over|\+)$/i.test(x[2]!), line = Number(x[3]!.replace(",", "."));
        if (i === null || line < 100 || line % 1 === 0) continue;
        const c = combo.get(line) ?? {}; combo.set(line, c); (c[(i ? "away" : "home") + (over ? "_over" : "_under")] ??= new Set()).add(o.odds); break;
      }
      continue;
    }
    if (!Q1.test(n + " ") && n !== "1 kwarta") continue;
    if (n.startsWith("x kwarta") && String(m.line ?? "") !== "1") continue;  // Superbet: jeden rynek na cztery kwarty, numer kwarty w linii
    const kind = n.replace(/^(1|x) (kwarta|kw)\s*/, "").replace(/( \d+)+$/, (t) => (/drogowo|1x2/.test(n) ? t : "")).trim();
    if (/^(|1x2|wynik|rezultat 3 drogowo)$/.test(kind) && m.outcomes.length === 3) {
      for (const o of labelled) { const i = o.labels.some((l) => l === "1") ? 0 : o.labels.some((l) => l === "2") ? 1 : o.labels.map(side).find((v) => v !== null); if (i === 0 || i === 1) put(win, 0, i, o.odds); }
    } else if (kind === "handicap") {
      for (const o of labelled) { const l = o.labels.find((x) => x !== "1" && x !== "2" && tail(x) !== null && side(x) !== null); if (!l) continue; const i = side(l) as 0 | 1, line = tail(l)!; put(hcp, i === 0 ? line : -line, i, o.odds); }
    } else if (/^(liczba|suma) punktow$/.test(kind)) {
      for (const o of labelled) {
        const over = o.labels.some((x) => /^(powyzej|wiecej|over)\b/.test(norm(x)) || /^\+\s*\d/.test(x)), under = o.labels.some((x) => /^(ponizej|mniej|under)\b/.test(norm(x)) || /^-\s*\d/.test(x));
        const line = Math.abs(Number(o.labels.map((x) => tail(x.replace(/\s*punkt.*$/i, ""))).find((v) => v !== null) ?? m.line));
        if (over !== under && line > 30 && line < 90) put(sum, line, over ? 0 : 1, o.odds);
      }
    }
  }
  const main = (m: Map<number, Pair>, low: number, high: number, whole = false) => [...m].flatMap(([line, [a, b]]) => {
    if (a.size !== 1 || b.size !== 1 || (!whole && line % 1 === 0)) return [];
    const x = [...a][0]!, y = [...b][0]!, s = 1 / x + 1 / y; return s < low || s > high ? [] : [{ line, x, y, gap: Math.abs(1 / x - 1 / y) }];
  }).sort((p, q) => p.gap - q.gap || p.line - q.line)[0];
  const out: NbaPrice[] = [], w = main(win, 0.8, 1.15, true), h = main(hcp, 0.97, 1.2), t = main(sum, 0.97, 1.2);
  if (w) out.push({ pick: "q1_home", line: null, price: w.x }, { pick: "q1_away", line: null, price: w.y });
  if (h && h.gap <= 0.15) out.push({ pick: "q1_hcp_home", line: h.line, price: h.x }, { pick: "q1_hcp_away", line: -h.line, price: h.y });
  if (t && t.gap <= 0.15) out.push({ pick: "q1_over", line: t.line, price: t.x }, { pick: "q1_under", line: t.line, price: t.y });
  const full = [...combo].filter(([, c]) => Object.keys(c).length === 4 && Object.values(c).every((v) => v.size === 1)).sort(([a], [b]) => Math.abs(a - (total ?? a)) - Math.abs(b - (total ?? b)) || a - b)[0];
  if (full) for (const pick of ["home_over", "home_under", "away_over", "away_under"] as const) out.push({ pick, line: full[0], price: [...full[1][pick]!][0]! });
  return out;
}

export function validNbaRefs(value: unknown, league: League = "nba"): NbaMatch[] {
  if (!Array.isArray(value) || !value.length || value.length > NBA_BATCH) throw new Error("matches must contain 1 to " + NBA_BATCH + " references");
  return value.map((m, i) => {
    const text = (k: string) => typeof m?.[k] === "string" && m[k].trim().length > 0 && m[k].length <= 120;
    if (!["id", "home", "away"].every(text) || !/^[\w:.-]+$/.test(m.id) || !CODES[league].has(m.home_code) || !CODES[league].has(m.away_code) || m.home_code === m.away_code || !(Date.parse(m.start) > 0)) throw new Error("invalid_match_reference at index " + i);
    return { id: m.id, start: m.start, home: m.home, away: m.away, home_code: m.home_code, away_code: m.away_code };
  });
}
