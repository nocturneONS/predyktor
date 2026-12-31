// Jednorazowy podgląd (31.12.2026, zgoda właściciela 12:00): czy strona wpuszcza nasz serwer. Tylko odczyt, bez bazy. robots.txt, strona główna, jedna strona zakładów; stop przy odmowie.
import { AGENT, robotsAllow, type Fetcher } from "../germany/http";
const SITES: Record<string, { home: string; lang: string }> = {
  placard: { home: "https://www.placard.pt/", lang: "pt-PT" }, lebull: { home: "https://www.lebull.pt/", lang: "pt-PT" }, retabet: { home: "https://www.retabet.pt/", lang: "pt-PT" }, goldenpark: { home: "https://www.goldenpark.pt/", lang: "pt-PT" },
  lottomatica: { home: "https://www.lottomatica.it/", lang: "it-IT" }, sisal: { home: "https://www.sisal.it/", lang: "it-IT" }, snai: { home: "https://www.snai.it/", lang: "it-IT" }, goldbet: { home: "https://www.goldbet.it/", lang: "it-IT" },
  hardrock: { home: "https://www.hardrock.bet/", lang: "en-US" }, caesars: { home: "https://sportsbook.caesars.com/", lang: "en-US" }, betrivers: { home: "https://www.betrivers.com/", lang: "en-US" } };
const base = (u: string) => new URL(u).hostname.split(".").slice(-2).join("."), nap = (ms: number) => new Promise((r) => setTimeout(r, ms));
const BLOCK = /country blocked|not available in your (country|region|location)|captcha-delivery|_Incapsula_|request unsuccessful|you have been blocked|px-captcha|<title>[^<]*(just a moment|attention required|access denied|pardon our interruption|forbidden)/i;
export default { async fetch(request: Request, env: { EGRESS: Fetcher; TOKEN?: string }): Promise<Response> {
  if (!env.TOKEN || request.headers.get("authorization") !== "Bearer " + env.TOKEN) return new Response("no", { status: 401 });
  const site = SITES[new URL(request.url).pathname.slice(1)]; if (!site) return new Response("unknown", { status: 404 });
  const steps: any[] = [];
  const get = async (url: string) => {
    if (steps.length) await nap(2500);
    let r: Response; try { r = await env.EGRESS.fetch(url, { headers: { "user-agent": AGENT, "accept-language": site.lang }, signal: AbortSignal.timeout(25_000) }); } catch (e) { steps.push({ url, error: String(e).slice(0, 200) }); return null; }
    const body = await r.text(), at = r.url || url, why = r.headers.get("cf-mitigated") ? "test antybotowy" : BLOCK.exec(body.slice(0, 30_000))?.[0].slice(0, 120) ?? (base(at) !== base(site.home) ? "przekierowanie poza serwis" : null);
    steps.push({ url, at, status: r.status, server: r.headers.get("server"), type: r.headers.get("content-type"), size: body.length, title: /<title[^>]*>([^<]*)/i.exec(body)?.[1]?.trim().slice(0, 120), ...(why ? { why } : {}), ...(r.ok && !why ? {} : { text: body.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300) }) });
    return (r.ok || (r.status === 404 && url.endsWith("/robots.txt"))) && !why ? { at, body, status: r.status } : null;
  };
  const robots = await get(new URL("/robots.txt", site.home).toString()); if (!robots) return Response.json({ verdict: "odmowa", steps });
  const rules = robots.status === 404 || /^\s*</.test(robots.body) ? "" : robots.body, allowed = (u: string) => robotsAllow(rules, new URL(u).pathname + new URL(u).search);
  if (!allowed(site.home)) return Response.json({ verdict: "robots zamyka stronę", rules: rules.slice(0, 2500), steps });
  const home = await get(site.home); if (!home) return Response.json({ verdict: "odmowa", rules: rules.slice(0, 2500), steps });
  const facts = (html: string) => ({ hosts: [...new Set([...html.matchAll(/https?:\\?\/\\?\/([a-z0-9.-]+\.[a-z]{2,})/gi)].map((m) => m[1]!.toLowerCase()))].slice(0, 60), scripts: [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]!).slice(0, 25), data: ["__NEXT_DATA__", "PRELOADED_STATE", "__NUXT__", "ng-state", "kambi", "sbtech", "altenar", "betgenius", "openbet", "digitain", "sportradar"].filter((k) => html.toLowerCase().includes(k.toLowerCase())), api: [...new Set([...html.matchAll(/["'](\/?[a-z0-9_\-\/.:]*(?:api|odds|offering|sportsbook|prematch|palinsesto)[a-z0-9_\-\/.]*)["']/gi)].map((m) => m[1]!))].slice(0, 40) });
  const links = [...new Set([...home.body.matchAll(/href="([^"#]+)"/g)].flatMap((m) => { try { const u = new URL(m[1]!.replace(/&amp;/g, "&"), home.at); return base(u.href) === base(site.home) ? [u.href] : []; } catch { return []; } }))];
  const sport = links.filter((u) => /scommesse|apostas|desporto|sport|futebol|calcio|sportsbook/i.test(u) && !/\.(css|js|png|svg|ico|webp|json|xml)|blog|news|help|regol|promo|responsa|assets|casino/i.test(u) && allowed(u)).sort((a, b) => a.length - b.length);
  const page = sport[0] && sport[0] !== home.at ? await get(sport[0]) : null;
  return Response.json({ verdict: "wpuszcza", rules: rules.slice(0, 2500), steps, home: facts(home.body), links: sport.slice(0, 25), ...(page ? { page: facts(page.body) } : {}) });
} };
