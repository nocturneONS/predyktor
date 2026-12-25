// Betclic: lista meczów całej piłki (posortowana po godzinie) i kategorie rynków meczu.
import { HORIZON_MS, norm, readPrices, type RawMarket, type RawMatch } from "../shared/football";
import { oneByOne, type FootballAdapter } from "../shared/football-routes";
import type { BetclicMarket, BetclicMatch } from "./normalization";

/** Najsłynniejsze ligi bywają podpisane bez kraju ("Premier League"), więc kraj bierzemy z numeru rozgrywek; nazwę i tak sprawdza leagueCode. */
const LAND: Record<string, string> = { "3": "Anglia", "4": "Francja", "5": "Niemcy", "6": "Włochy", "7": "Hiszpania" };
export function competition(m: Pick<BetclicMatch, "competitionId" | "competitionName">): string {
  // Liga portugalska pod nazwą sponsora („Liga Betclic”), bez kraju.
  if (String(m.competitionId) === "32" && norm(String(m.competitionName ?? "")) === "liga betclic") return "Portugalia Liga Portugal";
  const name = String(m.competitionName ?? ""); const land = LAND[String(m.competitionId)];
  return land && !norm(name).startsWith(norm(land)) ? land + " " + name : name;
}
/** Wersja francuska: osobny dostawca i francuskie nazwy przełożone na te, które zna wspólny odczyt. */
export type FrenchBetclic = { base: { provider: string; role: FootballAdapter["role"] }; league: (m: BetclicMatch) => string; markets: (rows: RawMarket[]) => RawMarket[] };
export const rawMarkets = (rows: BetclicMarket[]): RawMarket[] => rows.map((m) => ({ name: m.name, outcomes: m.outcomes.map((o) => ({ labels: [o.name], odds: o.odds })) }));
const CODES = [null, "ca_ftb_goa", "ca_ftb_rslt"];
const MAX_PAGES = 45;

export function betclicFootball(page: (offset: number) => Promise<{ matches: BetclicMatch[]; rawCount: number }>, pageSize: number, detail: (id: string, code: string | null) => Promise<BetclicMarket[]>, fr?: FrenchBetclic): FootballAdapter {
  return {
    ...(fr?.base ?? { provider: "betclic", role: "predyktor_betclic_ingest" as const }),
    async discover() {
      const matches = new Map<string, RawMatch>(); const seen = new Set<string>(); const end = Date.now() + HORIZON_MS;
      for (let i = 0; i < MAX_PAGES; i++) {
        const p = await page(i * pageSize); const before = matches.size;
        for (const m of p.matches) { seen.add(m.competitionId + " " + m.competitionName); matches.set(m.id, { id: m.id, country: "", tournament: fr ? fr.league(m) : competition(m), start: m.startDatetime, home: m.home, away: m.away }); }
        if (matches.size === before || p.rawCount < pageSize || (p.matches.length && p.matches.every((m) => Date.parse(m.startDatetime) > end))) break;
      }
      return { matches: [...matches.values()], seen: fr ? [...seen] : ["ostatni mecz listy: " + [...matches.values()].map((m) => String(m.start)).sort().pop(), ...[...seen].filter((s) => /betclic|^3 |anglia|szkocja|niemcy|w[lł]ochy|hiszpania|francja|holandia|belgia|portugalia|turcja|grecja/i.test(s))] };
    },
    markets: (list) => oneByOne(list, async (m) => {
      const all: RawMarket[] = [];
      for (const code of CODES) { { const rows = rawMarkets(await detail(m.id, code)); all.push(...(fr ? fr.markets(rows) : rows)); } if (readPrices(all, m).prices.filter((p) => p.price !== null).length === 7) break; }
      return all;
    }),
  };
}
