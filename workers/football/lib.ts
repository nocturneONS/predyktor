// Piłka nożna z Superbetu: wybór lig, meczów i trzech rynków (1X2, gole 2.5, obie strzelą).
// Czego nie rozpoznamy jednoznacznie, tego nie zapisujemy; nazwy trafiają do diagnostyki.
import { parseMarkets, type Row, type SuperbetMarket } from "../superbet/normalization";

export type Pick = "home" | "draw" | "away" | "over25" | "under25" | "btts_yes" | "btts_no";
export type League = { tournamentId: string; categoryId: string; code: string; name: string };
export type Match = { id: string; league: string; tournament: string; start_ms: number; home: string; away: string };
export type Price = { pick: Pick; price: number | null };

const HOUR = 3600e3;
export const norm = (v: unknown): string => String(v ?? "").toLowerCase().replace(/ł/g, "l").normalize("NFKD")
  .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const local = (o: Row | undefined): string => String(o?.["pl-PL"] ?? o?.["en-GB"] ?? Object.values(o ?? {})[0] ?? "").trim();

const RULES: Array<[string, RegExp, RegExp]> = [
  ["E0", /^anglia$/, /^premier league$/],
  ["E1", /^anglia$/, /^(efl )?championship$/],
  ["SC0", /^szkocja$/, /^(scottish )?premiership$/],
  ["D1", /^niemcy$/, /^(1 )?bundesliga$/],
  ["I1", /^wlochy$/, /^serie a$/],
  ["SP1", /^hiszpania$/, /^(la ?liga|primera division)( ea sports)?$/],
  ["F1", /^francja$/, /^ligue 1$/],
  ["N1", /^holandia$/, /^eredivisie$/],
  ["B1", /^belgia$/, /^((jupiler )?pro league|(1 liga|first division|division 1) a|1 liga)$/],
  ["P1", /^portugalia$/, /^(primeira liga|liga portugal|1 liga)$/],
  ["T1", /^turcja$/, /^super ?lig(a)?$/],
  ["G1", /^grecja$/, /^super ?(league|liga)( 1)?$/],
];

/** Dokładne nazwy lig w danym kraju. Zdublowany kod oznacza niejednoznaczność — taką ligę pomijamy. */
export function pickLeagues(payload: unknown): { leagues: League[]; ambiguous: string[]; seen: string[] } {
  const rows = (payload as Row)?.data;
  if ((payload as Row)?.error || !Array.isArray(rows)) throw new Error("catalog_shape");
  const byCode = new Map<string, Map<string, League>>(); const seen: string[] = [];
  for (const c of rows) {
    const country = norm(local(c?.localNames));
    const rules = RULES.filter((r) => r[1].test(country));
    if (!rules.length) continue;
    for (const t of Array.isArray(c.competitions) ? c.competitions : []) {
      const name = local(t?.localNames); const id = String(t?.tournamentId ?? "");
      if (!/^\d+$/.test(id)) continue;
      seen.push(`${country}: ${name}`);
      const plain = norm(name.replace(/\b(20)?\d\d\/(20)?\d\d\b/g, ""));
      const rule = rules.find((r) => r[2].test(plain));
      if (!rule) continue;
      const group = byCode.get(rule[0]) ?? new Map<string, League>();
      group.set(id, { tournamentId: id, categoryId: String(c.categoryId), code: rule[0], name });
      byCode.set(rule[0], group);
    }
  }
  const all = [...byCode];
  return { leagues: all.filter(([, g]) => g.size === 1).flatMap(([, g]) => [...g.values()]), ambiguous: all.filter(([, g]) => g.size > 1).map(([k]) => k), seen };
}

export function parseMatch(event: Row, leagues: Map<string, League>, now: number, horizonMs: number): Match | null {
  const f = event?.fixture; const id = String(event?.event_id ?? "");
  if (!f || String(f.sport_id) !== "5" || !/^\d+$/.test(id)) return null;
  const league = leagues.get(String(f.tournament_id));
  if (!league || league.categoryId !== String(f.category_id)) return null;
  const text = String(f.utc_date ?? "");
  const start = Date.parse(text.includes("T") ? (/(Z|[+-]\d\d:?\d\d)$/.test(text) ? text : text + "Z") : text.replace(" ", "T") + "Z");
  if (!(start > now && start <= now + horizonMs)) return null;
  const names = String(f.event_name ?? "").split("·").map((s) => s.trim()).filter(Boolean);
  if (names.length !== 2 || norm(names[0]) === norm(names[1])) return null;
  return { id, league: league.code, tournament: league.name, start_ms: start, home: names[0], away: names[1] };
}

