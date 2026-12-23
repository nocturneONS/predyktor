import type { RawMatch } from "../shared/football";
import { isNba } from "../shared/nba";
import { oneByOne } from "../shared/football-routes";
import type { NbaAdapter } from "../shared/nba-routes";
import { rawMarkets, sides } from "./football";
type Row = Record<string, any>;
const PATH = "/offer/structure/api/v1_0/";
export function efortunaNba(get: (path: string, stage: string) => Promise<any>, markets: (id: string) => Promise<Row[]>): NbaAdapter {
  return { provider: "efortuna", role: "predyktor_efortuna_ingest",
    async discover() {
      const matches: RawMatch[] = []; const seen: string[] = [];
      for (const c of "123456789abcdefghijklmnopqrstuvwyz") {
        const id = "ufo:sprt:0" + c; let all: Row[] = [];
        try { all = (await get(PATH + `sport/${id}/tournaments?categories=true&timeFilter=all`, "probe")).tournaments ?? []; } catch { continue; }
        seen.push(id + " " + all.length + ": " + all.slice(0, 4).map((t) => t.name).join(", "));
        for (const t of all.filter((x) => isNba("", x.name))) {
          seen.push("NBA -> " + id + " " + JSON.stringify(t).slice(0, 400));
          for (const f of (await get(`${PATH}tournament/${t.id}/matches?timeFilter=all`, "nba_matches")).fixtures ?? []) {
            const p = sides(f); seen.push([f.name, f.kind, f.status, f.startDatetime].join(" | "));
            if (p && f.kind === "PREMATCH") matches.push({ id: String(f.id), country: "", tournament: String(t.name), start: f.startDatetime, home: p[0], away: p[1] });
          }
        }
        if (matches.length) break;
      }
      return { matches, seen };
    },
    markets: (list) => oneByOne(list as any, async (m) => rawMarkets(await markets(m.id))) };
}
