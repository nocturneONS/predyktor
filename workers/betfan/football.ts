// BETFAN: drzewo kategorii (kraj -> liga), mecze kraju i szczegóły meczu. Serwis szybko ogranicza ruch, stąd przerwy.
import { leagueCode, type RawMarket, type RawMatch } from "../shared/football";
import { oneByOne, type FootballAdapter } from "../shared/football-routes";

type Row = Record<string, any>;
const pause = (ms = 3000) => new Promise((r) => setTimeout(r, ms));
const label = (e: Row) => String(e.categoryName ?? e.tournamentName ?? e.leagueName ?? e.competitionName ?? "");
export const countries = (tree: Row): Array<{ id: number; name: string }> => ((tree?.data?.categories ?? []).find((c: Row) => Number(c.sportId) === 1 && Number(c.level) === 1)?.children ?? [])
  .filter((c: Row) => leagueCode(c.categoryName, "1. liga")).map((c: Row) => ({ id: Number(c.categoryId), name: String(c.categoryName) }));
export const rawMarkets = (event: Row): RawMarket[] => (event?.games ?? []).map((g: Row) => ({ name: String(g.gameName ?? g.name ?? ""), line: g.argument ?? null, outcomes: (g.outcomes ?? []).map((o: Row) => {
  const odds = Number(o.outcomeOdds); return { labels: [o.outcomeName], odds: Number.isFinite(odds) && odds >= 1.01 ? odds : null }; }) }));

export function betfanFootball(get: (path: string, stage: string) => Promise<any>, tools: { events: (p: any) => Row[]; names: (e: Row) => string[]; start: (e: Row) => Date | null; live: (e: Row) => boolean }): FootballAdapter {
  return {
    provider: "betfan", role: "predyktor_betfan_ingest",
    async discover() {
      const matches: RawMatch[] = []; const seen = new Set<string>();
      for (const c of countries(await get("/api/v1/market/categories", "football_categories"))) {
        await pause();
        for (const e of tools.events(await get(`/api/v1/market/categories/${c.id}/events`, "football_events:" + c.name))) {
          seen.add(c.name + ": " + label(e) + " (rynki na liście: " + (Array.isArray(e.games) ? e.games.length : "brak") + ")"); const n = tools.names(e);
          if (n.length === 2 && !tools.live(e)) matches.push({ id: String(e.eventId), country: c.name, tournament: label(e), start: tools.start(e), home: n[0], away: n[1] });
        }
      }
      return { matches, seen: [...seen] };
    },
    markets: (list) => oneByOne(list, async (m) => { await pause(); const event = (await get("/api/v1/market/events/" + m.id, "football_detail"))?.data?.event; if (!event) throw new Error("event_missing"); return rawMarkets(event); }),
  };
}
