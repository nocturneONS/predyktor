// NBA we wspólnym mechanizmie kursów: rozpoznanie ligi, drużyn i rynków wspólne dla wszystkich bukmacherów.
// Czego nie rozpoznamy jednoznacznie, tego nie zapisujemy. Wszystkie rynki liczą się razem z dogrywką.
import { norm, type RawMarket, type RawMatch } from "./football";

export type League = "nba" | "nhl";
const TEAMS: Record<League, Record<string, string>> = { nba: {
  ATL: "hawks", BOS: "celtics", BKN: "nets", CHA: "hornets", CHI: "bulls", CLE: "cavaliers|cavs", DAL: "mavericks|mavs", DEN: "nuggets", DET: "pistons", GSW: "warriors",
  HOU: "rockets", IND: "pacers", LAC: "clippers", LAL: "lakers", MEM: "grizzlies", MIA: "heat", MIL: "bucks", MIN: "timberwolves|wolves", NOP: "pelicans", NYK: "knicks",
  OKC: "thunder", ORL: "magic", PHI: "76ers|sixers", PHX: "suns", POR: "blazers", SAC: "kings", SAS: "spurs", TOR: "raptors", UTA: "jazz", WAS: "wizards" }, nhl: {
  ANA: "ducks", BOS: "bruins", BUF: "sabres", CAR: "hurricanes", CBJ: "blue jackets", CGY: "flames", CHI: "blackhawks", COL: "avalanche", DAL: "stars", DET: "red wings", EDM: "oilers",
  FLA: "panthers", LAK: "kings", MIN: "wild", MTL: "canadiens", NJD: "devils", NSH: "predators", NYI: "islanders", NYR: "rangers", OTT: "senators", PHI: "flyers", PIT: "penguins",
  SEA: "kraken", SJS: "sharks", STL: "blues", TBL: "lightning", TOR: "maple leafs", UTA: "mammoth|hockey club", VAN: "canucks", VGK: "golden knights|knights", WPG: "jets", WSH: "capitals" } };
export const CODES = { nba: new Set(Object.keys(TEAMS.nba)), nhl: new Set(Object.keys(TEAMS.nhl)) };
export const NBA_BATCH = 5;
/** NBA co dzień, NHL z zapasem na dni bez meczów. */
export const HORIZON: Record<League, number> = { nba: 3 * 86400e3, nhl: 5 * 86400e3 };
export type NbaPick = "home" | "away" | "hcp_home" | "hcp_away" | "over" | "under";
export type NbaPrice = { pick: NbaPick; line: number | null; price: number };
export type NbaMatch = { id: string; start: string; home: string; away: string; home_code: string; away_code: string };

export function teamCode(name: unknown, league: League = "nba"): string | null {
  const n = norm(name); const hits = Object.entries(TEAMS[league]).filter(([, r]) => new RegExp("(^| )(" + r + ")$").test(n));
  return hits.length === 1 ? hits[0]![0] : null;
}
/** Dokładnie liga NBA: bez e-sportu (eNBA, Esports Battle NBA), Meczu Gwiazd i zakładów długoterminowych. */
export const isLeague = (name: unknown, league: League) => (league === "nba" ? /^(usa |koszykowka )?nba( usa| cup)?$/ : /^(usa |hokej )?nhl( usa)?$/).test(norm(String(name ?? "").replace(/\(ogl[^)]*\)/i, "").replace(/\b(20)?\d\d\/(20)?\d\d\b/g, "")));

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
const tail = (s: string): number | null => { const m = new RegExp("(?:^|[\\s(])(" + SIGNED.source + ")\\s*\\)?\\s*$").exec(s); return m ? Number(m[1]!.replace(",", ".")) : null; };
const head = (s: string) => s.replace(new RegExp("[\\s(]*" + SIGNED.source + "\\s*\\)?\\s*$"), "").trim();

/** Zwycięzca oraz jedna główna linia handicapu i sumy: ta, przy której oba kursy są najbliżej siebie. */
export function readNba(markets: RawMarket[], match: Pick<NbaMatch, "home_code" | "away_code">, league: League = "nba"): { prices: NbaPrice[]; hints: string[] } {
  const side = (s: string) => { const h = head(s) || s; const c = teamCode(h, league) ?? teamCode(s, league); return h === "1" || c === match.home_code ? 0 : h === "2" || c === match.away_code ? 1 : null; };
  const books: Record<"winner" | "handicap" | "total", Map<number, [Set<number>, Set<number>]>> = { winner: new Map(), handicap: new Map(), total: new Map() };
  const put = (kind: keyof typeof books, line: number, i: number, odds: number | null) => { if (!odds || odds <= 1) return; const m = books[kind]; if (!m.has(line)) m.set(line, [new Set(), new Set()]); m.get(line)![i]!.add(odds); };
  for (const m of markets) {
    const kind = nbaKind(m.name); if (!kind || (kind === "winner" && m.outcomes.length !== 2)) continue;
    for (const o of m.outcomes) {
      const labels = o.labels.filter((v) => v != null && v !== "").map((v) => String(v).trim());
      if (kind === "winner") { const s = labels.map((l) => (l === "1" ? 0 : l === "2" ? 1 : teamCode(l, league) === match.home_code ? 0 : teamCode(l, league) === match.away_code ? 1 : null)).find((v) => v !== null); if (s != null) put(kind, 0, s, o.odds); continue; }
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
  const hints = prices.length === 6 ? [] : [...new Set(markets.filter((m) => m.outcomes.length <= 60 && /zwyci|handicap|punkt|^mecz|wynik/i.test(m.name) && !/po[lł]ow|kwart|zdob|zawodnik|zbi[oó]r|asyst|,/i.test(m.name))
    .map((m) => m.name + ": " + m.outcomes.slice(0, 2).map((o) => o.labels.filter(Boolean).join("/") + "@" + o.odds).join(" | ")))];
  return { prices, hints };
}

export function validNbaRefs(value: unknown, league: League = "nba"): NbaMatch[] {
  if (!Array.isArray(value) || !value.length || value.length > NBA_BATCH) throw new Error("matches must contain 1 to " + NBA_BATCH + " references");
  return value.map((m, i) => {
    const text = (k: string) => typeof m?.[k] === "string" && m[k].trim().length > 0 && m[k].length <= 120;
    if (!["id", "home", "away"].every(text) || !/^[\w:.-]+$/.test(m.id) || !CODES[league].has(m.home_code) || !CODES[league].has(m.away_code) || m.home_code === m.away_code || !(Date.parse(m.start) > 0)) throw new Error("invalid_match_reference at index " + i);
    return { id: m.id, start: m.start, home: m.home, away: m.away, home_code: m.home_code, away_code: m.away_code };
  });
}
