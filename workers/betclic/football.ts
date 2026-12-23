// Betclic: lista meczów całej piłki (posortowana po godzinie) i kategorie rynków meczu.
import { HORIZON_MS, readPrices, type RawMarket, type RawMatch } from "../shared/football";
import { oneByOne, type FootballAdapter } from "../shared/football-routes";
import type { BetclicMarket, BetclicMatch } from "./normalization";

/** Najwyższa liga angielska jest podpisana bez kraju, więc rozpoznajemy ją po numerze rozgrywek. */
const NAMED: Record<string, string> = { "3": "Anglia Premier League" };
export const competition = (m: Pick<BetclicMatch, "competitionId" | "competitionName">) => NAMED[String(m.competitionId)] ?? String(m.competitionName ?? "");
export const rawMarkets = (rows: BetclicMarket[]): RawMarket[] => rows.map((m) => ({ name: m.name, outcomes: m.outcomes.map((o) => ({ labels: [o.name], odds: o.odds })) }));
const CODES = [null, "ca_ftb_goa", "ca_ftb_rslt"];
const MAX_PAGES = 45;

export function betclicFootball(page: (offset: number) => Promise<{ matches: BetclicMatch[]; rawCount: number }>, pageSize: number, detail: (id: string, code: string | null) => Promise<BetclicMarket[]>): FootballAdapter {
  return {
    provider: "betclic", role: "predyktor_betclic_ingest",
    async discover() {
      const matches = new Map<string, RawMatch>(); const seen = new Set<string>(); const end = Date.now() + HORIZON_MS;
      for (let i = 0; i < MAX_PAGES; i++) {
        const p = await page(i * pageSize);
        for (const m of p.matches) { seen.add(m.competitionId + " " + m.competitionName); matches.set(m.id, { id: m.id, country: "", tournament: competition(m), start: m.startDatetime, home: m.home, away: m.away }); }
        if (p.rawCount < pageSize || (p.matches.length && p.matches.every((m) => Date.parse(m.startDatetime) > end))) break;
      }
      return { matches: [...matches.values()], seen: [...seen].filter((s) => /^3 |anglia|szkocja|niemcy|w[lł]ochy|hiszpania|francja|holandia|belgia|portugalia|turcja|grecja/i.test(s)) };
    },
    markets: (list) => oneByOne(list, async (m) => {
      const all: RawMarket[] = [];
      for (const code of CODES) { all.push(...rawMarkets(await detail(m.id, code))); if (readPrices(all, m).prices.filter((p) => p.price !== null).length === 7) break; }
      return all;
    }),
  };
}
