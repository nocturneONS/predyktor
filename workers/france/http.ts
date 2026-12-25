export const AGENT = "owltips/1.0 (+https://owltips.app)", GAP_MS = 1500;
/** Jedno zapytanie naraz na bukmachera, z przerwą. Odmowa (403, 429) kończy pracę: niczego nie obchodzimy. */
export function polite(name: string, gap = GAP_MS) {
  let last = 0;
  return async (url: string, headers: Record<string, string> = {}): Promise<string> => {
    const wait = last + gap - Date.now(); if (wait > 0) await new Promise((r) => setTimeout(r, wait)); last = Date.now();
    const r = await fetch(url, { headers: { "accept-language": "fr-FR", "user-agent": AGENT, ...headers }, signal: AbortSignal.timeout(25_000) });
    if (!r.ok) { console.warn(JSON.stringify({ event: "france_refused", name, status: r.status, server: r.headers.get("server"), mitigated: r.headers.get("cf-mitigated"), body: (await r.text()).replace(/<(script|style)[\s\S]*?<\/\1>|<[^>]*>/g, " ").replace(/\s+/g, " ").slice(0, 400) })); throw new Error(name + " HTTP " + r.status); }
    return r.text();
  };
}
export const base = (provider: string) => ({ provider, role: "predyktor_france_ingest" as const });
