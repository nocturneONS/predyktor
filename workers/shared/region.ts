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
// Poza krajami z bukmacherami (właściciel, 30.12.2026, 23:09): typ ma kurs orientacyjny, Dropping odds sam procent, Market Edge samą różnicę, a Value Bets nie ma. Nigdy nie wysyłamy nazwy firmy ani jej własnego kursu.
/** Czy wolno pokazać kurs orientacyjny. Włochy mają od 31.12.2026 własnych bukmacherów (właściciel), ale kursu orientacyjnego bez nazwy firmy nadal nie; kraj nieznany i sieć Tor też, bo mogą być Włochami. */
export function showsReferenceOdds(request: Request): boolean {
  const c = (request as { cf?: { country?: unknown } }).cf?.country; return typeof c === "string" && /^[A-Z]{2}$/.test(c) && c !== "XX" && c !== "IT";
}
/** Średnia bieżących kursów bukmacherów jednego kraju. Gdy podłączymy firmy z USA, liczymy z nich, a z innego kraju tylko w razie braku. */
export function referenceOdds(market: Record<string, any> | null | undefined): number | null {
  const odds = (Array.isArray(market?.books) ? market.books : []).map((b: any) => Number(b?.current)).filter((v: number) => v > 1), one = Number(market?.best?.odds);
  return odds.length ? Number((odds.reduce((s: number, v: number) => s + v, 0) / odds.length).toFixed(2)) : one > 1 ? one : null;
}
/** Market Edge bez kursów i bukmacherów: zostaje zakład, szanse i różnica. */
export function edgeWithoutBooks({ odds: _odds, provider: _provider, quotes: _quotes, books: _books, ...rest }: Record<string, any>): Record<string, any> { return rest; }
/** Spadek średniego kursu u wszystkich bukmacherów, którzy mają ten zakład, także tych, którzy kursu nie obniżyli. Bez kursu otwarcia (inna linia) nie ma czego porównać. */
export function averageDrop(d: Record<string, any>): number | null {
  const all = [...(d.bookmakers ?? []), ...(d.others ?? [])].filter((b) => Number(b.opening_odds) > 1 && Number(b.current_odds) > 1), sum = (k: string) => all.reduce((s, b) => s + Number(b[k]), 0);
  return all.length ? Number(((1 - sum("current_odds") / sum("opening_odds")) * 100).toFixed(2)) : null;
}
/** Te same zakłady co w Polsce, od największego średniego spadku. */
export function dropsWithoutBooks(events: Record<string, any>[]): Record<string, any>[] {
  const top = (e: Record<string, any>) => Number(e.drops[0].best_drop.drop_pct);
  return events.map((e): Record<string, any> => ({ ...e, drops: (e.drops ?? []).map((d: any) => ({ market: d.market, selection: d.selection, bookmaker_count: d.bookmaker_count, best_drop: { drop_pct: averageDrop(d) } }))
    .filter((d: any) => d.best_drop.drop_pct > 0).sort((a: any, b: any) => b.best_drop.drop_pct - a.best_drop.drop_pct) })).filter((e) => e.drops.length).sort((a, b) => top(b) - top(a));
}
const VOTE_PRICES = new Set(["odds", "was", "provider", "gap_pct"]);
/** „Moje typy”: dane z chwili kciuka bez kursu i firmy; pozycji z Value Bets nie ma. */
export const mineWithoutBooks = (rows: Record<string, any>[]) => rows.filter((r) => !String(r.id).startsWith("late|")).map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !VOTE_PRICES.has(k))));
/** Typ w kraju z własnymi bukmacherami: bieżące kursy jego firm, a bez polskich nazw i kursów. Gdy żadna nie ma tego zakładu, zostaje kurs orientacyjny. */
export function tipAbroad(t: Record<string, any>, local: Record<string, any> | null | undefined, country: Country): Record<string, any> {
  const { reference_odds, ...rest } = tipWithoutBooks(t); return local ? { ...rest, market_odds: onlyBooks(local, country) } : { ...rest, ...(reference_odds ? { reference_odds } : {}) };
}
/** Typ poza regionem: zakład, kciuki, statystyki i analiza zostają, bukmachera i jego kursu nie ma. Kurs orientacyjny (reference_odds) dokłada wcześniej trasa /tips. */
export function tipWithoutBooks(t: Record<string, any>): Record<string, any> {
  return withoutBooks({ ...noPrices(t), analysis: textWithoutPrices(textWithoutBooks(t.analysis)), ...(t.publication_snapshot ? { publication_snapshot: noPrices(t.publication_snapshot) } : {}), market_odds: null });
}
