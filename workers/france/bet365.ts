// bet365 (25.12.2026): własnych stron bet365 nie czytamy; kursy daje MoviOdds (klucz właściciela). Jedno zapytanie = cała oferta sportu.
// Porównanie z bet365.fr z pliku właściciela (NBA, 25.12., ta sama minuta): kursy identyczne.
import type { FootballAdapter } from "../shared/football-routes";
import type { RawMarket, RawMatch } from "../shared/football";
import type { League } from "../shared/nba";
import type { NbaAdapter } from "../shared/nba-routes";
import { TENNIS } from "../shared/tennis-book";
import type { TennisAdapter } from "../shared/tennis-routes";
import { base, polite } from "./http";

type Quote = { group_id: string; market_id: string; label?: string | null; side?: string | null; line?: string | null; handicap?: string | null; n2?: string | null; odds_dec: number; suspended?: boolean };
export type MoviMatch = { id: string; home: string; away: string; league: string; kickoff_utc: string; in_play?: boolean; virtual?: boolean | null; quotes: Quote[] };
export type Kind = "football" | "tennis" | League;
const SPORT: Record<Kind, string> = { football: "soccer", nba: "basketball", nhl: "ice_hockey", tennis: "tennis" };
const LEAGUES: Record<string, [string, string]> = { "England Premier League": ["Anglia", "Premier League"], "England Championship": ["Anglia", "Championship"], "Scotland Premiership": ["Szkocja", "Premiership"], "Germany Bundesliga I": ["Niemcy", "Bundesliga"], "Italy Serie A": ["Włochy", "Serie A"], "Spain La Liga": ["Hiszpania", "LaLiga"], "France Ligue 1": ["Francja", "Ligue 1"],
  "Netherlands Eredivisie": ["Holandia", "Eredivisie"], "Belgium First Division A": ["Belgia", "First Division A"], "Portugal Primeira Liga": ["Portugalia", "Primeira Liga"], "Türkiye Super Lig": ["Turcja", "Super Lig"], "Greece Super League": ["Grecja", "Super League"], "Greece Super League 1": ["Grecja", "Super League"] };

export function moviMatches(list: MoviMatch[], kind: Kind): RawMatch[] {
  return list.flatMap((m): RawMatch[] => {
    if (m.in_play || m.virtual || !m.home || !m.away) return [];
    const [country, tournament] = kind === "football" ? LEAGUES[m.league] ?? ["", m.league] : ["", m.league];
    return [{ id: String(m.id), country, tournament, start: m.kickoff_utc, home: m.home, away: m.away }];
  });
}
/** Rynki po numerach grup bet365; stronę wskazuje nazwa drużyny lub gracza dokładnie jak w meczu. */
export function moviMarkets(m: MoviMatch, kind: Kind): RawMarket[] {
  const out = new Map<string, RawMarket>(), put = (name: string, label: string | null, q: Quote, line?: number) => { if (!label) return; const x = out.get(name) ?? { name, outcomes: [] }; out.set(name, x); x.outcomes.push({ labels: [label], odds: q.suspended ? null : q.odds_dec, ...(line === undefined ? {} : { line }) }); };
  const team = (v: unknown) => (v === m.home ? "1" : v === m.away ? "2" : null), num = (v: unknown) => { const n = Number(v); return v == null || v === "" || !Number.isFinite(n) ? null : n; };
  for (const q of m.quotes) {
    const g = String(q.group_id), k = String(q.market_id), dir = q.side === "Over" ? "Powyżej" : q.side === "Under" ? "Poniżej" : null, line = num(q.handicap) ?? num(q.line), sum = dir && line !== null ? `${dir} ${Math.abs(line)}` : null;
    const hcp = team(q.side) && line !== null ? `${q.side} (${line > 0 ? "+" : ""}${line})` : null;
    if (kind === "football") { if (g === "40") put("Wynik meczu", q.n2 === "X" ? "X" : q.n2 === "1" || q.n2 === "2" ? q.n2 : null, q); else if (g === "981" && line !== null) put("Liczba goli", sum, q, line); else if (g === "10150") put("Obie drużyny strzelą", q.label === "Yes" ? "Tak" : q.label === "No" ? "Nie" : null, q); }
    else if (kind === "nba") { if (k === "960") put("Zwycięzca meczu z dogrywką", team(q.side), q); else if (k === "1453") put("Handicap z dogrywką", hcp, q); else if (k === "1454") put("Liczba punktów z dogrywką", sum, q); }
    else if (kind === "nhl") { if (k === "973") put("Zwycięzca meczu", team(q.side), q); else if (g === "972" && k === "972") put("Handicap (z dogrywką)", hcp, q); else if (k === "1530") put("Liczba goli (z dogrywką)", sum, q); }
    else if (g === "83") put(TENNIS.winner, team(q.label), q); else if (g === "130107" && line !== null) put(TENNIS.games, dir, q, line);
  }
  return [...out.values()];
}

export function bet365(key: string | undefined) {
  const get = polite("bet365_fr"), cache = new Map<Kind, { at: number; list: Promise<MoviMatch[]> }>();
  const load = (kind: Kind) => {
    const c = cache.get(kind); if (c && Date.now() - c.at < 300_000) return c.list; if (!key) return Promise.reject(new Error("bet365_fr: brak klucza MoviOdds"));
    const list = get("https://moviodds.com/odds?sport=" + SPORT[kind], { "x-api-key": key, accept: "application/json" }).then((t) => { const d = JSON.parse(t) as { matches?: MoviMatch[] }; if (!Array.isArray(d.matches)) throw new Error("bet365_fr: nieznana odpowiedź"); return d.matches; });
    cache.set(kind, { at: Date.now(), list }); list.catch(() => cache.delete(kind)); return list;
  };
  const discover = async (kind: Kind) => { const matches = moviMatches(await load(kind), kind); return { matches, seen: [...new Set(matches.map((m) => m.tournament))].slice(0, 80) }; };
  const markets = async (kind: Kind, ids: string[]) => { const list = await load(kind); return new Map(ids.map((id) => { const m = list.find((x) => String(x.id) === id); return [id, m ? moviMarkets(m, kind) : new Error("not_in_offer")] as const; })); };
  return {
    football: { ...base("bet365_fr"), discover: () => discover("football"), markets: (l) => markets("football", l.map((m) => m.id)) } as FootballAdapter,
    us: (league: League): NbaAdapter => ({ ...base("bet365_fr"), discover: () => discover(league), markets: (l) => markets(league, l.map((m) => m.id)) }),
    tennis: { ...base("bet365_fr"), discover: () => discover("tennis"), markets: (l) => markets("tennis", l.map((m) => m.id)) } as TennisAdapter,
  };
}
