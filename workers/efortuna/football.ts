// eFortuna: katalog turniejów (nazwy typu "1.Anglia"), mecze turnieju i rynki meczu.
import { leagueCode, type RawMarket, type RawMatch } from "../shared/football";
import { oneByOne, type FootballAdapter } from "../shared/football-routes";

type Row = Record<string, any>;
const PATH = "/offer/structure/api/v1_0/";
const name = (p: any) => typeof p === "string" ? p : String(p?.participantName ?? p?.name ?? p?.displayName ?? p?.title ?? "");
/** "1.Anglia" -> kraj Anglia, poziom w nazwie; "1.Turcja - K." i puchary odpadają same. */
export const country = (t: Row) => /^\s*\d\.\s*(\p{L}+)\s*$/u.exec(String(t.name ?? ""))?.[1] ?? "";
/** Kolejność w participants bywa odwrotna, więc gospodarza ustala nazwa meczu "Gospodarz - Gość". Niejasne = pomijamy. */
export function sides(f: Row): [string, string] | null {
  const [a, b] = (f.participants ?? []).map(name); const title = String(f.name ?? "").trim();
  if (!a || !b || a === b) return null;
  if (title.startsWith(a) && title.endsWith(b)) return [a, b];
  if (title.startsWith(b) && title.endsWith(a)) return [b, a];
  return null;
}
/** "Mecz: liczba goli 2.5" -> "liczba goli" (linia jest też w nazwach wyników). */
const market = (v: unknown) => String(v ?? "").replace(/^Mecz:\s*/i, "").replace(/\s+\d+(?:[.,]\d+)?$/, "");
export const rawMarkets = (rows: Row[]): RawMarket[] => rows.map((m) => ({ name: market(m.name), line: m.line ?? null, outcomes: (m.outcomes ?? []).map((o: Row) => {
  const odds = Number(o.odds); return { labels: [o.name, o.longName], odds: Number.isFinite(odds) && odds > 1 && !/suspend|hidden|closed/i.test(String(o.displayType ?? o.status ?? "")) ? odds : null }; }) }));

export function efortunaFootball(get: (path: string, stage: string) => Promise<any>, markets: (fixtureId: string) => Promise<Row[]>): FootballAdapter {
  return {
    provider: "efortuna", role: "predyktor_efortuna_ingest",
    async discover() {
      const all: Row[] = (await get(PATH + "sport/ufo:sprt:00/tournaments?categories=true&timeFilter=all", "football_catalogue")).tournaments ?? [];
      const matches: RawMatch[] = [];
      for (const t of all.filter((x) => (country(x) && leagueCode(country(x), x.name)) || leagueCode("", x.name) === "MLS")) {
        for (const f of (await get(`${PATH}tournament/${t.id}/matches?timeFilter=all`, "football_matches:" + t.name)).fixtures ?? []) {
          const p = f.participants?.length === 2 ? sides(f) : null;
          if (p && f.kind === "PREMATCH" && f.status === "ACTIVE") matches.push({ id: String(f.id), country: country(t), tournament: String(t.name), start: f.startDatetime, home: p[0], away: p[1] });
          else if (f.kind === "PREMATCH") console.warn(JSON.stringify({ event: "efortuna_football_fixture_skipped", name: f.name, participants: (f.participants ?? []).map(name), status: f.status }));
        }
      }
      return { matches, seen: all.map((t) => String(t.name)) };
    },
    markets: (list) => oneByOne(list, async (m) => rawMarkets(await markets(m.id))),
  };
}
