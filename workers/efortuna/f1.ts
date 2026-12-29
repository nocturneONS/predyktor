// Formuła 1: podgląd oferty (tylko odczyt).
import { clip, type F1Probe } from "../shared/f1-routes";
type Row = Record<string, any>;
const PATH = "/offer/structure/api/v1_0/";
export const efortunaF1 = (get: (path: string, stage: string) => Promise<any>, markets: (fixtureId: string) => Promise<Row[]>): F1Probe => async (q) => {
  const sport = /^[0-9a-z]{2}$/.test(q.get("sport") ?? "") ? q.get("sport")! : "2a", all: Row[] = (await get(PATH + `sport/ufo:sprt:${sport}/tournaments?categories=true&timeFilter=all`, "f1_catalogue")).tournaments ?? [], events: Row[] = [], ids: string[] = [];
  for (const t of all.slice(0, 12)) for (const f of (await get(`${PATH}tournament/${t.id}/matches?timeFilter=all`, "f1_matches")).fixtures ?? []) { ids.push(String(f.id)); if (events.length < 25) events.push({ tournament: t.name, event: clip(f, 700) }); }
  const out: Row[] = []; for (const id of ids.slice(Number(q.get("n")) || 0).slice(0, 2)) out.push({ id, list: (await markets(id)).slice(0, 40).map((m) => clip(m, 900)) });
  return { tournaments: all.map((t) => t.name), events, markets: out };
};
