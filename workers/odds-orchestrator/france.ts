// Francuscy bukmacherzy w tej samej partii co polscy (decyzja właściciela 25.12.2026), po zakończeniu polskiej części. Ich błąd niczego w Polsce nie zmienia.
import type { WorkflowStep } from "cloudflare:workers";
import { collectFootball, type FootballSummary, type Sport } from "./football";

type Http = { read: (url: string) => Promise<any>; write: (url: string, token: string, body: unknown) => Promise<any> };
export const FRANCE_SPORTS: Sport[] = ["football", "nba", "nhl", "tennis"];
/** Cała oferta jednym zapytaniem: lista i zapis idą razem, żeby nie zużywać limitu dostawcy. */
const BULK = new Set(["bet365", "bwin"]);
export type FranceResult = Record<string, Partial<Record<Sport, FootballSummary>>>;
const refused = (s: FootballSummary) => s.errors.some((e) => /\b(401|403|429)\b/.test(e));

async function bulk(step: Pick<WorkflowStep, "do">, book: string, base: string, token: string, http: Http, sport: Sport): Promise<FootballSummary> {
  try {
    const r = await step.do(`${book}_fr-${sport}-sync-all`, { retries: { limit: 0, delay: "1 second" }, timeout: "5 minutes" }, async () => {
      const p = await http.write(`${base}/${sport}/sync-all`, token, {}), n = (k: string) => Number(p[k] ?? 0);
      return { discovered: n("discovered"), read: n("read"), prices: n("prices"), changed: n("changed"), incomplete: n("incomplete"), errors: ((p.errors ?? []) as unknown[]).map(String).slice(0, 20) };
    });
    return r as FootballSummary;
  } catch (e) { return { discovered: 0, read: 0, prices: 0, changed: 0, incomplete: 0, errors: [(e instanceof Error ? e.message : String(e)).slice(0, 300)] }; }
}
/** Firmy równolegle (różne serwisy), dyscypliny jednej firmy po kolei. Po odmowie serwisu nie pytamy go dalej w tej partii. */
export async function collectFrance(step: Pick<WorkflowStep, "do">, baseUrl: string, token: string, http: Http, books: string[]): Promise<FranceResult> {
  const out: FranceResult = {};
  await Promise.all(books.map(async (book) => {
    const base = `${baseUrl.replace(/\/$/, "")}/${book}`, mine: FranceResult[string] = {}; out[book + "_fr"] = mine;
    for (const sport of FRANCE_SPORTS) {
      const s = BULK.has(book) ? await bulk(step, book, base, token, http, sport) : await collectFootball(step, book + "_fr", base, token, http, sport);
      mine[sport] = s; if (refused(s)) break;
    }
  }));
  return out;
}
