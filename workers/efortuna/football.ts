// eFortuna: katalog turniejów (nazwy typu "1.Anglia"), mecze turnieju i rynki meczu.
import { leagueCode, type RawMarket, type RawMatch } from "../shared/football";
import { oneByOne, type FootballAdapter } from "../shared/football-routes";

type Row = Record<string, any>;
const PATH = "/offer/structure/api/v1_0/";
const name = (p: any) => typeof p === "string" ? p : String(p?.participantName ?? p?.name ?? p?.displayName ?? p?.title ?? "");
/** "1.Anglia" -> kraj Anglia, poziom w nazwie; "1.Turcja - K." i puchary odpadają same. */
export const country = (t: Row) => /^\s*\d\.\s*(\p{L}+)\s*$/u.exec(String(t.name ?? ""))?.[1] ?? "";
export const rawMarkets = (rows: Row[]): RawMarket[] => rows.map((m) => ({ name: String(m.name ?? ""), line: m.line ?? null, outcomes: (m.outcomes ?? []).map((o: Row) => {
  const odds = Number(o.odds); return { labels: [o.name, o.longName], odds: Number.isFinite(odds) && odds > 1 && !/suspend|hidden|closed/i.test(String(o.displayType ?? o.status ?? "")) ? odds : null }; }) }));

export function efortunaFootball(get: (path: string, stage: string) => Promise<any>, markets: (fixtureId: string) => Promise<Row[]>): FootballAdapter {
  return {
    provider: "efortuna", role: "predyktor_efortuna_ingest",
    async discover() {
      const all: Row[] = (await get(PATH + "sport/ufo:sprt:00/tournaments?categories=true&timeFilter=all", "football_catalogue")).tournaments ?? [];
      const matches: RawMatch[] = [];
      for (const t of all.filter((x) => country(x) && leagueCode(country(x), x.name))) {
        for (const f of (await get(`${PATH}tournament/${t.id}/matches?timeFilter=all`, "football_matches:" + t.name)).fixtures ?? []) {
          const p = f.participants ?? [];
          if (f.kind === "PREMATCH" && f.status === "ACTIVE" && p.length === 2) matches.push({ id: String(f.id), country: country(t), tournament: String(t.name), start: f.startDatetime, home: name(p[0]), away: name(p[1]) });
        }
      }
      return { matches, seen: all.map((t) => String(t.name)) };
    },
    markets: (list) => oneByOne(list, async (m) => rawMarkets(await markets(m.id))),
  };
}
