// eFortuna: CS2 to osobna dyscyplina albo turnieje w e-sporcie.
import type { RawMatch } from "../shared/football";
import { oneByOne } from "../shared/football-routes";
import { isCs2 } from "../shared/cs2";
import { tryEach, type Cs2Adapter } from "../shared/cs2-routes";
import { rawMarkets, sides } from "./football";

type Row = Record<string, any>;
const SPORT = "";
const PATH = "/offer/structure/api/v1_0/";
export function efortunaCs2(get: (path: string, stage: string) => Promise<any>, markets: (fixtureId: string) => Promise<Row[]>): Cs2Adapter {
  const names = async (code: string) => { const p = await get(PATH + `sport/ufo:sprt:${code}/tournaments?categories=true&timeFilter=all`, "cs2_catalogue"); return (p.tournaments ?? []).slice(0, 6).map((t: Row) => t.name).join(" | ") || Object.keys(p).join(","); };
  return {
    provider: "efortuna", role: "predyktor_efortuna_ingest",
    async discover() {
      if (!SPORT) return { matches: [], seen: ["brak kodu dyscypliny"] };
      const all: Row[] = (await get(PATH + `sport/ufo:sprt:${SPORT}/tournaments?categories=true&timeFilter=all`, "cs2_catalogue")).tournaments ?? []; const matches: RawMatch[] = [];
      for (const t of all) for (const f of (await get(`${PATH}tournament/${t.id}/matches?timeFilter=all`, "cs2_matches")).fixtures ?? []) {
        const p = f.participants?.length === 2 ? sides(f) : null;
        if (p && f.kind === "PREMATCH" && f.status === "ACTIVE") matches.push({ id: String(f.id), country: "CS2", tournament: String(t.name), start: f.startDatetime, home: p[0], away: p[1] });
      }
      return { matches, seen: all.map((t) => String(t.name)) };
    },
    probe: async () => ({
      ...(await tryEach(["sports?timeFilter=all", "sports", "sport?timeFilter=all"].map((x) => [x, async () => { const p = await get(PATH + x, "cs2_probe"); const rows: Row[] = Array.isArray(p) ? p : p.sports ?? p.items ?? []; return rows.length ? rows.map((s) => `${s.id}=${s.name}`).join(" | ") : JSON.stringify(p).slice(0, 600); }] as const).map((x) => [x[0], x[1]]))),
      ...(await tryEach([..."0123456789abcdefghijklmnopqrstuvwxyz"].flatMap((c) => ["0" + c, "1" + c]).filter((c) => c !== "00").map((c) => [c, () => names(c)]))),
    }),
    markets: (list) => oneByOne(list, async (m) => rawMarkets(await markets(m.id))),
  };
}
