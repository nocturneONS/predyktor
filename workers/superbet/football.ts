// Superbet: katalog lig, lista meczów i szczegóły meczu z tego samego interfejsu co tenis.
import { HORIZON_MS, leagueCode, type RawMarket, type RawMatch } from "../shared/football";
import { oneByOne, type FootballAdapter } from "../shared/football-routes";
import { parseDetailedEvent, parseEventList, parseMarkets, sortTournamentIds, wholeHourIso, type Row } from "./normalization";

const local = (o: Row | undefined): string => String(o?.["pl-PL"] ?? o?.["en-GB"] ?? Object.values(o ?? {})[0] ?? "").trim();

export function catalogue(payload: unknown) {
  const rows = (payload as Row)?.data;
  if ((payload as Row)?.error || !Array.isArray(rows)) throw new Error("Superbet tournament catalog has an unexpected shape");
  return rows.flatMap((c: Row) => (c?.competitions ?? []).map((t: Row) => ({ id: String(t?.tournamentId ?? ""), category: String(c.categoryId), country: local(c.localNames), name: local(t?.localNames) }))) as Array<{ id: string; category: string; country: string; name: string }>;
}
export function eventToMatch(event: Row, tours: Map<string, { category: string; country: string; name: string }>): RawMatch | null {
  const f = event?.fixture; const t = tours.get(String(f?.tournament_id)); const names = String(f?.event_name ?? "").split("·").map((s) => s.trim()).filter(Boolean);
  if (!f || String(f.sport_id) !== "5" || !t || t.category !== String(f.category_id) || names.length !== 2) return null;
  return { id: String(event.event_id), country: t.country, tournament: t.name, start: f.utc_date, home: names[0], away: names[1] };
}
export function rawMarkets(event: Row): RawMarket[] {
  return parseMarkets(event, "football").map((m) => ({ name: m.name, line: m.specifiers.special_bet_value, outcomes: m.outcomes.map((o) => {
    const meta = o.raw?.metadata ?? {};
    return { labels: [meta.code, meta.name, meta.info, o.name], odds: o.odds, line: meta.specifiers?.total ?? meta.special_bet_value };
  }) }));
}
export function superbetFootball(get: (path: string, stage: string) => Promise<any>): FootballAdapter {
  return {
    provider: "superbet", role: "predyktor_superbet_ingest",
    async discover() {
      const all = catalogue(await get("/v2/pl-PL/sport/5/tournaments", "football_catalog"));
      const ours = all.filter((t) => /^\d+$/.test(t.id) && leagueCode(t.country, t.name)); const now = Date.now();
      const seen = all.filter((t) => leagueCode(t.country, "1. liga")).map((t) => t.country + ": " + t.name);
      if (!ours.length) return { matches: [], seen };
      const q = new URLSearchParams({ startDate: wholeHourIso(now, "floor"), endDate: wholeHourIso(now + HORIZON_MS, "ceil"), index: "active-prematch", sports: "5", tournaments: sortTournamentIds(ours.map((t) => t.id)).join(",") });
      const tours = new Map(ours.map((t) => [t.id, t]));
      return { matches: parseEventList(await get("/v3/pl-PL/events?" + q, "football_list")).map((e) => eventToMatch(e, tours)).filter((m) => m !== null), seen };
    },
    markets: (matches) => oneByOne(matches, async (m) => rawMarkets(parseDetailedEvent(await get(`/v3/pl-PL/events?events=${m.id}&includeOnly=fixture,markets`, "football_detail"), m.id))),
  };
}
