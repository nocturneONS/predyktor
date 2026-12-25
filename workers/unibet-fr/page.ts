// Unibet.fr (25.12.2026): publiczne strony ofert. Lista meczów jest w danych strukturalnych strony (JSON-LD), kursy w tekście.
// Adresów /lvs-api/, /services-api/ i /api/ nie używamy: robots.txt Unibetu je zamyka.
import { norm, type RawMarket, type RawMatch } from "../shared/football";

/** Czas z zegara paryskiego ("2026-12-27T00:00:00") na UTC; Unibet nie podaje strefy. */
export function parisToUtc(local: string): string | null {
  const wall = Date.parse(local + "Z"); if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(local) || !Number.isFinite(wall)) return null;
  const clock = (t: number) => Date.parse(new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Paris", dateStyle: "short", timeStyle: "medium" }).format(t).replace(" ", "T") + "Z");
  const guess = wall - (clock(wall) - wall), utc = wall - (clock(guess) - guess);
  return clock(utc) === wall ? new Date(utc).toISOString() : null;
}
const COUNTRY: Record<string, string> = { angleterre: "Anglia", ecosse: "Szkocja", allemagne: "Niemcy", italie: "Włochy", espagne: "Hiszpania", france: "Francja", "pays-bas": "Holandia", belgique: "Belgia", portugal: "Portugalia", turquie: "Turcja", grece: "Grecja", "etats-unis": "USA" };

export type UnibetEvent = RawMatch & { path: string };
export function parseEvents(html: string): UnibetEvent[] {
  const block = /<script[^>]*id="sport-main-jsonLd"[^>]*>([\s\S]*?)<\/script>/.exec(html); if (!block) throw new Error("unibet_fr: brak listy meczów w stronie");
  const list = JSON.parse(block[1]!) as unknown; const out: UnibetEvent[] = [];
  for (const e of Array.isArray(list) ? list as Array<Record<string, any>> : []) {
    const m = /^https:\/\/www\.unibet\.fr(\/paris-[a-z-]+\/([a-z0-9-]+)\/[a-z0-9-]+\/(\d+)\/[a-z0-9-]+)$/.exec(String(e.url ?? "")); const start = parisToUtc(String(e.startDate ?? ""));
    if (e["@type"] !== "SportsEvent" || !m || !start) continue;
    out.push({ id: m[3]!, path: m[1]!, country: COUNTRY[m[2]!] ?? m[2]!, tournament: String(e.superEvent?.name ?? ""), start, home: String(e.homeTeam?.name ?? ""), away: String(e.awayTeam?.name ?? "") });
  }
  return out;
}

export type UnibetMarket = { name: string; period: string; outcomes: Array<{ label: string; odds: string | null }> };
const price = (v: string | null) => { const n = Number(String(v ?? "").replace(",", ".")); return v && Number.isFinite(n) ? n : null; };
/** Francuskie nazwy na te, które zna wspólny odczyt. Rynku drużyny, tercji i nieznanego okresu nie bierzemy. */
export function toRawMarkets(markets: UnibetMarket[], sport: "football" | "nhl"): RawMarket[] {
  return markets.flatMap((m): RawMarket[] => {
    const n = norm(m.name).replace(/ \d+( \d+)?$/, "").trim(), period = norm(m.period), regular = /^(temps reglementaire|90 min)$/.test(period), whole = period === "match";
    const total = /^plus moins \d+( \d+)? but s$/.test(norm(m.name)), three = /^1 ?n ?2$/.test(norm(m.name));
    const name = sport === "football"
      ? !regular ? null : three ? "Wynik meczu" : total ? "Liczba goli" : n === "les 2 equipes marquent" || norm(m.name) === "les 2 equipes marquent" ? "Obie drużyny strzelą" : null
      : whole && norm(m.name) === "face a face" ? "Zwycięzca meczu" : regular && three ? "Wynik meczu"
        : regular && /^face a face handicap buts( \d+)*$/.test(norm(m.name)) ? "Handicap" : regular && total ? "Liczba goli (bez dogrywki)" : null;
    if (!name) return [];
    const word = (s: string) => (s === "N" ? "X" : s === "Oui" ? "Tak" : s === "Non" ? "Nie" : s.replace(/^Plus\b/, "Powyżej").replace(/^Moins\b/, "Poniżej").replace(/\s*\[([+-]?\d+(?:[.,]\d+)?)\]$/, " ($1)"));
    return [{ name, outcomes: m.outcomes.map((o) => ({ labels: [word(o.label.trim())], odds: price(o.odds) })) }];
  });
}
