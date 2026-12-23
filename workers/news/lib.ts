// Informacje prasowe (6.B.5): pobieranie nagłówków z kanałów RSS, wstępna
// klasyfikacja i dopasowanie do meczów z naszej oferty. Publikuje wyłącznie
// administrator: własne streszczenie + link do źródła + godzina. Nie kopiujemy
// treści artykułów; opis z RSS służy tylko adminowi w kolejce i nie jest publikowany.

export type Sport = "tennis" | "football" | "nba" | "nhl";
export interface Feed { id: string; name: string; url: string; sport: Sport }

// 23.12.2026 (decyzja właściciela): cztery dyscypliny; Tennis.com (404) i Tennis365 (403) usunięte.
export const FEEDS: Feed[] = [
  { id: "bbc", sport: "tennis", name: "BBC Sport", url: "https://feeds.bbci.co.uk/sport/tennis/rss.xml" },
  { id: "espn", sport: "tennis", name: "ESPN", url: "https://www.espn.com/espn/rss/tennis/news" },
  { id: "guardian", sport: "tennis", name: "The Guardian", url: "https://www.theguardian.com/sport/tennis/rss" },
  { id: "tennismajors", sport: "tennis", name: "Tennis Majors", url: "https://www.tennismajors.com/feed" },
  { id: "bbc-football", sport: "football", name: "BBC Sport", url: "https://feeds.bbci.co.uk/sport/football/rss.xml" },
  { id: "guardian-football", sport: "football", name: "The Guardian", url: "https://www.theguardian.com/football/rss" },
  { id: "espn-football", sport: "football", name: "ESPN", url: "https://www.espn.com/espn/rss/soccer/news" },
  { id: "espn-nba", sport: "nba", name: "ESPN", url: "https://www.espn.com/espn/rss/nba/news" },
  { id: "guardian-nba", sport: "nba", name: "The Guardian", url: "https://www.theguardian.com/sport/nba/rss" },
  { id: "cbs-nba", sport: "nba", name: "CBS Sports", url: "https://www.cbssports.com/rss/headlines/nba/" },
  { id: "espn-nhl", sport: "nhl", name: "ESPN", url: "https://www.espn.com/espn/rss/nhl/news" },
  { id: "guardian-nhl", sport: "nhl", name: "The Guardian", url: "https://www.theguardian.com/sport/nhl/rss" },
  { id: "cbs-nhl", sport: "nhl", name: "CBS Sports", url: "https://www.cbssports.com/rss/headlines/nhl/" },
];

export const NEWS_TYPES = ["injury", "withdrawal", "walkover", "schedule", "coach", "organizer", "suspension", "transfer", "other"] as const;
export type NewsType = (typeof NEWS_TYPES)[number];
export const NEWS_TYPE_LABEL: Record<NewsType, string> = {
  injury: "Kontuzja", withdrawal: "Wycofanie", walkover: "Walkower", schedule: "Zmiana terminu lub miejsca",
  coach: "Zmiana trenera", organizer: "Komunikat organizatora", suspension: "Zawieszenie", transfer: "Transfer", other: "Inne",
};

export interface RssItem { title: string; link: string; published_at: string | null; description: string }

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export function decode(s: string): string {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m)
    .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function tag(block: string, name: string): string {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i"));
  return m ? m[1] : "";
}

/** Minimalny parser RSS 2.0 / Atom wystarczający dla kanałów z FEEDS. */
export function parseFeed(xml: string): RssItem[] {
  const items: RssItem[] = [];
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) ?? xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) ?? [];
  for (const b of blocks.slice(0, 60)) {
    const title = decode(tag(b, "title"));
    let link = decode(tag(b, "link"));
    if (!link) { const m = b.match(/<link[^>]*href="([^"]+)"/i); link = m ? m[1] : ""; }
    if (!link) link = decode(tag(b, "guid"));
    const when = decode(tag(b, "pubDate") || tag(b, "published") || tag(b, "updated") || tag(b, "dc:date"));
    const t = Date.parse(when);
    if (!title || !/^https:\/\//i.test(link)) continue;
    items.push({ title: title.slice(0, 300), link: link.slice(0, 600), published_at: Number.isFinite(t) ? new Date(t).toISOString() : null, description: decode(tag(b, "description") || tag(b, "summary")).slice(0, 400) });
  }
  return items;
}

