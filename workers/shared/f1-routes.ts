// Formuła 1: na razie podgląd oferty (tylko odczyt), żeby poznać układ danych u każdego bukmachera (właściciel, 29.12.2026, 20:15).
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
export const clip = (v: unknown, n = 2500): string => { const s = typeof v === "string" ? v : JSON.stringify(v) ?? ""; return s.length > n ? s.slice(0, n) + "…" : s; };
export type F1Probe = (q: URLSearchParams) => Promise<unknown>;
export async function f1Routes(request: Request, url: URL, provider: string, probe: F1Probe): Promise<Response | null> {
  if (url.pathname !== "/f1/probe") return null; if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  try { return json({ provider, probe: await probe(url.searchParams) }); } catch (e) { return json({ provider, error: (e instanceof Error ? e.message : String(e)).slice(0, 400) }, 502); }
}
