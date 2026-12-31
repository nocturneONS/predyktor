// Region bukmacherów z adresu IP (właściciel, 30.12.2026, 17:58): liczy się tylko kraj, z którego ktoś wchodzi. Język, ustawienia i konto niczego tu nie zmieniają.
// Kraj podaje Cloudflare (request.cf), więc użytkownik nie poda go sam w nagłówku. Kraj bez naszych bukmacherów, nieznany i sieć Tor: nie wysyłamy ani jednego.
import { COUNTRY_BOOKS, countryOf, HOME_COUNTRY, type Country } from "./bookmakers";
/** Kraje, dla których mamy licencjonowanych bukmacherów. Nowy kraj: wpis tutaj i osobne kursy tego kraju w odpowiedziach. */
export const BOOK_COUNTRIES: Record<string, Country> = { PL: "pl", DE: "de", ES: "es", PT: "pt", IT: "it" };
export function bookRegion(request: Request): Country | null {
  const c = (request as { cf?: { country?: unknown } }).cf?.country; return typeof c === "string" && Object.hasOwn(BOOK_COUNTRIES, c) ? BOOK_COUNTRIES[c]! : null;
}
// Alerty na Telegramie (właściciel, 30.12.2026, 20:51): bukmacher i kurs z kraju wybranego w ustawieniach strony, bo Telegram nie zna adresu IP. Nowy kraj: wpis tutaj i jego kursy w alertach.
const SETTING_COUNTRIES: Record<string, Country> = { pl: "pl", de: "de", es: "es", pt: "pt", it: "it" };
/** „pl-PL” baza wpisuje sama każdemu nowemu kontu, więc to nie wybór: wtedy liczy się kraj ostatniego wejścia na stronę. */
export function alertRegion(locale: unknown, lastVisit: Country | null): Country | null {
  if (typeof locale !== "string" || !locale || locale === "pl-PL") return lastVisit; return Object.hasOwn(SETTING_COUNTRIES, locale) ? SETTING_COUNTRIES[locale]! : null;
}
const NAMES = new Set(["provider", "odds_source", "odds_provider", "first_mover"]), LISTS = new Set(["books", "bookmakers", "quotes"]);
/** Siatka bezpieczeństwa dla każdej odpowiedzi poza panelem: bez nazw bukmacherów i ich list, także w polach dodanych kiedyś. */
export function withoutBooks<T>(v: T): T {
  if (Array.isArray(v)) return v.map(withoutBooks) as T; if (!v || typeof v !== "object" || typeof (v as any).toJSON === "function") return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, NAMES.has(k) ? null : LISTS.has(k) ? [] : withoutBooks(x)])) as T;
}
const EVERY = new Set(Object.values(COUNTRY_BOOKS).flat());
/** Odpowiedź dla kraju poza Polską: zostają tylko firmy z tego kraju. Wpis innej firmy znika z listy, a jej nazwa z pola (właściciel, 31.12.2026). */
export function onlyBooks<T>(v: T, country: Country): T {
  const mine = COUNTRY_BOOKS[country], foreign = (x: any) => x && typeof x === "object" && typeof x.provider === "string" && EVERY.has(x.provider) && !mine.includes(x.provider);
  const walk = (x: any): any => {
    if (Array.isArray(x)) return x.filter((y) => !foreign(y)).map(walk); if (!x || typeof x !== "object" || typeof x.toJSON === "function") return x;
    return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, NAMES.has(k) && !(typeof y === "string" && mine.includes(y)) && !(k === "first_mover" && y && !foreign(y)) ? null : walk(y)]));
  };
  return walk(v);
}
/** Co wolno wysłać do kraju: Polska wszystko, inny kraj z bukmacherami tylko swoje firmy, pozostałe żadnej. */
export const forRegion = <T>(v: T, country: Country | null): T => (country === HOME_COUNTRY ? v : country ? onlyBooks(v, country) : withoutBooks(v));
/** Kraj zapisany przy koncie z Telegramem (bot_state). */
export const savedRegion = (v: unknown): Country | null => countryOf(v);
// „Fortuna Düsseldorf” to klub, a nie bukmacher.
const NAMED = /(?<![\p{L}\d])(?:STS|[Ss]uper[Bb]et\p{L}*|SUPERBET|[Bb]etclic\p{L}*|BETCLIC|L[Vv] ?B[Ee][Tt]|B(?:ETFAN|et[Ff]an)\p{L}*|eFortun\p{L}+|F(?:ORTUNA|ortun\p{L}+)(?!\s+\p{Lu}))(?![\p{L}\d])/u;
const without = (bad: RegExp) => (text: unknown) => typeof text !== "string" || !bad.test(text) ? text : text.split("\n").map((l) => l.split(/(?<=[.!?…])\s+(?=[\p{Lu}„"])/u).filter((s) => !bad.test(s)).join(" ")).join("\n").replace(/\n{3,}/g, "\n\n").trim() || null;
const PRICES = new Set(["odds", "odds_observed_at", "publication_odds"]), noPrices = (o: Record<string, any>) => Object.fromEntries(Object.entries(o).filter(([k]) => !PRICES.has(k)));
/** Analiza bez zdań, w których pada nazwa bukmachera. */
export const textWithoutBooks = without(NAMED);
// Zdania o kursach w sześciu językach strony. „Konkurs” i „rekurs” to nie kurs.
const textWithoutPrices = without(/(?<!\p{L})(?:kurs(?:y|u|ów|em|ami|ie|om|ach)?|odds|quoten?|cuotas?|quot[ae]|cotaç(?:ão|ões))(?!\p{L})/iu);
// Poza krajami z bukmacherami (właściciel, 30.12.2026, 23:09): Value Bets nie ma. Od 31.12.2026, 17:23 typ i Market Edge mają najwyższy kurs ze wszystkich firm w bazie, a Dropping odds sam średni spadek, zawsze bez nazwy firmy.
/** Najwyższy obecny kurs bez nazwy firmy (właściciel, 31.12.2026, 17:23 i 17:33): każdy poza adminem: w kraju z bukmacherami od firm z tego kraju, w pozostałych ze wszystkich firm w bazie.
 *  Przy co najmniej trzech firmach kurs o ponad 25% wyższy od środkowego pomijamy, bo to zwykle pomyłka. */
export function topOdds(list: Array<{ odds: unknown; open?: unknown }>): { odds: number; open?: number } | null {
  const all = list.map((q) => ({ odds: Number(q.odds), open: Number(q.open) })).filter((q) => q.odds > 1).sort((a, b) => b.odds - a.odds); if (!all.length) return null;
  const n = all.length, mid = n % 2 ? all[n >> 1]!.odds : (all[n / 2 - 1]!.odds + all[n / 2]!.odds) / 2, top = n < 3 ? all[0]! : all.find((q) => q.odds <= mid * 1.25)!;
  return { odds: top.odds, ...(top.open > 1 ? { open: top.open } : {}) };
}
/** To samo z kursów typu; kilka list, gdy bierzemy firmy z kilku krajów. Każda firma raz, bo Betclic czy Betano są w kilku krajach. */
export function referenceOdds(...markets: Array<Record<string, any> | null | undefined>): number | null {
  const seen = new Map<string, unknown>(); for (const m of markets) for (const b of Array.isArray(m?.books) ? m.books : []) if (!seen.has(b.provider)) seen.set(b.provider, b?.current);
  const best = markets.map((m) => Number(m?.best?.odds)).filter((v) => v > 1); return topOdds([...seen.values()].map((odds) => ({ odds })))?.odds ?? (best.length ? Math.max(...best) : null);
}
/** Market Edge bez bukmacherów: zakład, szanse, różnica i najwyższy kurs. */
export function edgeWithoutBooks({ odds, provider: _provider, quotes, books: _books, ...rest }: Record<string, any>): Record<string, any> { return { ...rest, ...topOdds(quotes?.length ? quotes : [{ odds }]) }; }
/** Spadek średniego kursu u wszystkich bukmacherów, którzy mają ten zakład, także tych, którzy kursu nie obniżyli. Bez kursu otwarcia (inna linia) nie ma czego porównać. */
export function averageOdds(d: Record<string, any>): { open: number; now: number } | null {
  const all = [...(d.bookmakers ?? []), ...(d.others ?? [])].filter((b) => Number(b.opening_odds) > 1 && Number(b.current_odds) > 1), mean = (k: string) => all.reduce((s, b) => s + Number(b[k]), 0) / all.length;
  return all.length ? { open: mean("opening_odds"), now: mean("current_odds") } : null;
}
export function averageDrop(d: Record<string, any>): number | null { const a = averageOdds(d); return a ? Number(((1 - a.now / a.open) * 100).toFixed(2)) : null; }
/** Średni kurs otwarcia i obecny: do dymka przy spadku (właściciel, 31.12.2026, 18:04). */
const averages = (d: Record<string, any>) => { const a = averageOdds(d); return a ? { avg_open: Number(a.open.toFixed(2)), avg_odds: Number(a.now.toFixed(2)) } : {}; };
/** Admin: kursy firm jak dotąd, a obok ten sam średni spadek, który widzą wszyscy (właściciel, 31.12.2026, 17:38). */
export const dropsWithAverage = (events: Record<string, any>[]): Record<string, any>[] => events.map((e) => ({ ...e, drops: (e.drops ?? []).map((d: any) => ({ ...d, average: { drop_pct: averageDrop(d), ...averages(d) } })) }));
/** Sam średni spadek, bez kursów i nazw firm (właściciel, 31.12.2026, 17:38); od największego. */
export function dropsWithoutBooks(events: Record<string, any>[]): Record<string, any>[] {
  const top = (e: Record<string, any>) => Number(e.drops[0].best_drop.drop_pct);
  return events.map((e): Record<string, any> => ({ ...e, drops: (e.drops ?? []).map((d: any) => ({ market: d.market, selection: d.selection, bookmaker_count: d.bookmaker_count, best_drop: { drop_pct: averageDrop(d), ...averages(d) } }))
    .filter((d: any) => d.best_drop.drop_pct > 0).sort((a: any, b: any) => b.best_drop.drop_pct - a.best_drop.drop_pct) })).filter((e) => e.drops.length).sort((a, b) => top(b) - top(a));
}
const VOTE_PRICES = new Set(["was", "provider", "gap_pct"]);
/** „Moje typy”: dane z chwili kciuka bez firmy; pozycji z Value Bets nie ma. */
export const mineWithoutBooks = (rows: Record<string, any>[]) => rows.filter((r) => !String(r.id).startsWith("late|")).map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !VOTE_PRICES.has(k) && !(k === "odds" && String(r.id).startsWith("drop|")))));
/** Typ w kraju z własnymi bukmacherami: bieżące kursy jego firm, a bez polskich nazw i kursów. Gdy żadna nie ma tego zakładu, zostaje kurs orientacyjny. */
export function tipAbroad(t: Record<string, any>, local: Record<string, any> | null | undefined, country: Country): Record<string, any> {
  const { reference_odds, ...rest } = tipWithoutBooks(t); return local ? { ...rest, market_odds: onlyBooks(local, country) } : { ...rest, ...(reference_odds ? { reference_odds } : {}) };
}
/** Typ poza regionem: zakład, kciuki, statystyki i analiza zostają, bukmachera i jego kursu nie ma. Kurs orientacyjny (reference_odds) dokłada wcześniej trasa /tips. */
/** home: w Polsce zdania o kursie zostają w analizie, znika tylko to z nazwą bukmachera. */
export function tipWithoutBooks(t: Record<string, any>, home = false): Record<string, any> {
  return withoutBooks({ ...noPrices(t), analysis: home ? textWithoutBooks(t.analysis) : textWithoutPrices(textWithoutBooks(t.analysis)), ...(t.publication_snapshot ? { publication_snapshot: noPrices(t.publication_snapshot) } : {}), market_odds: null });
}
