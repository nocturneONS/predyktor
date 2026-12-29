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
      // Turniej ma cechę RACES: wydarzenia są pod /races, a nazwa bywa tylko w adresie („ms-kierowcow-2027-x”).
      for (const t of all.slice(0, 20)) for (const f of ((await get(`${PATH}tournament/${t.id}/races?timeFilter=all`, "f1_races")).fixtures ?? []) as Row[]) {
        const name = String(f.name || String(f.seoName ?? "").replace(/-x$/, "").replace(/-/g, " ")).trim();
        if (f.kind === "PREMATCH" && f.status === "ACTIVE") events.push({ id: String(f.id), text: t.name + " / " + name, name: name || String(t.name), start: f.startDatetime });
      }
      return { events, seen: all.map((t) => String(t.name)) };
    },
    markets: (list) => oneByOne(list, async (e) => rawMarkets(await markets(e.id))),
    async probe(q) {
      if (/^ufo:race:[\w-]+$/.test(q.get("id") ?? "")) return (await markets(q.get("id")!)).slice(0, 40).map((m) => clip(m, 900));
      const all = await tours(/^[0-9a-z]{2}$/.test(q.get("sport") ?? "") ? q.get("sport")! : "2a"), out: Row = { tournaments: all.map((t) => clip(t, 500)) };
      for (const t of all.slice(0, 2)) for (const path of (q.get("kinds") ?? "races").split(",").filter((k) => /^[a-z-]{3,24}$/i.test(k)).slice(0, 12).map((k) => `tournament/${t.id}/${k}?timeFilter=all`)) { try { out[path] = clip(await get(PATH + path, "f1_probe"), 1500); } catch (e) { out[path] = clip(e instanceof Error ? e.message : String(e), 200); } }
      return out;
    },
  };
}
