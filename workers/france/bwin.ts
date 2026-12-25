// bwin.fr (25.12.2026): lista meczów sportu od razu z głównymi rynkami w JSON. robots.txt nie zamyka /cds-api/.
import type { FootballAdapter } from "../shared/football-routes";
import type { RawMarket, RawMatch } from "../shared/football";
import type { League } from "../shared/nba";
import type { NbaAdapter } from "../shared/nba-routes";
import type { TennisAdapter } from "../shared/tennis-routes";
import { TENNIS } from "../shared/tennis-book";
import { base, polite } from "./http";
import { COUNTRY } from "./winamax-page";

type Name = { value: string }; type Param = { key: string; value: string };
type Option = { name: Name; status: string; price?: { odds: number }; parameters?: { optionTypes?: string[]; fixtureParticipant?: number } };
type OldGame = { name: Name; templateId?: number; attr?: string; visibility?: string; results?: Array<{ name: Name; sourceName?: Name; odds?: number; attr?: string; totalsPrefix?: string; visibility?: string }> };
export type BwinFixture = { games?: OldGame[]; id: string; name?: Name; startDate: string; stage: string; isOpenForBetting?: boolean; region: { name: Name }; competition: { name: Name }; participants: Array<{ name: Name; properties?: { type?: string } }>;
  optionMarkets: Array<{ name: Name; status: string; parameters: Param[]; options: Option[] }> };
const SPORT = { football: 4, nba: 7, nhl: 12, tennis: 5 } as const, TAKE = 50, MAX_PAGES = 12, CACHE_MS = 300_000;
type Kind = keyof typeof SPORT;
const PAGE: Record<Kind, string> = { football: "https://www.bwin.fr/fr/sports/football-4", nba: "https://www.bwin.fr/fr/sports/basket-ball-7", nhl: "https://www.bwin.fr/fr/sports/hockey-sur-glace-12", tennis: "https://www.bwin.fr/fr/sports/tennis-5" };

