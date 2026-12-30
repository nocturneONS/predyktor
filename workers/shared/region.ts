// Region bukmacherów z adresu IP (właściciel, 30.12.2026, 17:58): liczy się tylko kraj, z którego ktoś wchodzi. Język, ustawienia i konto niczego tu nie zmieniają.
// Kraj podaje Cloudflare (request.cf), więc użytkownik nie poda go sam w nagłówku. Kraj bez naszych bukmacherów, nieznany i sieć Tor: nie wysyłamy ani jednego.
import { type Country } from "./bookmakers";
/** Kraje, dla których mamy licencjonowanych bukmacherów. Nowy kraj: wpis tutaj i osobne kursy tego kraju w odpowiedziach. */
export const BOOK_COUNTRIES: Record<string, Country> = { PL: "pl" };
export function bookRegion(request: Request): Country | null {
  const c = (request as { cf?: { country?: unknown } }).cf?.country; return typeof c === "string" && Object.hasOwn(BOOK_COUNTRIES, c) ? BOOK_COUNTRIES[c]! : null;
}
// Alerty na Telegramie (właściciel, 30.12.2026, 20:51): bukmacher i kurs z kraju wybranego w ustawieniach strony, bo Telegram nie zna adresu IP. Nowy kraj: wpis tutaj i jego kursy w alertach.
const SETTING_COUNTRIES: Record<string, Country> = { pl: "pl" };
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
// „Fortuna Düsseldorf” to klub, a nie bukmacher.
const NAMED = /(?<![\p{L}\d])(?:STS|[Ss]uper[Bb]et\p{L}*|SUPERBET|[Bb]etclic\p{L}*|BETCLIC|L[Vv] ?B[Ee][Tt]|B(?:ETFAN|et[Ff]an)\p{L}*|eFortun\p{L}+|F(?:ORTUNA|ortun\p{L}+)(?!\s+\p{Lu}))(?![\p{L}\d])/u;
const without = (bad: RegExp) => (text: unknown) => typeof text !== "string" || !bad.test(text) ? text : text.split("\n").map((l) => l.split(/(?<=[.!?…])\s+(?=[\p{Lu}„"])/u).filter((s) => !bad.test(s)).join(" ")).join("\n").replace(/\n{3,}/g, "\n\n").trim() || null;
const PRICES = new Set(["odds", "odds_observed_at", "publication_odds"]), noPrices = (o: Record<string, any>) => Object.fromEntries(Object.entries(o).filter(([k]) => !PRICES.has(k)));
/** Analiza bez zdań, w których pada nazwa bukmachera. */
export const textWithoutBooks = without(NAMED);
// Zdania o kursach w sześciu językach strony. „Konkurs” i „rekurs” to nie kurs.
const textWithoutPrices = without(/(?<!\p{L})(?:kurs(?:y|u|ów|em|ami|ie|om|ach)?|odds|quoten?|cuotas?|quot[ae]|cotaç(?:ão|ões))(?!\p{L})/iu);
/** Typ poza regionem: zakład, kciuki, statystyki i analiza zostają, kursu i bukmachera nie ma (właściciel, 30.12.2026, 20:42): typ jest wszędzie ten sam, a kurs zależy od kraju. */
export function tipWithoutBooks(t: Record<string, any>): Record<string, any> {
  return withoutBooks({ ...noPrices(t), analysis: textWithoutPrices(textWithoutBooks(t.analysis)), ...(t.publication_snapshot ? { publication_snapshot: noPrices(t.publication_snapshot) } : {}), market_odds: null });
}
