// Kraj bukmachera (25.12.2026). Tabela public.bookmakers mówi, który dostawca należy do którego kraju; kursy łączymy tylko w obrębie jednego.
// Każde zapytanie, które zbiera kursy wielu bukmacherów, ma warunek: provider IN (SELECT provider FROM public.bookmakers WHERE country = … AND active).
// Ta sama marka może mieć kilka krajów (właściciel, 31.12.2026): kursy pobieramy raz i pokazujemy wszędzie, gdzie marka ma licencję.
export type Country = "pl" | "de" | "es" | "pt" | "it";
export const HOME_COUNTRY: Country = "pl";
/** Firmy pokazywane w kraju: ta sama lista co czynne wiersze w public.bookmakers (pilnuje tego test). Serwer nie wyśle do kraju nazwy spoza niej. */
export const COUNTRY_BOOKS: Record<Country, readonly string[]> = {
  pl: ["betclic", "betfan", "efortuna", "lvbet", "sts", "superbet"],
  de: ["winamax_de", "betano_de", "betway_de", "sportingbet_de", "bet365_de", "bwin_de"],
  es: ["williamhill_es", "bet365_de", "betway_de", "winamax_de", "bwin_de"],
  pt: ["betano_de", "betclic", "placard_pt", "solverde_pt", "bwin_de"],
  it: ["bet365_de", "winamax_de", "williamhill_es", "bwin_de"],
};
export const COUNTRIES = Object.keys(COUNTRY_BOOKS) as Country[];
export const ABROAD = COUNTRIES.filter((c) => c !== HOME_COUNTRY);
/** „all”: spadki liczone z firm ze wszystkich krajów, dla krajów, w których nie mamy bukmacherów. */
export type Scope = Country | "all";
export const countryOf = (v: unknown): Country | null => (typeof v === "string" && Object.hasOwn(COUNTRY_BOOKS, v) ? v as Country : null);
/** Gotowe porównania w R2: Polska pod dotychczasowym adresem, inny kraj w osobnym katalogu (value/de/…). */
export const countryKey = (key: string, scope: Scope) => (scope === HOME_COUNTRY ? key : key.replace("/", "/" + scope + "/"));
/** Wiersze kraju; dla „all” wszystkich krajów razem, każda firma raz. */
export async function scoped<T extends { provider: string; id: string }>(scope: Scope, load: (country: Country) => Promise<T[]>): Promise<T[]> {
  if (scope !== "all") return load(scope);
  const seen = new Map<string, string>(), out: T[] = [];
  for (const c of COUNTRIES) for (const r of await load(c)) { const from = seen.get(r.provider) ?? (seen.set(r.provider, c), c); if (from === c) out.push(r); }
  return out;
}
