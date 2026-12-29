// BETFAN: w drzewie kategorii NBA leży pod Koszykówka -> USA; liga jest wpisana przy meczu. Te same przerwy co w piłce.
import { norm, type RawMatch } from "../shared/football";
import { oneByOne } from "../shared/football-routes";
import { isLeague, type League } from "../shared/nba";
import type { NbaAdapter } from "../shared/nba-routes";
import { rawMarkets } from "./football";

type Row = Record<string, any>;
const pause = (ms = 3000) => new Promise((r) => setTimeout(r, ms));
const SPORT: Record<League, number> = { nba: 2, nhl: 4, nfl: 16, euroleague: 2 };
const EURO = ["euroliga", "euroleague", "europa", "puchary europejskie", "rozgrywki europejskie", "miedzynarodowe", "rozgrywki miedzynarodowe", "swiat"];
export const usa = (tree: Row, league: League = "nba"): Row | undefined => (tree?.data?.categories ?? []).find((c: Row) => Number(c.sportId) === SPORT[league] && Number(c.level) === 1)?.children?.find((c: Row) => (league === "euroleague" ? EURO : ["usa", league]).includes(norm(c.categoryName)));
/** Koszykówka, pierwszy poziom: nazwy kategorii do sprawdzenia, gdy naszej nie ma. */
const siblings = (tree: Row, league: League): string[] => ((tree?.data?.categories ?? []).find((c: Row) => Number(c.sportId) === SPORT[league] && Number(c.level) === 1)?.children ?? []).map((c: Row) => String(c.categoryName)).slice(0, 60);
const label = (e: Row) => String(e.categoryName ?? e.tournamentName ?? e.leagueName ?? e.competitionName ?? "");
export function betfanNba(get: (path: string, stage: string) => Promise<any>, tools: { events: (p: any) => Row[]; names: (e: Row) => string[]; start: (e: Row) => Date | null; live: (e: Row) => boolean }, league: League): NbaAdapter {
  return {
    provider: "betfan", role: "predyktor_betfan_ingest",
    async discover() {
      const matches: RawMatch[] = []; const seen = new Set<string>(); const tree = await get("/api/v1/market/categories", "nba_categories"), c = usa(tree, league); if (!c) return { matches, seen: siblings(tree, league) };
      await pause();
      for (const e of tools.events(await get(`/api/v1/market/categories/${c.categoryId}/events`, "nba_events"))) {
        const n = tools.names(e); seen.add(label(e)); if (n.length === 2 && !tools.live(e) && isLeague(label(e), league)) matches.push({ id: String(e.eventId), country: "USA", tournament: label(e), start: tools.start(e), home: n[0]!, away: n[1]! });
      }
      return { matches, seen: [...seen] };
    },
    markets: (list) => oneByOne(list, async (m) => { await pause(); const event = (await get("/api/v1/market/events/" + m.id, "nba_detail"))?.data?.event; if (!event) throw new Error("event_missing"); return rawMarkets(event); }),
  };
}
