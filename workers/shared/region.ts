// Region bukmacherów z adresu IP (właściciel, 30.12.2026, 17:58): liczy się tylko kraj, z którego ktoś wchodzi. Język, ustawienia i konto niczego tu nie zmieniają.
// Kraj podaje Cloudflare (request.cf), więc użytkownik nie poda go sam w nagłówku. Kraj bez naszych bukmacherów, nieznany i sieć Tor: nie wysyłamy ani jednego.
import { type Country } from "./bookmakers";
/** Kraje, dla których mamy licencjonowanych bukmacherów. Nowy kraj: wpis tutaj i osobne kursy tego kraju w odpowiedziach. */
export const BOOK_COUNTRIES: Record<string, Country> = { PL: "pl" };
export function bookRegion(request: Request): Country | null {
  const c = (request as { cf?: { country?: unknown } }).cf?.country; return typeof c === "string" && Object.hasOwn(BOOK_COUNTRIES, c) ? BOOK_COUNTRIES[c]! : null;
}
const NAMES = new Set(["provider", "odds_source", "odds_provider", "first_mover"]), LISTS = new Set(["books", "bookmakers", "quotes"]);
/** Siatka bezpieczeństwa dla każdej odpowiedzi poza panelem: bez nazw bukmacherów i ich list, także w polach dodanych kiedyś. */
export function withoutBooks<T>(v: T): T {
  if (Array.isArray(v)) return v.map(withoutBooks) as T; if (!v || typeof v !== "object" || typeof (v as any).toJSON === "function") return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, NAMES.has(k) ? null : LISTS.has(k) ? [] : withoutBooks(x)])) as T;
}
// „Fortuna Düsseldorf” to klub, a nie bukmacher.
const NAMED = /(?<![\p{L}\d])(?:STS|[Ss]uper[Bb]et\p{L}*|SUPERBET|[Bb]etclic\p{L}*|BETCLIC|L[Vv] ?B[Ee][Tt]|B(?:ETFAN|et[Ff]an)\p{L}*|eFortun\p{L}+|F(?:ORTUNA|ortun\p{L}+)(?!\s+\p{Lu}))(?![\p{L}\d])/u;
/** Analiza bez zdań, w których pada nazwa bukmachera. */
export const textWithoutBooks = (text: unknown) => typeof text !== "string" || !NAMED.test(text) ? text : text.split("\n").map((l) => l.split(/(?<=[.!?…])\s+(?=[\p{Lu}„"])/u).filter((s) => !NAMED.test(s)).join(" ")).join("\n").replace(/\n{3,}/g, "\n\n").trim() || null;
/** Typ poza regionem: zakład, kurs z publikacji i analiza zostają; kursów bukmacherów nie ma. */
export function tipWithoutBooks(t: Record<string, any>): Record<string, any> {
  const o = Number(t.publication_snapshot?.odds), m = t.market_odds;
  return withoutBooks({ ...t, analysis: textWithoutBooks(t.analysis), market_odds: o > 1 ? { market: m?.market ?? t.market_key, line: m?.line ?? t.line_value ?? null, side: "A", books: [], best: { provider: null, odds: o }, massive_alert: { active: false, dropped: 0, books: 0, min_books: 3, min_pct: 5 } } : null });
}
