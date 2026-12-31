// Niemieccy bukmacherzy (30.12.2026): jedno zapytanie naraz, przerwa, przedstawiamy się jako owltips. Wyjście przez VPC (EGRESS), jak STS, Fortuna i Betclic.
// Odmowa to nie tylko 403 i 429, także przekierowanie na inną domenę, test antybotowy i strona o blokadzie. Kończy pracę z firmą w tej partii: niczego nie obchodzimy.
export const AGENT = "owltips/1.0 (+https://owltips.app)", GAP_MS = 1500;
export type Fetcher = { fetch(input: string, init?: RequestInit): Promise<Response> };
export type Get = (path: string) => Promise<string>;
const domain = (u: string) => new URL(u).hostname.split(".").slice(-2).join(".");
const BLOCKED = /country blocked|in (ihrem|deinem) land nicht|captcha-delivery|<title>[^<]*(just a moment|attention required|access denied)/i;
/** „HTTP 403” w treści błędu: po tym wspólne trasy i partia rozpoznają odmowę i przestają pytać. Tu treść w bajtach, bo oferta bywa spakowana. */
export function politeBytes(name: string, origin: string, net: Fetcher, gap = GAP_MS, extra: Record<string, string> = {}): (path: string) => Promise<Uint8Array> {
  let last = 0, queue: Promise<unknown> = Promise.resolve();
  const one = async (path: string) => {
    const wait = last + gap - Date.now(); if (wait > 0) await new Promise((r) => setTimeout(r, wait)); last = Date.now();
    const r = await net.fetch(origin + path, { headers: { "accept-language": "de-DE", ...extra, "user-agent": AGENT }, signal: AbortSignal.timeout(25_000) }), bytes = new Uint8Array(await r.arrayBuffer()), start = new TextDecoder().decode(bytes.subarray(0, 20_000));
    const why = r.url && domain(r.url) !== domain(origin) ? "przekierowanie poza serwis" : r.url && /\/(closed|blocked|restricted)\b/i.test(r.url) ? "strona o blokadzie" : r.headers.get("cf-mitigated") ? "test antybotowy" : BLOCKED.test(start) ? "komunikat o blokadzie" : null;
    if (why || !r.ok) { console.warn(JSON.stringify({ event: "germany_refused", name, path: path.split("?")[0], status: r.status, why })); throw new Error(`${name} HTTP ${why ? 403 : r.status}${why ? " (" + why + ")" : ""}`); }
    return bytes;
  };
  return (path) => { const p = queue.then(() => one(path)); queue = p.catch(() => {}); return p; };
}
export function polite(name: string, origin: string, net: Fetcher, gap = GAP_MS, extra: Record<string, string> = {}): Get {
  const get = politeBytes(name, origin, net, gap, extra), utf = new TextDecoder(); return async (path) => utf.decode(await get(path));
}
/** Pamięć jednej instancji: ta sama lista nie jest pobierana dwa razy w ciągu 5 minut. */
export function remember<T>(load: (key: string) => Promise<T>, ms = 300_000) {
  const kept = new Map<string, { at: number; v: Promise<T> }>();
  return (key: string) => { const c = kept.get(key); if (c && Date.now() - c.at < ms) return c.v; const v = load(key); kept.set(key, { at: Date.now(), v }); v.catch(() => kept.delete(key)); return v; };
}
/** Wycina obiekt JSON od nawiasu na pozycji from, licząc nawiasy poza tekstami. */
export function objectAt(text: string, from: number): any {
  let depth = 0, quoted = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === "\\") i++; else if (c === '"') quoted = false; } else if (c === '"') quoted = true; else if (c === "{") depth++; else if (c === "}" && --depth === 0) return JSON.parse(text.slice(from, i + 1));
  }
  throw new Error("ucięty stan strony");
}
/** Czy robots.txt pozwala wszystkim robotom na ten adres: wygrywa najdłuższa pasująca reguła, przy remisie zgoda. */
export function robotsAllow(text: string, path: string): boolean {
  let mine = false, last = "", best = -1, ok = true;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([a-z-]+)\s*:\s*([^#]*?)\s*(#.*)?$/i.exec(line); if (!m) continue; const key = m[1]!.toLowerCase(), rule = m[2]!;
    if (key === "user-agent") { if (last !== "user-agent") mine = false; if (rule === "*") mine = true; last = key; continue; }
    last = key; if (!mine || !rule || (key !== "allow" && key !== "disallow")) continue;
    const end = rule.endsWith("$"), re = (end ? rule.slice(0, -1) : rule).split("*").map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
    if (new RegExp("^" + re + (end ? "$" : "")).test(path) && (rule.length > best || (rule.length === best && key === "allow"))) { best = rule.length; ok = key === "allow"; }
  }
  return ok;
}
/** Przed pierwszym pytaniem czyta robots.txt; adres zamknięty to odmowa, jak HTTP 403. */
export function withRobots(name: string, get: Get): Get {
  let rules: Promise<string> | null = null;
  return async (path) => {
    rules ??= get("/robots.txt").catch((e) => { if (/HTTP (404|410)$/.test(String(e?.message))) return ""; rules = null; throw e; });
    const text = await rules; if (!/^\s*</.test(text) && !robotsAllow(text, path)) throw new Error(`${name} HTTP 403 (robots.txt zamyka ${path.split("?")[0]})`);
    const body = await get(path);
    // Oba źródła oddają wyłącznie JSON: strona HTML w jego miejscu to blokada albo test, choćby z kodem 200.
    if (/^\s*</.test(body)) throw new Error(`${name} HTTP 403 (strona zamiast danych: ${/<title[^>]*>([^<]*)/i.exec(body)?.[1]?.trim().slice(0, 80) || body.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160) || "bez treści: " + body.replace(/\s+/g, " ").slice(0, 600)})`);
    return body;
  };
}