const RULES: Array<[NewsType, RegExp]> = [
  ["walkover", /\bwalkover\b|\bw\/o\b/i],
  ["withdrawal", /\bwithdr[ae]w|\bwithdrawal|\bpulls? out\b|\bpulled out\b|\bout of\b.*\b(open|cup|slam|tournament)\b|\bskip(s|ping)?\b/i],
  ["injury", /\binjur|\bstrain|\bsprain|\btear\b|\bsurgery|\bretire[ds]?\b(?! from tennis)|\bfitness (doubt|concern)|\bknee\b|\bankle\b|\bwrist\b|\bshoulder\b|\bback problem|\bhamstring|\billness\b/i],
  ["schedule", /\brain\b|\bdelay|\bpostpon|\bresched|\border of play\b|\bmoved to\b|\bsuspended\b|\bcourt change/i],
  ["coach", /\bcoach\b|\bsplits? (with|from)\b|\bnew coach\b|\bparts? ways\b/i],
  ["organizer", /\bdraw\b|\bwild ?card\b|\bentry list\b|\btournament director\b|\bannounce[sd]?\b/i],
];
// Sporty drużynowe: w tenisie „draw” to drabinka, w piłce remis, dlatego osobne reguły.
const TEAM_RULES: Array<[NewsType, RegExp]> = [
  ["injury", /\binjur|\bstrain(ed|s)?\b|\bsprain|\b(torn|tears?)\b|\bacl\b|\bsurgery|\bconcussion|\bfractur|\bhamstring|\bbody injury|\bsidelined|\bruled out\b|\bout (indefinitely|for (the )?(season|\d|several|weeks|months))|\bday-to-day\b|\billness\b/i],
  ["suspension", /\bsuspen(ded|sion)|\bban(ned)?\b|\bred card/i],
  ["coach", /\bsack(ed|s)?\b|\b(fire[sd]?|appoint(s|ed)?|hire[sd]?|names?|replaces?) .*\b(coach|manager|boss)\b|\b(coach|manager|boss)\b.*\b(sacked|fired|resign|leaves?|steps? down|appointed|hired|parts? ways)/i],
  // Tylko dokonane: podpisany, przedłużony, wymieniony, wypożyczony, zwolniony.
  ["transfer", /\b(re-?)?sign(s|ed|ing)\b|\bextend(s|ed)? .*\b(contract|deal)\b|\bcontract extension\b|\b(complete|seal|confirm|announce|agree)(s|d|ed)?\b.*\b(move|transfer|deal|signing|loan|extension)\b|\bjoin(s|ed)? .*\b(on loan|from)\b|\bon loan\b|\bacquire[sd]?\b|\btraded to\b|\btrade[sd]? .+ to\b|\bwaive[sd]?\b/i],
  ["schedule", /\bpostpon|\bresched|\babandoned\b|\bcalled off\b/i],
];
// Plotki, analizy, zapowiedzi i pytania to nie informacje (decyzja właściciela 23.12.2026).
const TEAM_NOISE = /\?|\brumou?rs?\b|\bmock\b|\b(could|should|would|might)\b|\bpotential\b|\bpredict|\bpreview\b|\bodds\b|\bfantasy\b|\brank(ing|ings|ed)\b|\bgrades?\b|\bwinners and losers\b|\blive\b|\blinked\b|\binterest(ed)?\b|\bin talks\b|\btalks? (over|with|about)\b|\breportedly\b|\bsources?:|\bclose to\b|\bset to (sign|join|move|trade)\b|\bopen to\b|\bconsider(s|ing)?\b|\bwants?\b|\b(eye|target|chase|pursue|monitor)(s|ing)?\b|\b(transfer|trade) (needs?|window|deadline|targets?|portal|candidates?|ideas?)\b|: ['"‘’“]|(^|[:;] )(why|how|what|which|who|when|where|inside|every|best|top|ranking|analysis|opinion)\b/i;
/** ESPN i CBS mieszają dyscypliny w jednym kanale; w adresie jest prawdziwa. Inne serwisy nie mają jej w adresie. */
export function rightSport(link: string, sport: Sport): boolean {
  const m = /^https:\/\/(?:www\.)?(?:espn\.com|cbssports\.com)\/([a-z-]+)\//.exec(link);
  return sport === "tennis" || !m || m[1] === (sport === "football" ? "soccer" : sport);
}
export function classify(title: string, description = "", sport: Sport = "tennis"): NewsType {
  // W sportach drużynowych liczy się tytuł: opisy często wspominają kontuzje i transfery tylko przy okazji.
  const text = sport === "tennis" ? `${title} ${description}` : title;
  if (sport !== "tennis" && TEAM_NOISE.test(title)) return "other";
  for (const [type, re] of sport === "tennis" ? RULES : TEAM_RULES) if (re.test(text)) return type;
  return "other";
}

export interface UpcomingEvent { event_id: string; event_start: string | null; home_player: string; away_player: string; tournament_name?: string | null }
export interface MatchCandidate { event_id: string; player: string; label: string; event_start: string | null }

const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
function surnames(name: string): string[] {
  // „Sanchez Quilez Alejo” / „Alejo Sanchez Quilez” / „A.Hernandez” — sprawdzamy każdy człon ≥ 4 litery.
  return norm(name).replace(/[^a-z\s-]/g, " ").split(/[\s-]+/).filter((p) => p.length >= 4);
}

/** Mecze z oferty, których zawodnik występuje w tytule lub opisie (pełny człon nazwiska). */
export function matchEvents(item: { title: string; description: string }, events: UpcomingEvent[]): MatchCandidate[] {
  const text = ` ${norm(`${item.title} ${item.description}`).replace(/[^a-z\s]/g, " ")} `;
  const out: MatchCandidate[] = [];
  for (const e of events) {
    for (const player of [e.home_player, e.away_player]) {
      const parts = surnames(player);
      // Wymagamy dwóch członów, jeśli nazwisko jest krótkie lub pospolite w tekście sportowym.
      const hits = parts.filter((p) => text.includes(` ${p} `));
      if (hits.length && (hits.length >= 2 || hits[0].length >= 6)) {
        out.push({ event_id: e.event_id, player, label: `${e.home_player} – ${e.away_player}`, event_start: e.event_start });
        break;
      }
    }
  }
  return out.slice(0, 5);
}

export function upcomingFromCatalogue(events: Array<Record<string, any>>, now: number, days = 7): UpcomingEvent[] {
  return events.filter((e) => {
    const t = Date.parse(String(e.event_start ?? ""));
    return Number.isFinite(t) && t > now - 6 * 3600e3 && t < now + days * 86400e3 && e.home_player && e.away_player;
  }).map((e) => ({ event_id: String(e.event_id), event_start: e.event_start ?? null, home_player: String(e.home_player), away_player: String(e.away_player), tournament_name: e.tournament_name ?? null }));
}

export async function itemId(link: string): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(link)));
  return Array.from(h.slice(0, 12)).map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** Walidacja decyzji admina: publikacja wymaga własnego streszczenia i typu. */
export function validateReview(input: Record<string, any>): { ok: true; decision: "publish" | "reject"; type: NewsType; summary: string; event_id: string | null } | { ok: false; error: string } {
  const decision = input?.decision;
  if (decision !== "publish" && decision !== "reject") return { ok: false, error: "invalid_decision" };
  const type = NEWS_TYPES.includes(input?.type) ? input.type as NewsType : "other";
  const summary = String(input?.summary ?? "").replace(/\s+/g, " ").trim();
  if (decision === "publish" && (summary.length < 10 || summary.length > 400)) return { ok: false, error: "summary_length" };
  const event_id = typeof input?.event_id === "string" && /^[0-9a-f-]{36}$/i.test(input.event_id) ? input.event_id : null;
  return { ok: true, decision, type, summary, event_id };
}
