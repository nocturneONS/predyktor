/** Kraj, z którego strony czytamy firmę; domyślnie Niemcy. Nazwa dostawcy w bazie to firma i kraj: „williamhill_es”. */
export const LAND: Record<string, string> = { williamhill: "es", polymarket: "us", fanatics: "us", placard: "pt", solverde: "pt" };
export const land = (book: string) => LAND[book] ?? "de";
// Niemieckie nazwy krajów i lig na te, które zna wspólny odczyt (shared/football.ts).
export const COUNTRY: Record<string, string> = { England: "Anglia", Schottland: "Szkocja", Deutschland: "Niemcy", Italien: "Włochy", Spanien: "Hiszpania", Frankreich: "Francja", Niederlande: "Holandia", Belgien: "Belgia", Portugal: "Portugalia", "Türkei": "Turcja", Griechenland: "Grecja", USA: "USA" };
export const league = (country: string, name: string): { country: string; tournament: string } => ({ country: COUNTRY[country] ?? country, tournament: country === "Belgien" && /^(1A|Jupiler) Pro League$/.test(name) ? "Pro League" : name.trim() });
/** Rynek spoza listy przechodzi z dopiskiem „de:”: widać go w podglądzie, nigdy w zapisie. */
export const unknown = (label: string) => "de: " + label;
export const signed = (n: number) => (n > 0 ? "+" : "") + n;
export type Kind = "football" | "nba" | "nhl" | "nfl" | "euroleague";
/** Wspólne polskie nazwy rynków z dogrywką dla lig amerykańskich i Euroligi. */
export const US: Record<Exclude<Kind, "football">, { winner: string; handicap: string; total: string }> = {
  nba: { winner: "Zwycięzca meczu z dogrywką", handicap: "Handicap z dogrywką", total: "Liczba punktów z dogrywką" }, nfl: { winner: "Zwycięzca meczu z dogrywką", handicap: "Handicap z dogrywką", total: "Liczba punktów z dogrywką" },
  euroleague: { winner: "Zwycięzca meczu z dogrywką", handicap: "Handicap z dogrywką", total: "Liczba punktów z dogrywką" }, nhl: { winner: "Zwycięzca meczu", handicap: "Handicap (z dogrywką)", total: "Liczba goli (z dogrywką)" } };
