// Piłka, NBA i NHL w tej samej partii i u tego samego bukmachera co tenis, zaraz po nim. Błąd piłki nigdy nie psuje partii tenisa.
import type { WorkflowStep } from "cloudflare:workers";
import { FOOTBALL_BATCH } from "../shared/football";

export type Sport = "football" | "nba" | "nhl" | "cs2" | "tennis";
/** Adres usługi może mieć ścieżkę firmy (Francja: https://…/winamax). */
const at = (baseUrl: string, path: string) => baseUrl.replace(/\/$/, "") + path;

export type FootballSummary = { discovered: number; read: number; prices: number; changed: number; incomplete: number; errors: string[] };
type Http = { read: (url: string) => Promise<any>; write: (url: string, token: string, body: unknown) => Promise<any> };
const text = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

export async function collectFootball(step: Pick<WorkflowStep, "do">, provider: string, baseUrl: string, token: string, http: Http, sport: Sport = "football"): Promise<FootballSummary> {
  const sum: FootballSummary = { discovered: 0, read: 0, prices: 0, changed: 0, incomplete: 0, errors: [] };
  try {
    const events = await step.do(`${provider}-${sport}-discovery`, { retries: { limit: 1, delay: "15 seconds" }, timeout: "3 minutes" }, async () => {
      const p = await http.read(at(baseUrl, `/${sport}/discover?horizon_hours=168`));
      if (!Array.isArray(p.events)) throw new Error(sport + " discovery payload is incomplete");
      return p.events as any[];
    }) as any[];
    sum.discovered = events.length;
    for (let offset = 0; offset < events.length; offset += FOOTBALL_BATCH) {
      try {
        const r = await step.do(`${provider}-${sport}-sync-${offset}`, { retries: { limit: 0, delay: "1 second" }, timeout: "5 minutes" }, async () => {
          const p = await http.write(at(baseUrl, `/${sport}/sync`), token, { matches: events.slice(offset, offset + FOOTBALL_BATCH) });
          return { read: Number(p.read ?? 0), prices: Number(p.prices ?? 0), changed: Number(p.changed ?? 0), incomplete: Number(p.incomplete ?? 0), errors: (p.errors ?? []) as string[] };
        }) as Omit<FootballSummary, "discovered">;
        sum.read += r.read; sum.prices += r.prices; sum.changed += r.changed; sum.incomplete += r.incomplete; sum.errors.push(...r.errors);
        // Serwis odmawia (limit albo blokada): kończymy, zamiast pytać dalej i zaszkodzić tenisowi w następnej partii.
        if (r.errors.some((e) => /\b(403|429)\b/.test(e))) { sum.errors.push(`przerwano po ${sum.read} z ${events.length} meczów`); break; }
      } catch (e) { sum.errors.push(`offset ${offset}: ${text(e)}`); }
    }
  } catch (e) { sum.errors.push(`discovery: ${text(e)}`); }
  sum.errors = sum.errors.slice(0, 20);
  console.log(JSON.stringify({ event: sport + "_odds_collected", provider, ...sum }));
  return sum;
}
