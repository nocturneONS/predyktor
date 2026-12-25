// Kraj bukmachera (25.12.2026). Tabela public.bookmakers mówi, który dostawca należy do którego kraju; kursy łączymy tylko w obrębie jednego.
// Każde zapytanie, które zbiera kursy wielu bukmacherów, ma warunek: provider IN (SELECT provider FROM public.bookmakers WHERE country = … AND active).
export type Country = "pl" | "fr";
export const HOME_COUNTRY: Country = "pl";
/** Kraj z adresu (?country=fr) albo z ustawień konta. Nieznany = Polska. */
export const countryOf = (v: unknown): Country => (v === "fr" ? "fr" : HOME_COUNTRY);
/** Gotowe porównania w R2: Polska pod dotychczasowym adresem, inny kraj w osobnym katalogu (value/fr/…). */
export const countryKey = (key: string, country: Country) => (country === HOME_COUNTRY ? key : key.replace(/^value\//, "value/" + country + "/"));