const MARKETS: Array<["1x2" | "goals" | "btts", RegExp]> = [
  ["1x2", /^(wynik( meczu| koncowy)?|mecz|1x2|zwyciezca meczu)$/],
  ["goals", /^((laczna |calkowita )?(liczba|suma) (goli|bramek)( w meczu)?|gole|gole powyzej ponizej)$/],
  ["btts", /^(obie druzyny strzela( gola| bramke)?|obie strzela|btts)$/],
];
const kindOf = (name: unknown) => MARKETS.find((m) => m[1].test(norm(name)))?.[0];

function labels(o: SuperbetMarket["outcomes"][number]): string[] {
  const m = o.raw?.metadata ?? {};
  return [m.code, m.name, m.info, o.name].filter((v) => v != null).map(norm);
}

function lineOf(m: SuperbetMarket, o: SuperbetMarket["outcomes"][number]): number | null {
  const meta = o.raw?.metadata ?? {};
  const values = [meta.specifiers?.total, meta.special_bet_value, m.specifiers.special_bet_value,
    ...[meta.info, meta.name, meta.code].map((s) => /(\d+[.,]\d+)/.exec(String(s ?? ""))?.[1])]
    .filter((v) => v != null && v !== "").map((v) => Number(String(v).replace(",", "."))).filter(Number.isFinite);
  return values.length && values.every((v) => v === values[0]) ? values[0] : null;
}

export function readPrices(event: Row, match: { home: string; away: string }): { prices: Price[]; ambiguous: Pick[]; names: string[] } {
  const rows: Row[] = Array.isArray(event?.markets) ? event.markets : [];
  // Pełna oferta meczu to setki rynków: rozbieramy tylko te trzy.
  const wanted = parseMarkets({ markets: rows.filter((m) => kindOf(m?.name)) }, "football");
  const found = new Map<Pick, Set<number | null>>();
  const add = (pick: Pick, price: number | null) => found.set(pick, (found.get(pick) ?? new Set()).add(price));
  for (const m of wanted) {
    const kind = kindOf(m.name);
    for (const o of m.outcomes) {
      const l = labels(o);
      if (kind === "1x2") {
        if (l.some((s) => ["x", "0", "remis"].includes(s))) add("draw", o.odds);
        else if (l.some((s) => s === "1" || s === norm(match.home))) add("home", o.odds);
        else if (l.some((s) => s === "2" || s === norm(match.away))) add("away", o.odds);
      } else if (kind === "goals") {
        if (lineOf(m, o) !== 2.5) continue;
        if (l.some((s) => /^(powyzej|wiecej|over)\b/.test(s))) add("over25", o.odds);
        else if (l.some((s) => /^(ponizej|mniej|under)\b/.test(s))) add("under25", o.odds);
      } else if (l.some((s) => /^(tak|yes)$/.test(s))) add("btts_yes", o.odds);
      else if (l.some((s) => /^(nie|no)$/.test(s))) add("btts_no", o.odds);
    }
  }
  const prices: Price[] = []; const ambiguous: Pick[] = [];
  for (const [pick, set] of found) {
    if (set.size === 1) prices.push({ pick, price: [...set][0] }); else ambiguous.push(pick);
  }
  return { prices, ambiguous, names: rows.map((m) => String(m?.name ?? "")).filter(Boolean) };
}

/** Im bliżej meczu, tym częściej. Mecze za kilka dni nie potrzebują odczytu co godzinę. */
export function nextCheck(start: number, now: number): number {
  const left = start - now;
  return now + (left < 3 * HOUR ? 0.5 : left < 24 * HOUR ? 1 : left < 72 * HOUR ? 3 : 8) * HOUR - 60e3;
}
