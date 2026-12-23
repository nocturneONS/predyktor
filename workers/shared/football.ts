// Piłka nożna we wspólnym mechanizmie kursów: każdy bukmacher odczytuje ofertę po swojemu, zapis jest jeden.

export type Pick = "home" | "draw" | "away" | "over25" | "under25" | "btts_yes" | "btts_no";
export type Price = { pick: Pick; price: number | null };
export type FootballMatch = { id: string; league: string; tournament: string; start: string; home: string; away: string };
export type FootballRead = { match: FootballMatch; prices: Price[] };

export const FOOTBALL_LEAGUES = new Set(["B1", "D1", "E0", "E1", "F1", "G1", "I1", "N1", "P1", "SC0", "SP1", "T1"]);
export const FOOTBALL_BATCH = 5;

export function validFootballRefs(value: unknown): FootballMatch[] {
  if (!Array.isArray(value) || !value.length || value.length > FOOTBALL_BATCH) throw new Error("matches must contain 1 to " + FOOTBALL_BATCH + " references");
  return value.map((m, i) => {
    const text = (k: string) => typeof m?.[k] === "string" && m[k].trim().length > 0 && m[k].length <= 120;
    if (!["id", "tournament", "home", "away"].every(text) || !FOOTBALL_LEAGUES.has(m.league) || !(Date.parse(m.start) > 0)) throw new Error("invalid_match_reference at index " + i);
    return { id: m.id, league: m.league, tournament: m.tournament, start: m.start, home: m.home, away: m.away };
  });
}

/** Baza zapamiętuje pierwszy kurs i tylko zmiany; kurs zdjęty z oferty oznacza jako nieaktywny. */
export async function saveFootballOdds(client: Queryable, provider: string, reads: FootballRead[]): Promise<{ matches: number; prices: number; changed: number }> {
  const { rows } = await client.query("SELECT * FROM public.football_save_odds($1, $2::jsonb)", [provider, JSON.stringify(reads)]);
  return { matches: Number(rows[0]?.matches ?? 0), prices: Number(rows[0]?.prices ?? 0), changed: Number(rows[0]?.changed ?? 0) };
}
type Queryable = { query: (text: string, values: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> };
