import type { ProviderDbRole } from "./provider-db-role";
import type { RawMarket, RawMatch } from "./football";
import { isNba, nbaMatch, type NbaMatch } from "./nba";
export type NbaAdapter = { provider: string; role: ProviderDbRole; discover(): Promise<{ matches: RawMatch[]; seen: string[] }>; markets(matches: NbaMatch[]): Promise<Map<string, RawMarket[] | Error>> };
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
export async function nbaRoutes(request: Request, url: URL, a: NbaAdapter): Promise<Response | null> {
  if (url.pathname !== "/nba/preview" || request.method !== "GET") return null;
  try {
    const { matches, seen } = await a.discover();
    const ours = matches.map((m) => nbaMatch(m, Date.now())).filter((m) => m !== null);
    const got = await a.markets(ours.slice(0, 1));
    const dump = [...got].map(([id, v]) => v instanceof Error ? { id, error: v.message } : { id, count: v.length, markets: v.filter((m) => m.outcomes.length <= 60).slice(0, 170).map((m) => m.name + (m.line != null ? " [" + m.line + "]" : "") + " (" + m.outcomes.length + "): " + m.outcomes.slice(0, 4).map((o) => o.labels.filter(Boolean).join("/") + (o.line != null ? "{" + o.line + "}" : "") + "@" + o.odds).join(" | ")) });
    return json({ provider: a.provider, raw: matches.length, nba: ours, near: matches.filter((m) => !isNba(m.country, m.tournament)).slice(0, 5), dump, seen: seen.slice(0, 120) });
  } catch (e) { return json({ error: e instanceof Error ? e.message : String(e) }, 502); }
}
