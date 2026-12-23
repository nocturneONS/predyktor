// TYMCZASOWE (23.12.2026): podgląd kształtu oferty piłkarskiej, żeby dopisać ligi i rynki. Usuwane po wdrożeniu.
const COUNTRY = /anglia|england|szkocja|niemcy|w[lł]ochy|hiszpania|francja|holandia|belgia|portugalia|turcja|grecja|premier league|bundesliga|serie a|laliga|la liga|ligue 1|eredivisie/i;
export const interesting = (s: unknown) => COUNTRY.test(String(s ?? ""));
/** Wszystkie obiekty z nazwą pasującą do krajów/lig: ścieżka + proste pola. */
export function walk(value: unknown, limit = 80): unknown[] {
  const out: unknown[] = []; const stack: Array<[unknown, string, number]> = [[value, "", 0]];
  while (stack.length && out.length < limit) {
    const [v, path, depth] = stack.shift()!;
    if (!v || typeof v !== "object" || depth > 9) continue;
    const entries = Object.entries(v as object);
    const flat = Object.fromEntries(entries.filter(([, x]) => x === null || ["string", "number", "boolean"].includes(typeof x)).slice(0, 14).map(([k, x]) => [k, String(x).slice(0, 80)]));
    if (!Array.isArray(v) && Object.values(flat).some((x) => COUNTRY.test(x) || /^pi[lł]ka no[zż]na$/i.test(x))) out.push({ path: path.slice(-90), ...flat });
    for (const [k, x] of entries) if (x && typeof x === "object") stack.push([x, path + "/" + k, depth + 1]);
  }
  return out;
}
export const clip = (v: unknown, n = 1500) => { const s = typeof v === "string" ? v : JSON.stringify(v); return (s ?? "null").slice(0, n); };
export async function attempt<T>(f: () => Promise<T>): Promise<T | { error: string }> { try { return await f(); } catch (e) { return { error: clip(e instanceof Error ? e.message : String(e), 400) }; } }
