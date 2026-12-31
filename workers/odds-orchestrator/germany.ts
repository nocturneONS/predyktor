// Bukmacherzy spoza Polski (Niemcy, Hiszpania, Portugalia, USA) w tej samej partii, po zakończeniu i zapisaniu polskiej części. Ich błąd niczego w Polsce nie zmienia.
import type { WorkflowStep } from "cloudflare:workers";
import { land } from "../germany/names";
import { collectFootball, type FootballSummary, type Sport } from "./football";

type Http = { read: (url: string) => Promise<any>; write: (url: string, token: string, body: unknown) => Promise<any> };
export type GermanBook = { name: string; url: string; token: string };
export const GERMAN_SPORTS = ["football", "nba", "nhl", "nfl", "euroleague", "tennis"] as const;
/** Cała oferta w kilku zapytaniach: lista i zapis jednym wywołaniem. Betway nie ma u nas tenisa, a Polymarket tenisa i Euroligi. */
const BULK = new Set(["betway", "sportingbet", "bet365", "williamhill", "polymarket", "placard", "solverde", "bwin"]), SKIP: Record<string, string[]> = { betway: ["tennis"], polymarket: ["euroleague", "tennis"] };
export type GermanResult = Record<string, Record<string, FootballSummary>>;
const id = (name: string) => `${name}_${land(name)}`;
const refused = (s: FootballSummary) => s.errors.some((e) => /\b(401|403|429)\b/.test(e));
const text = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/** „winamax=https://…,betano=https://…” i token każdej firmy z sekretu <FIRMA>_<KRAJ>_SYNC_TOKEN (np. WILLIAMHILL_ES_SYNC_TOKEN). Bez adresu albo tokenu firma jest pomijana. */
export function germanBooks(list: string | undefined, env: Record<string, unknown>): GermanBook[] {
  return (list ?? "").split(",").flatMap((x) => { const [name = "", url = ""] = x.trim().split("="), token = env[id(name).toUpperCase() + "_SYNC_TOKEN"]; return name && url.startsWith("https://") && typeof token === "string" && token ? [{ name, url, token }] : []; });
}
async function bulk(step: Pick<WorkflowStep, "do">, b: GermanBook, http: Http, sport: string): Promise<FootballSummary> {
  try {
    return await step.do(`${id(b.name)}-${sport}-sync-all`, { retries: { limit: 0, delay: "1 second" }, timeout: "5 minutes" }, async () => {
      const p = await http.write(new URL(`/${sport}/sync-all`, b.url).toString(), b.token, {}), n = (k: string) => Number(p[k] ?? 0);
      return { discovered: n("discovered"), read: n("read"), prices: n("prices"), changed: n("changed"), incomplete: n("incomplete"), errors: ((p.errors ?? []) as unknown[]).map(String).slice(0, 20) };
    }) as FootballSummary;
  } catch (e) { return { discovered: 0, read: 0, prices: 0, changed: 0, incomplete: 0, errors: [text(e)] }; }
}
/** Firmy równolegle (różne serwisy), dyscypliny jednej firmy po kolei. Po odmowie nie pytamy jej dalej w tej partii. */
export async function collectGermany(step: Pick<WorkflowStep, "do">, books: GermanBook[], http: (token: string) => Http): Promise<GermanResult> {
  const out: GermanResult = {};
  await Promise.all(books.map(async (b) => {
    const mine: Record<string, FootballSummary> = {}; out[id(b.name)] = mine;
    for (const sport of GERMAN_SPORTS) {
      if (SKIP[b.name]?.includes(sport)) continue;
      const s = BULK.has(b.name) ? await bulk(step, b, http(b.token), sport) : await collectFootball(step, id(b.name), b.url, b.token, http(b.token), sport as Sport);
      mine[sport] = s; if (refused(s)) break;
    }
  }));
  return out;
}
