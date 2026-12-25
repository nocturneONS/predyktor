// Winamax.fr (25.12.2026): publiczne strony ofert mają cały stan w HTML (PRELOADED_STATE). robots.txt pozwala na /paris-sportifs/.
import type { RawMarket, RawMatch } from "../shared/football";

type Dict<T> = Record<string, T | undefined>;
type Bet = { betId: number; matchId: number; marketId: number; specialBetValue?: string | null; outcomes: number[]; available: boolean; betTitle: string };
export type WinamaxState = {
  matches: Dict<{ matchId: number; sportId: number; categoryId: number; tournamentId: number; competitor1Id?: number | null; competitor1Name?: string | null; competitor2Name?: string | null; status: string; matchStart: number }>;
  bets: Dict<Bet>; outcomes: Dict<{ label: string; code: string; available: boolean }>; odds: Dict<number>;
  categories?: Dict<{ categoryName: string }>; tournaments?: Dict<{ tournamentName: string }>;
};

/** Wycina obiekt JSON po nazwie zmiennej, licząc nawiasy poza tekstami. */
export function readState(html: string): WinamaxState {
  const at = html.search(/\bPRELOADED_STATE\s*=\s*\{/); if (at < 0) throw new Error("winamax_fr: brak stanu w stronie");
  const from = html.indexOf("{", at); let depth = 0, text = false;
  for (let i = from; i < html.length; i++) {
    const c = html[i];
    if (text) { if (c === "\\") i++; else if (c === '"') text = false; continue; }
    if (c === '"') text = true; else if (c === "{") depth++; else if (c === "}" && --depth === 0) {
      const s = JSON.parse(html.slice(from, i + 1)) as WinamaxState;
      if (![s.matches, s.bets, s.outcomes, s.odds].every((v) => v && typeof v === "object")) throw new Error("winamax_fr: niepełny stan strony");
      return s;
    }
  }
  throw new Error("winamax_fr: ucięty stan strony");
}

const COUNTRY: Record<string, string> = { Angleterre: "Anglia", "Écosse": "Szkocja", Allemagne: "Niemcy", Italie: "Włochy", Espagne: "Hiszpania", France: "Francja", "Pays-Bas": "Holandia", Belgique: "Belgia", Portugal: "Portugalia", Turquie: "Turcja", "Grèce": "Grecja", "États-Unis": "USA" };
export function toMatches(s: WinamaxState, sportId: number): RawMatch[] {
  return Object.values(s.matches).flatMap((m): RawMatch[] => {
    if (!m || m.sportId !== sportId || m.status !== "PREMATCH" || !m.competitor1Name || !m.competitor2Name) return []; // bez drużyn = zakład długoterminowy
    // „Ligue 1 McDonald's®”: nazwa sponsora po właściwej nazwie ligi.
    const league = String(s.tournaments?.[m.tournamentId]?.tournamentName ?? "").replace(/^(Ligue \d) .*®$/, "$1"), land = String(s.categories?.[m.categoryId]?.categoryName ?? "");
    return [{ id: String(m.matchId), country: COUNTRY[land] ?? land, tournament: league, start: m.matchStart, home: m.competitor1Name, away: m.competitor2Name }];
  });
}

const SIDE: Record<string, string> = { over: "Powyżej", under: "Poniżej" };
const special = (b: Bet, key: string) => { const v = new RegExp(`(?:^|\\|)${key}=([+-]?\\d+(?:\\.\\d+)?)(?:\\||$)`).exec(String(b.specialBetValue ?? ""))?.[1]; return v === undefined ? null : Number(v); };
/** Rynek poznajemy po numerze i kodzie wyniku, nie po nazwie. Nieznane przechodzą z dopiskiem „fr:”, żeby były widoczne w podglądzie i nigdy w zapisie. */
export function toRawMarkets(s: WinamaxState, matchId: string, sport: "football" | "nba" | "nhl"): RawMarket[] {
  return Object.values(s.bets).flatMap((b): RawMarket[] => {
    if (!b || String(b.matchId) !== matchId) return [];
    const outs = b.outcomes.map((id) => ({ ...(s.outcomes[id] ?? { label: "", code: "", available: false }), odds: s.odds[id] ?? null }));
    const odds = (o: { available: boolean; odds: number | null }) => (b.available && o.available ? o.odds : null);
    const total = special(b, "total");
    if (sport === "football" && b.marketId === 1) return [{ name: "Wynik meczu", outcomes: outs.map((o) => ({ labels: [o.code === "x" ? "X" : o.code], odds: odds(o) })) }];
    if (sport === "football" && b.marketId === 18 && total !== null) return [{ name: "Liczba goli", line: total, outcomes: outs.flatMap((o) => (SIDE[o.code] ? [{ labels: [`${SIDE[o.code]} ${total}`], line: total, odds: odds(o) }] : [])) }];
    if (sport === "football" && b.marketId === 29) return [{ name: "Obie drużyny strzelą", outcomes: outs.map((o) => ({ labels: [o.code === "74" ? "Tak" : o.code === "76" ? "Nie" : ""], odds: odds(o) })) }];
    return [{ name: `fr: ${b.marketId} ${b.betTitle}${b.specialBetValue ? " [" + b.specialBetValue + "]" : ""}`, outcomes: outs.map((o) => ({ labels: [`${o.label} {${o.code}}`], odds: odds(o) })) }];
  });
}
