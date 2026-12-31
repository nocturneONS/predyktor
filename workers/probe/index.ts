// Jednorazowy podgląd (31.12.2026, zgoda właściciela 12:00): czy strona wpuszcza nasz serwer. Tylko odczyt, bez bazy. robots.txt, strona główna, jedna strona zakładów; stop przy odmowie.
import { AGENT, robotsAllow, type Fetcher } from "../germany/http";
type Step = { u: string; find?: string };
const PLAN: Record<string, { lang: string; steps: Step[] }> = {
  sportium: { lang: "es-ES", steps: [{ u: "https://www.sportium.es/", find: "api|condiciones|terminos|cuotas|widget|blocked|kambi|altenar|sbtech" }] },
  versus: { lang: "es-ES", steps: [{ u: "https://www.versus.es/", find: "api|condiciones|terminos|cuotas|widget|blocked|kambi|altenar|sbtech" }] },
  interwetten: { lang: "es-ES", steps: [{ u: "https://www.interwetten.es/", find: "api|condiciones|terminos|cuotas|widget|blocked|kambi|altenar|sbtech" }] },
  codere: { lang: "es-ES", steps: [{ u: "https://www.codere.es/", find: "api|condiciones|terminos|cuotas|widget|blocked|kambi|altenar|sbtech" }] },
  luckia: { lang: "es-ES", steps: [{ u: "https://www.luckia.es/", find: "api|condiciones|terminos|cuotas|widget|blocked|kambi|altenar|sbtech" }] },
  speedybet: { lang: "es-ES", steps: [{ u: "https://www.speedybet.es/", find: "api|condiciones|terminos|cuotas|widget|blocked|kambi|altenar|sbtech" }] } };
const base = (u: string) => new URL(u).hostname.split(".").slice(-2).join("."), nap = (ms: number) => new Promise((r) => setTimeout(r, ms));
const BLOCK = /country blocked|not available in your (country|region|location)|captcha-delivery|_Incapsula_|request unsuccessful|you have been blocked|px-captcha|<title>[^<]*(just a moment|attention required|access denied|pardon our interruption|forbidden)/i;
export default { async fetch(request: Request, env: { EGRESS: Fetcher; TOKEN?: string }): Promise<Response> {
  if (!env.TOKEN || request.headers.get("authorization") !== "Bearer " + env.TOKEN) return new Response("no", { status: 401 });
  const plan = PLAN[new URL(request.url).pathname.slice(1)]; if (!plan) return new Response("unknown", { status: 404 });
  const out: any[] = [], rules = new Map<string, string>();
  const get = async (u: string, find?: string) => {
    if (out.length) await nap(2500);
    try {
      const r = await env.EGRESS.fetch(u, { headers: { "user-agent": AGENT, "accept-language": plan.lang }, signal: AbortSignal.timeout(25_000) }), body = await r.text(), at = r.url || u;
      const why = r.headers.get("cf-mitigated") ? "test antybotowy" : r.headers.get("x-amzn-waf-action") ?? BLOCK.exec(body.slice(0, 30_000))?.[0].slice(0, 120) ?? (base(at) !== base(u) ? "przekierowanie poza serwis" : null);
      const hits = find ? [...new Set([...body.matchAll(new RegExp(".{0,120}(?:" + find + ").{0,420}", "gi"))].map((m) => m[0]))].slice(0, 40) : [];
      out.push({ u, at, status: r.status, server: r.headers.get("server"), type: r.headers.get("content-type"), size: body.length, ...(why ? { why } : {}), head: body.slice(0, find ? 700 : 1800), hits }); return (r.ok || (r.status === 404 && u.endsWith("/robots.txt"))) && !why ? { body, status: r.status } : null;
    } catch (e) { out.push({ u, error: String(e).slice(0, 200) }); return null; }
  };
  for (const s of plan.steps) {
    const host = new URL(s.u).origin;
    if (!rules.has(host)) { const r = await get(host + "/robots.txt"); if (!r) return Response.json({ verdict: "odmowa", out }); rules.set(host, r.status === 404 || /^\s*</.test(r.body) ? "" : r.body); if (s.u.endsWith("/robots.txt")) continue; }
    const p = new URL(s.u); if (s.u.endsWith("/robots.txt")) continue; if (!robotsAllow(rules.get(host)!, p.pathname + p.search)) { out.push({ u: s.u, why: "robots.txt zamyka" }); return Response.json({ verdict: "robots", out }); }
    if (!(await get(s.u, s.find))) return Response.json({ verdict: "odmowa", out });
  }
  return Response.json({ verdict: "wpuszcza", out });
} };
