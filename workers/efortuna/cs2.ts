// eFortuna: "Esport Counter Strike" to osobna dyscyplina 02.
import type { RawMatch } from "../shared/football";
import { oneByOne } from "../shared/football-routes";
import { isCs2 } from "../shared/cs2";
import { tryEach, type Cs2Adapter } from "../shared/cs2-routes";
import { rawMarkets, sides } from "./football";

type Row = Record<string, any>;
const SPORT = "02";
const PATH = "/offer/structure/api/v1_0/";
export function efortunaCs2(get: (path: string, stage: string) => Promise<any>, markets: (fixtureId: string) => Promise<Row[]>): Cs2Adapter {
  return {
    provider: "efortuna", role: "predyktor_efortuna_ingest",
    async discover() {
      const all: Row[] = (await get(PATH + `sport/ufo:sprt:${SPORT}/tournaments?categories=true&timeFilter=all`, "cs2_catalogue")).tournaments ?? []; const matches: RawMatch[] = [];
      for (const t of all) for (const f of (await get(`${PATH}tournament/${t.id}/matches?timeFilter=all`, "cs2_matches")).fixtures ?? []) {
        const p = f.participants?.length === 2 ? sides(f) : null;
        if (p && f.kind === "PREMATCH" && f.status === "ACTIVE") matches.push({ id: String(f.id), country: "CS2", tournament: String(t.name), start: f.startDatetime, home: p[0], away: p[1] });
      }
      return { matches, seen: all.map((t) => String(t.name)) };
    },
    probe: () => tryEach([["dyscypliny", async () => { const p = await get(PATH + "sports?timeFilter=all", "cs2_probe"); return (Array.isArray(p) ? p : p.sports ?? []).map((s: Row) => `${s.id}=${s.name}`); }]]),
    markets: (list) => oneByOne(list, async (m) => rawMarkets(await markets(m.id))),
  };
}
