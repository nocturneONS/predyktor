// Unibet.fr: zwykłe strony ofert. Na razie sama lista i podgląd budowy strony meczu.
import { polite } from "./http";
import { parseEvents } from "./unibet-page";

const get = polite("unibet_fr"), SITE = "https://www.unibet.fr";
const LIST: Record<string, string> = { football: "/sport/football", nba: "/paris-basketball/usa/nba", nhl: "/paris-hockey-sur-glace/etats-unis/nhl", tennis: "/paris-tennis" };
/** Same znaczniki rynków: bez grafik, stylów i skryptów. */
export function skeleton(html: string): string {
  const s = html.replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/\s(_ng\w+-[\w-]+|aria-\w+|role|type|style|title)="[^"]*"/g, "").replace(/\s+/g, " ");
  const at = s.search(/<psel-market|class="psel-market/); return s.slice(Math.max(0, at - 1500), at + 9000);
}
export async function unibetPreview(sport: string, n: number): Promise<unknown> {
  const path = LIST[sport]; if (!path) return { error: "unknown_sport" };
  const events = parseEvents(await get(SITE + path)); const e = events[Math.min(n, events.length - 1)];
  return { provider: "unibet_fr", sport, count: events.length, events: events.slice(0, 25).map((x) => `${x.start} ${x.country}: ${x.tournament} | ${x.home} - ${x.away}`), sample: e?.path, html: e ? skeleton(await get(SITE + e.path)) : null };
}
