// Mecze z oferty w najbliższych dwóch dniach dla sieci informatorów (30.12.2026): wiadomość o drużynie, która zaraz gra, idzie w poczekalni wyżej. Prywatny plik w R2, bez kursów i typów.
import { TEAM_NAMES } from "../shared/us-drops";
type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<any[]>;
interface Bucket { put(key: string, value: string, options?: any): Promise<unknown> }
export const UPCOMING_KEY = "news/upcoming.json";
export interface Upcoming { sport: string; home: string; away: string; start_at: string }
export function upcomingRows(rows: { sport: string; home: string; away: string; start_at: string | Date }[]): Upcoming[] {
  const seen = new Set<string>();
  return rows.flatMap((r) => { const names = (TEAM_NAMES as Record<string, Record<string, string>>)[r.sport], home = names ? names[r.home] : r.home, away = names ? names[r.away] : r.away, start_at = new Date(r.start_at).toISOString(), k = [r.sport, home, away, start_at.slice(0, 10)].join("|");
    if (!home || !away || seen.has(k)) return []; seen.add(k); return [{ sport: r.sport, home, away, start_at }]; });
}
export async function saveUpcoming(sql: Sql, bucket: Bucket): Promise<number> {
  // Piłka: wszystkie zapisy nazw u bukmacherów, bo źródła piszą je różnie.
  const rows = await sql`SELECT 'football' AS sport, home, away, start_at FROM public.football_matches WHERE start_at BETWEEN now() AND now() + interval '50 hours'
    UNION SELECT 'nba', home, away, start_at FROM public.nba_matches WHERE start_at BETWEEN now() AND now() + interval '50 hours'
    UNION SELECT 'nhl', home, away, start_at FROM public.nhl_matches WHERE start_at BETWEEN now() AND now() + interval '50 hours'
    UNION SELECT 'nfl', home, away, start_at FROM public.nfl_matches WHERE start_at BETWEEN now() AND now() + interval '50 hours'
    UNION SELECT 'euroleague', home, away, start_at FROM public.euroleague_matches WHERE start_at BETWEEN now() AND now() + interval '50 hours'
    UNION SELECT 'cs2', home, away, start_at FROM public.cs2_matches WHERE start_at BETWEEN now() AND now() + interval '50 hours' ORDER BY 4 LIMIT 3000`;
  const items = upcomingRows(rows as any); await bucket.put(UPCOMING_KEY, JSON.stringify({ generated_at: new Date().toISOString(), items }), { httpMetadata: { contentType: "application/json; charset=utf-8" } }); return items.length;
}
