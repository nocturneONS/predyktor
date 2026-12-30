// bet365 (31.12.2026): stron bet365 nie czytamy; kursy daje MoviOdds (decyzja właściciela, 0:21). Jedno zapytanie = cała oferta sportu.
// Darmowa beta: 5000 zapytań miesięcznie. Pięć sportów co 2 godziny to około 1900. Bez pośrednika pozostają wszystkie inne firmy.
import type { RawMarket, RawMatch } from "../shared/football";
import { isLeague, type League } from "../shared/nba";
import { TENNIS } from "../shared/tennis-book";
import { remember, type Get } from "./http";
import { signed, unknown, US, type Kind } from "./names";
import type { Book } from "./index";

type Quote = { group_id: string; market_id: string; label?: string | null; side?: string | null; line?: string | null; handicap?: string | null; n2?: string | null; odds_dec: number; suspended?: boolean };
export type Match = { id: string; home: string; away: string; league: string; kickoff_utc: string; in_play?: boolean; virtual?: boolean | null; quotes: Quote[] };
export const ORIGIN = "https://moviodds.com"; type Any = Kind | "tennis";
/** Klucz jest dziś nieobowiązkowy dla kursów; gdy jest w sekretach, wysyłamy go. */
export const headers = (env: { MOVIODDS_API_KEY?: string }): Record<string, string> => ({ accept: "application/json", ...(env.MOVIODDS_API_KEY ? { "x-api-key": env.MOVIODDS_API_KEY } : {}) });
const SPORT: Record<Any, string> = { football: "soccer", nba: "basketball", euroleague: "basketball", nhl: "ice_hockey", nfl: "american_football", tennis: "tennis" };
const LEAGUES: Record<string, [string, string]> = { "England Premier League": ["Anglia", "Premier League"], "England Championship": ["Anglia", "Championship"], "Scotland Premiership": ["Szkocja", "Premiership"], "Germany Bundesliga I": ["Niemcy", "Bundesliga"], "Italy Serie A": ["Włochy", "Serie A"], "Spain La Liga": ["Hiszpania", "LaLiga"], "France Ligue 1": ["Francja", "Ligue 1"],
  "Netherlands Eredivisie": ["Holandia", "Eredivisie"], "Belgium First Division A": ["Belgia", "First Division A"], "Portugal Primeira Liga": ["Portugalia", "Primeira Liga"], "Türkiye Super Lig": ["Turcja", "Super Lig"], "Greece Super League": ["Grecja", "Super League"], "Greece Super League 1": ["Grecja", "Super League"], "USA MLS": ["USA", "MLS"] };

export function matches(list: Match[], kind: Any): RawMatch[] {
  return list.flatMap((m): RawMatch[] => { if (m.in_play || m.virtual || !m.home || !m.away) return [];
    const [country, tournament] = kind === "football" ? LEAGUES[m.league] ?? ["", m.league] : ["", m.league]; return [{ id: String(m.id), country, tournament, start: m.kickoff_utc, home: m.home, away: m.away }]; });
}
/** Rynki po numerach bet365, stronę wskazuje nazwa dokładnie jak w meczu. Numery spoza listy widać tylko w podglądzie. */
export function markets(m: Match, kind: Any): RawMarket[] {
  const out = new Map<string, RawMarket>(), num = (v: unknown) => { const n = Number(v); return v == null || v === "" || !Number.isFinite(n) ? null : n; }, team = (v: unknown) => (v === m.home ? "1" : v === m.away ? "2" : null);
  const put = (name: string, label: string | null, q: Quote, line?: number) => { if (!label) return; const x = out.get(name) ?? { name, outcomes: [] }; out.set(name, x); x.outcomes.push({ labels: [label], odds: q.suspended ? null : q.odds_dec, ...(line === undefined ? {} : { line }) }); };
  for (const q of m.quotes) {
    const g = String(q.group_id), k = String(q.market_id), dir = q.side === "Over" ? "Powyżej" : q.side === "Under" ? "Poniżej" : null, line = num(q.handicap) ?? num(q.line), sum = dir && line !== null ? `${dir} ${Math.abs(line)}` : null, hcp = team(q.side) && line !== null ? `${q.side} (${signed(line)})` : null;
    if (kind === "football" && g === "40") put("Wynik meczu", q.n2 === "X" || q.n2 === "1" || q.n2 === "2" ? q.n2 : null, q);
    else if (kind === "football" && g === "981" && line !== null) put("Liczba goli", sum, q, line);
    else if (kind === "football" && g === "10150") put("Obie drużyny strzelą", q.label === "Yes" ? "Tak" : q.label === "No" ? "Nie" : null, q);
    else if (kind === "nba" && k === "960") put(US.nba.winner, team(q.side), q);
    else if (kind === "nba" && k === "1453") put(US.nba.handicap, hcp, q);
    else if (kind === "nba" && k === "1454") put(US.nba.total, sum, q);
    else if (kind === "nfl" && g === "1441" && k === "936") put(US.nfl.winner, team(q.side), q);
    else if (kind === "nfl" && g === "1441" && k === "1441") put(US.nfl.handicap, hcp, q);
    else if (kind === "nfl" && g === "1441" && k === "1442") put(US.nfl.total, sum, q);
    else if (kind === "nhl" && k === "973") put(US.nhl.winner, team(q.side), q);
    else if (kind === "nhl" && g === "972" && k === "972") put(US.nhl.handicap, hcp, q);
    else if (kind === "nhl" && k === "1530") put(US.nhl.total, sum, q);
    else if (kind === "tennis" && g === "83") put(TENNIS.winner, team(q.label), q);
    else if (kind === "tennis" && g === "130107" && line !== null) put(TENNIS.games, dir, q, line);
    else put(unknown(`${g}/${k}`), [q.side, q.label, q.line, q.handicap, q.n2].filter(Boolean).join(" ") || "?", q);
  }
  return [...out.values()];
}
export function bet365(get: Get, base: Pick<Book["football"], "provider" | "role">): Book {
  const load = remember(async (sport) => { const d = JSON.parse(await get("/odds?sport=" + sport)) as { matches?: Match[] }; if (!Array.isArray(d.matches)) throw new Error("bet365_de: nieznana odpowiedź"); return new Map(d.matches.map((m) => [String(m.id), m])); });
  const make = (kind: Any) => ({ ...base,
    async discover() { const m = matches([...(await load(SPORT[kind])).values()], kind); return { matches: kind === "football" ? m.filter((x) => x.country) : kind === "tennis" ? m : m.filter((x) => isLeague(x.tournament, kind)), seen: [...new Set(m.map((x) => x.tournament))].slice(0, 80) }; },
    async markets(list: Array<{ id: string }>) { const l = await load(SPORT[kind]); return new Map(list.map((x) => { const m = l.get(x.id); return [x.id, m ? markets(m, kind) : new Error("not_in_offer")] as const; })); } });
  return { football: make("football"), us: (l: League) => make(l), tennis: make("tennis") };
}