/** Gospodarz i gość: z oznaczenia uczestnika, a gdy go nie ma (hokej, tenis), z tytułu: „A - B” albo po amerykańsku „goście chez gospodarze”. */
export function side(f: BwinFixture, type: "HomeTeam" | "AwayTeam"): string {
  const p = f.participants.filter((x) => x.properties?.type === type); if (p.length === 1) return p[0]!.name.value.trim();
  const t = f.name?.value ?? "", us = / chez /.test(t), parts = t.split(us ? " chez " : " - ").map((v) => v.trim()); if (parts.length !== 2 || f.participants.some((x) => /Team$/.test(x.properties?.type ?? ""))) return "";
  const name = parts[(type === "HomeTeam") === us ? 1 : 0]!; return f.participants.some((x) => x.name.value.trim() === name) ? name : "";
}
export function bwinMatches(list: BwinFixture[]): RawMatch[] {
  return list.flatMap((f): RawMatch[] => {
    const home = side(f, "HomeTeam"), away = side(f, "AwayTeam"); if (f.stage !== "PreMatch" || !home || !away) return [];
    const land = f.region.name.value, name = f.competition.name.value; return [{ id: f.id, country: COUNTRY[land] ?? land, tournament: name === "LNH" ? "NHL" : name, start: f.startDate, home, away }];
  });
}
/** Rynek poznajemy po parametrach (rodzaj, okres), stronę po nazwie drużyny, a „powyżej” po typie wyniku. */
export function bwinMarkets(f: BwinFixture, kind: Kind): RawMarket[] {
  const home = side(f, "HomeTeam"), away = side(f, "AwayTeam");
  // Hokej i tenis bywają w starszym zapisie („games”): rynek poznajemy po numerze szablonu, stronę po nazwie drużyny. Nieznane widać tylko w podglądzie.
  const old = (f.games ?? []).map((g): RawMarket => {
    const name = kind === "nhl" ? { 5612: "Zwycięzca meczu", 51: "Wynik meczu" }[g.templateId ?? 0] : undefined, results = g.results ?? [];
    const us = / chez /.test(f.name?.value ?? "");
    // „1” znaczy pierwszą drużynę z tytułu, a w „goście chez gospodarze” to goście. Skróty drużyn rozpozna wspólny odczyt.
    const label = (v: string) => (v === home ? "1" : v === away ? "2" : /^(x|nul|match nul)$/i.test(v) ? "X" : v === "1" ? (us ? "2" : "1") : v === "2" ? (us ? "1" : "2") : v);
    if (name) return { name, outcomes: results.map((r) => ({ labels: [label(r.name.value.trim())], odds: f.isOpenForBetting !== false && (r.visibility ?? "Visible") === "Visible" ? r.odds ?? null : null })) };
    return { name: `fr: game ${g.templateId ?? ""} ${g.name.value}${g.attr ? " [" + g.attr + "]" : ""}`, outcomes: results.map((r) => ({ labels: [`${r.name.value} {${r.sourceName?.value ?? ""}|${r.attr ?? ""}|${r.totalsPrefix ?? ""}}`], odds: r.odds ?? null })) };
  });
  if (!f.optionMarkets?.length) return old;
  return f.optionMarkets.flatMap((m): RawMarket[] => {
    const p = (k: string) => m.parameters.find((x) => x.key === k)?.value, type = p("MarketType"), period = p("Period");
    const odds = (o: Option) => (f.isOpenForBetting !== false && m.status === "Visible" && o.status === "Visible" ? o.price?.odds ?? null : null);
    const team = (o: Option) => { const n = o.name.value.replace(/\s[+-]?\d+(?:,\d+)?$/, "").trim(); return n === home ? "1" : n === away ? "2" : ""; };
    const three = (): RawMarket["outcomes"] => m.options.map((o) => ({ labels: [o.parameters?.optionTypes?.includes("Draw") ? "X" : team(o)], odds: odds(o) }));
    const line = Number(p("DecimalValue") ?? /(\d+,5)$/.exec(m.options[0]?.name.value ?? "")?.[1]?.replace(",", ".") ?? NaN);
    const sum = (): RawMarket["outcomes"] => m.options.flatMap((o) => { const t = o.parameters?.optionTypes ?? []; return Number.isFinite(line) && (t.includes("Over") !== t.includes("Under")) ? [{ labels: [`${t.includes("Over") ? "Powyżej" : "Poniżej"} ${line}`], line, odds: odds(o) }] : []; });
    const handicap = (): RawMarket["outcomes"] => m.options.flatMap((o) => { const h = /\s([+-]\d+(?:,\d+)?)$/.exec(o.name.value)?.[1], t = team(o); return h && t ? [{ labels: [`${t === "1" ? home : away} ${h.replace(",", ".")}`], odds: odds(o) }] : []; });
    const unknown = (): RawMarket[] => [{ name: `fr: ${type}/${period} ${m.name.value}`, outcomes: m.options.map((o) => ({ labels: [o.name.value], odds: odds(o) })) }];
    if (kind === "football") {
      if (period !== "RegularTime" || p("Happening") !== "Goal") return unknown();
      if (type === "3way") return [{ name: "Wynik meczu", outcomes: three() }];
      if (type === "Over/Under" && m.name.value === "Total de buts") return [{ name: "Liczba goli", line, outcomes: sum() }];
      if (type === "BTTS") return [{ name: "Obie drużyny strzelą", outcomes: m.options.map((o) => ({ labels: [o.name.value === "Oui" ? "Tak" : o.name.value === "Non" ? "Nie" : ""], odds: odds(o) })) }];
      return unknown();
    }
    if (kind === "nba") {
      const q = period === "FirstQuarter" ? "1. kwarta " : period === "FullTime" ? "" : null; if (q === null) return unknown();
      if (type === "2way" && !q && m.name.value === "Vainqueur") return [{ name: "Zwycięzca meczu z dogrywką", outcomes: m.options.map((o) => ({ labels: [team(o)], odds: odds(o) })) }];
      if (type === "2wayHandicap") return [{ name: q ? q + "handicap" : "Handicap z dogrywką", outcomes: handicap() }];
      if (type === "Over/Under" && /^Total( du 1er quart-temps)?$/.test(m.name.value)) return [{ name: q ? q + "liczba punktów" : "Liczba punktów z dogrywką", outcomes: sum() }];
    }
    // Tenis: tylko zwycięzca całego meczu, gdy obie strony to dokładnie gracze z tytułu. Pozostałe nazwy dopiszemy po zobaczeniu oferty.
    if (kind === "tennis" && type === "2way" && period === "FullTime" && /^vainqueur( du match)?$/i.test(m.name.value) && m.options.length === 2 && new Set(m.options.map(team)).size === 2 && m.options.every(team)) return [{ name: TENNIS.winner, outcomes: m.options.map((o) => ({ labels: [team(o)], odds: odds(o) })) }];
    return unknown();
  });
}

