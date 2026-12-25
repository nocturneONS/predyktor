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

/** Najwyższa liga bywa podpisana „D1 Belgique”, „Bundesliga 1” albo z nazwą sponsora. */
const TOP: Record<string, string> = { ecosse: "Premiership", "pays-bas": "Eredivisie", belgique: "Jupiler Pro League", portugal: "Liga Portugal", turquie: "Süper Lig", grece: "Super League" };
const league = (land: string, name: string) => (/^D1 /.test(name) && TOP[land]) || name.replace(/^Bundesliga 1$/, "Bundesliga").replace(/^(Ligue 1) .*$/, "$1");
export type UnibetEvent = RawMatch & { path: string };
export function parseEvents(html: string): UnibetEvent[] {
  const block = /<script[^>]*id="sport-main-jsonLd"[^>]*>([\s\S]*?)<\/script>/.exec(html); if (!block) throw new Error("unibet_fr: brak listy meczów w stronie");
  const list = JSON.parse(block[1]!) as unknown; const out: UnibetEvent[] = [];
  for (const e of Array.isArray(list) ? list as Array<Record<string, any>> : []) {
    const m = /^https:\/\/www\.unibet\.fr(\/paris-[a-z-]+\/([a-z0-9-]+)\/[a-z0-9-]+\/(\d+)\/[a-z0-9-]+)$/.exec(String(e.url ?? "")); const start = parisToUtc(String(e.startDate ?? ""));
    if (e["@type"] !== "SportsEvent" || !m || !start) continue;
    out.push({ id: m[3]!, path: m[1]!, country: COUNTRY[m[2]!] ?? m[2]!, tournament: league(m[2]!, String(e.superEvent?.name ?? "")), start, home: String(e.homeTeam?.name ?? ""), away: String(e.awayTeam?.name ?? "") });
  }
  return out;
}

/** Karty rynków ze strony meczu: tytuł „nazwa - okres” i przyciski z nazwą i kursem. Przycisk wyłączony = kurs wstrzymany. */
export function parseMarkets(html: string): UnibetMarket[] {
  const text = (s: string) => s.replace(/<[^>]*>/g, "").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&(amp|quot|apos|nbsp|lt|gt);/g, (_, k: string) => ({ amp: "&", quot: '"', apos: "'", nbsp: " ", lt: "<", gt: ">" })[k]!).replace(/\s+/g, " ").trim();
  return html.replace(/<!--[\s\S]*?-->/g, "").split(/(?=<span[^>]*\bpsel-title-market__label\b)/).slice(1).flatMap((part): UnibetMarket[] => {
    const title = text(/^<span[^>]*>([\s\S]*?)<\/span>/.exec(part)?.[1] ?? ""), at = title.lastIndexOf(" - "); if (!title) return [];
    const outcomes = [...part.matchAll(/<button([^>]*\bpsel-outcome\b[^>]*)>([\s\S]*?)<\/button>/g)].flatMap(([, attrs, body]) => {
      const pick = (k: string) => new RegExp(`<span[^>]*\\bpsel-outcome__${k}\\b[^>]*>([\\s\\S]*?)</span>`).exec(body!)?.[1], label = text(pick("label") ?? "");
      return label ? [{ label, odds: /aria-disabled="true"|\sdisabled\b/.test(attrs!) ? null : text(pick("data") ?? "") || null }] : [];
    });
    return [at < 1 ? { name: title, period: "", outcomes } : { name: title.slice(0, at).trim(), period: title.slice(at + 3).trim(), outcomes }];
  });
}

export type UnibetMarket = { name: string; period: string; outcomes: Array<{ label: string; odds: string | null }> };
const price = (v: string | null) => { const n = Number(String(v ?? "").replace(",", ".")); return v && Number.isFinite(n) ? n : null; };
/** W piłce i hokeju tytuł bez okresu („Plus / Moins Buts”) to regulaminowy czas gry: połowy i tercje są zawsze podpisane.
 * Hokej sprawdzony 25.12.2026: podpis zniknął w ciągu dnia, a kursy w tych samych meczach zostały identyczne. W NBA nie zgadujemy. */
/** Francuskie nazwy na te, które zna wspólny odczyt. Rynku drużyny, tercji i nieznanego okresu nie bierzemy. */
export function toRawMarkets(markets: UnibetMarket[], sport: "football" | "nhl" | "nba"): RawMarket[] {
  return markets.flatMap((m): RawMarket[] => {
    const n = norm(m.name).replace(/ \d+( \d+)?$/, "").trim(), period = norm(m.period), regular = /^(temps reglementaire|tr|90 mins?)$/.test(period) || (sport !== "nba" && m.period === ""), whole = period === "match";
    const total = /^plus moins (\d+( \d+)? )?(but s|buts)$/.test(norm(m.name)), three = /^1 ?n ?2$/.test(norm(m.name));
    const name = sport === "football"
      ? !regular ? null : three ? "Wynik meczu" : total ? "Liczba goli" : n === "les 2 equipes marquent" || norm(m.name) === "les 2 equipes marquent" ? "Obie drużyny strzelą" : null
      // Handicap całego meczu jest tu „TR”, czyli bez dogrywki: to inny zakład niż u pozostałych, więc go nie bierzemy.
      : sport === "nba" ? (whole && norm(m.name) === "face a face" ? "Zwycięzca meczu z dogrywką" : whole && norm(m.name) === "plus moins points" ? "Liczba punktów z dogrywką"
        : !/^1er (quart temps|qt)$/.test(period) ? null : three ? "1. kwarta 1X2" : norm(m.name) === "face a face handicap points" ? "1. kwarta handicap" : norm(m.name) === "plus moins points" ? "1. kwarta liczba punktów" : null) : whole && norm(m.name) === "face a face" ? "Zwycięzca meczu" : regular && three ? "Wynik meczu"
        : regular && /^face a face handicap buts( \d+)*$/.test(norm(m.name)) ? "Handicap" : regular && total ? "Liczba goli (bez dogrywki)" : null;
    const unknown = [{ name: `fr: ${m.name} (${m.period})`, outcomes: m.outcomes.map((o) => ({ labels: [o.label], odds: price(o.odds) })) }];
    if (!name) return unknown;
    const word = (s: string) => (s === "N" ? "X" : s === "Oui" ? "Tak" : s === "Non" ? "Nie" : s.replace(/^Plus\b/, "Powyżej").replace(/^Moins\b/, "Poniżej").replace(/\s*\[([+-]?\d+(?:[.,]\d+)?)\]$/, " ($1)"));
    // Strona pokazuje tylko kilka pierwszych linii. Bez wyrównanej pary głównej linii nie znamy, więc sumy nie bierzemy.
    if (sport === "nba" && name === "Liczba punktów z dogrywką") {
      const by = new Map<string, Array<{ label: string; odds: string | null }>>(); for (const o of m.outcomes) { const k = /(\d+[.,]\d+)$/.exec(o.label)?.[1]; if (k) by.set(k, [...(by.get(k) ?? []), o]); }
      const fair = [...by.values()].filter((p) => p.length === 2 && p.every((o) => price(o.odds)) && Math.abs(1 / price(p[0]!.odds)! - 1 / price(p[1]!.odds)!) <= 0.15); if (!fair.length) return unknown;
      m = { ...m, outcomes: fair.flat() };
    }
    return [{ name, outcomes: m.outcomes.map((o) => ({ labels: [word(o.label.trim())], odds: price(o.odds) })) }];
  });
}
