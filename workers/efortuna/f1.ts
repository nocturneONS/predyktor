// eFortuna: Formuła 1 to sport 2a. Wydarzenia bez dwóch stron.
import { clip, type F1Adapter } from "../shared/f1-routes";
import type { RawF1Event } from "../shared/f1";
import { oneByOne } from "../shared/football-routes";
import { rawMarkets } from "./football";
type Row = Record<string, any>;
const PATH = "/offer/structure/api/v1_0/";
export function efortunaF1(get: (path: string, stage: string) => Promise<any>, markets: (fixtureId: string) => Promise<Row[]>): F1Adapter {
  const tours = async (sport = "2a"): Promise<Row[]> => (await get(PATH + `sport/ufo:sprt:${sport}/tournaments?categories=true&timeFilter=all`, "f1_catalogue")).tournaments ?? [];
  return {
    provider: "efortuna", role: "predyktor_efortuna_ingest",
    async discover() {
      const all = await tours(), events: RawF1Event[] = [];
      for (const t of all.slice(0, 20)) { const p = await get(`${PATH}tournament/${t.id}/matches?timeFilter=all`, "f1_matches");
        for (const f of [...(p.fixtures ?? []), ...(p.outrights ?? [])] as Row[]) if (/PREMATCH|OUTRIGHT|ANTEPOST/.test(String(f.kind ?? "PREMATCH")) && String(f.status ?? "ACTIVE") === "ACTIVE") events.push({ id: String(f.id), text: t.name + " / " + (f.name ?? ""), name: [t.name, f.name].filter(Boolean).join(" "), start: f.startDatetime }); }
      return { events, seen: all.map((t) => String(t.name)) };
    },
    markets: (list) => oneByOne(list, async (e) => rawMarkets(await markets(e.id))),
    async probe(q) {
      const all = await tours(/^[0-9a-z]{2}$/.test(q.get("sport") ?? "") ? q.get("sport")! : "2a"), out: Row = { tournaments: all.map((t) => clip(t, 500)) };
      for (const t of all.slice(0, 2)) for (const path of [`tournament/${t.id}/matches?timeFilter=all`, `tournament/${t.id}/outrights?timeFilter=all`, `tournament/${t.id}/outrights`, `tournament/${t.id}`, `tournament/${t.id}/antepost`]) { try { out[path] = clip(await get(PATH + path, "f1_probe"), 1500); } catch (e) { out[path] = clip(e instanceof Error ? e.message : String(e), 200); } }
      return out;
    },
  };
}