export function bwin(accessId: string | undefined) {
  const get = polite("bwin_fr"), cache = new Map<Kind, { at: number; list: BwinFixture[] }>();
  const load = async (kind: Kind) => {
    const c = cache.get(kind); if (c && Date.now() - c.at < CACHE_MS) return c.list; if (!accessId) throw new Error("bwin_fr: brak identyfikatora strony");
    const all = new Map<string, BwinFixture>();
    for (let i = 0; i < MAX_PAGES; i++) {
      const q = new URLSearchParams({ "x-bwin-accessid": accessId, lang: "fr", country: "FR", userCountry: "FR", state: "Latest", offerMapping: "Filtered",
        // Tenis bez zawężania: inaczej nie widać, czy bwin ma mecze pod inną kategorią niż piłka (25.12.2026).
        ...(kind === "tennis" ? {} : { fixtureTypes: "Standard", offerCategories: "Gridable", fixtureCategories: "Gridable,NonGridable,Other" }), sportIds: String(SPORT[kind]), isPriceBoost: "false", statisticsModes: "None", skip: String(i * TAKE), take: String(TAKE), sortBy: "Tags" });
      const d = JSON.parse(await get("https://www.bwin.fr/cds-api/bettingoffer/fixtures?" + q, { accept: "application/json, text/plain, */*", referer: PAGE[kind], "x-bwin-browser-url": PAGE[kind], "x-device-type": "desktop" })) as { fixtures?: BwinFixture[]; totalCount?: number };
      if (!Array.isArray(d.fixtures)) throw new Error("bwin_fr: nieznana odpowiedź"); for (const f of d.fixtures) all.set(f.id, f);
      if (d.fixtures.length < TAKE || (i + 1) * TAKE >= Number(d.totalCount ?? 0)) break;
    }
    const list = [...all.values()]; cache.set(kind, { at: Date.now(), list }); return list;
  };
  const discover = async (kind: Kind) => {
    const list = await load(kind), matches = bwinMatches(list);
    // Gdy nic nie pasuje, podgląd pokazuje, jak wygląda oferta: rozgrywki, etap i rodzaje uczestników.
    const seen = matches.length ? matches.map((m) => m.country + ": " + m.tournament) : [`pobrano ${list.length}`, ...list.slice(0, 30).map((f) => [f.region?.name?.value, f.competition?.name?.value, f.name?.value, f.stage, f.participants?.map((p) => p.properties?.type ?? "-").slice(0, 4).join("/")].join(" | "))];
    return { matches, seen: [...new Set(seen)] };
  };
  const markets = async (kind: Kind, ids: string[]) => { const list = await load(kind); return new Map(ids.map((id) => { const f = list.find((x) => x.id === id); return [id, f ? bwinMarkets(f, kind) : new Error("not_in_offer")] as const; })); };
  return {
    football: { ...base("bwin_fr"), discover: () => discover("football"), markets: (l) => markets("football", l.map((m) => m.id)) } satisfies FootballAdapter as FootballAdapter,
    tennis: { ...base("bwin_fr"), discover: () => discover("tennis"), markets: (l) => markets("tennis", l.map((m) => m.id)) } as TennisAdapter,
    us: (league: League): NbaAdapter => ({ ...base("bwin_fr"), discover: () => discover(league), markets: (l) => markets(league, l.map((m) => m.id)) }),
  };
}
