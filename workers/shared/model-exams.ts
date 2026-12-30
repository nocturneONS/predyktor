// Wyniki egzaminów silników: mecze, których model nie widział przy uczeniu ani strojeniu. Liczby z raportów nfl/report.json, euroleague/report.json, cs2/report.json, f1/report.json (gałąź main) i z suchego modelu NHL.
// rule: zakłady spełniające zasady propozycji (5 pp, kurs 1,50-3,50) na dawnych kursach zamknięcia. W NHL znamy tylko szanse bez marży, więc zwrot liczymy z typową marżą 4,5%.
import type { ModelSport } from "./model-rule";
export type Exam = { period: string; matches: number; accuracy: number | null; bookmakers: number | null; rule: { bets: number; model: number; bookmakers: number; happened: number; return_pct: number } | null; verdict: "worse" | "unproven" | "no_odds"; note: string };
export const EXAMS: Record<ModelSport, Exam> = {
  euroleague: { period: "10.2024–12.2026", matches: 922, accuracy: 63.4, bookmakers: null, rule: null, verdict: "no_odds", note: "Gospodarze wygrali 61% tych meczów, więc model wie niewiele więcej. Podawane szanse są trochę za wysokie (mówił średnio 66%, było 63%). Nie mamy dawnych kursów do porównania." },
  nhl: { period: "10.2025–12.2026", matches: 2012, accuracy: 55.7, bookmakers: 57.2, rule: { bets: 392, model: 57.1, bookmakers: 49.8, happened: 51.0, return_pct: -1.8 }, verdict: "unproven", note: "Blisko kursów, ale po marży bez zysku." },
  nfl: { period: "2022–12.2026", matches: 1374, accuracy: 64.5, bookmakers: 67.8, rule: { bets: 500, model: 53.4, bookmakers: 43.3, happened: 40.0, return_pct: -11.7 }, verdict: "worse", note: "Gdy model nie zgadzał się z kursami, rację mieli bukmacherzy. Liczby dotyczą zwycięzcy meczu; zakłady na zawodników mają osobny egzamin: szanse się sprawdzają, dawnych kursów nie ma." },
  cs2: { period: "01–12.2026", matches: 11070, accuracy: 65.3, bookmakers: null, rule: null, verdict: "no_odds", note: "Podawane szanse się sprawdzają (mówił 62%, było 62%), ale nie mamy dawnych kursów do porównania." },
  f1: { period: "2024–2026", matches: 71, accuracy: null, bookmakers: null, rule: null, verdict: "no_odds", note: "Podium, top 2, 4, 5, 6, 8 i 10 oraz pojedynki w wyścigu i kwalifikacjach. Podawane szanse na ogół się sprawdzają, ale nie mamy dawnych kursów do porównania." },
};
