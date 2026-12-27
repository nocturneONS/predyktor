// Statystyki strony (25.12.2026): własne, bez cookies i bez narzędzi z zewnątrz. Dane w D1 predyktor-site-stats, widzi je tylko admin.
// Osobę w danym dniu rozpoznaje skrót z adresu IP, przeglądarki i losowej soli. Sól znika następnego dnia, więc skrótu nie da się odtworzyć
// ani połączyć między dniami. Adresu IP nie zapisujemy. Ruch redakcji (admin, moderator, redaktor) pomija strona.
export const SECTIONS = ["news", "post", "statistics", "strategies", "calculators", "rankings", "community", "market-edge", "value", "dropping", "tips", "premium", "settings", "help", "login", "start"] as const;
const PLANS = ["guest", "free", "premium"], VISIT_GAP = 30 * 60e3, KEEP_DAYS = 365, DAILY_CAP = 15000, MAX_VIEW_MS = 60 * 60e3;
const BOT = /bot|crawl|spider|slurp|headless|lighthouse|preview|synthetic|monitor|curl|wget|python|axios|node-fetch|go-http/i;
type Row = Record<string, any>;
export const warsawDay = (t: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw" }).format(t);

const NAMED: Array<[RegExp, string]> = [[/(^|\.)google\./, "Google"], [/(^|\.)bing\.com$/, "Bing"], [/(^|\.)duckduckgo\.com$/, "DuckDuckGo"], [/(^|\.)(x|twitter)\.com$|^t\.co$/, "X"], [/(^|\.)facebook\.com$|^fb\.me$/, "Facebook"],
  [/(^|\.)instagram\.com$/, "Instagram"], [/(^|\.)reddit\.com$/, "Reddit"], [/(^|\.)(discord\.com|discord\.gg|discordapp\.com)$/, "Discord"], [/(^|\.)(t\.me|telegram\.org)$/, "Telegram"], [/(^|\.)(youtube\.com|youtu\.be)$/, "YouTube"], [/(^|\.)tiktok\.com$/, "TikTok"],
  [/(^|\.)(chatgpt\.com|openai\.com)$/, "ChatGPT"], [/(^|\.)claude\.ai$/, "Claude"], [/(^|\.)perplexity\.ai$/, "Perplexity"]];
/** Skąd przyszło wejście: oznaczenie w linku (utm_source), potem strona polecająca. */
export function sourceOf(ref: unknown, utm: unknown): string {
  const tag = String(utm ?? "").toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 40); if (tag) return tag;
  let host = ""; try { host = new URL(String(ref ?? "")).hostname.toLowerCase().replace(/^www\./, ""); } catch { /* brak adresu */ }
  if (!host || /(^|\.)owltips\.(app|pages\.dev)$/.test(host)) return "direct";
  return NAMED.find(([r]) => r.test(host))?.[1] ?? host.slice(0, 80);
}
export function agentOf(ua: string): { device: string; browser: string; os: string } {
  const os = /iPhone|iPad|iPod/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "macOS" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : "inny";
  const browser = /Edg(e|A|iOS)?\//.test(ua) ? "Edge" : /OPR\/|Opera/.test(ua) ? "Opera" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Firefox|FxiOS/.test(ua) ? "Firefox" : /Chrome|CriOS/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "inna";
  return { os, browser, device: /iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua)) ? "tablet" : /Mobi|iPhone|iPod|Android/.test(ua) ? "phone" : "desktop" };
}
const cleanPath = (v: unknown) => { const p = String(v ?? ""); return /^[/#][a-z0-9/_-]{0,110}$/i.test(p) ? p : "/"; };
const randomId = () => { const b = crypto.getRandomValues(new Uint32Array(2)); return (b[0]! & 0xfffff) * 2 ** 32 + b[1]!; };
async function digest(text: string) { const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))); return Array.from(d.slice(0, 10), (b) => b.toString(16).padStart(2, "0")).join(""); }

// Bezpiecznik na adres: 40 wejść na minutę. Trzymany tylko w pamięci Workera.
const recent = new Map<string, { n: number; t: number }>();
function tooMany(ip: string, now: number) {
  if (recent.size > 5000) recent.clear();
  const r = recent.get(ip); if (!r || now - r.t > 60e3) { recent.set(ip, { n: 1, t: now }); return false; }
  return ++r.n > 40;
}

/** Jedno wyświetlenie sekcji. Zwraca numer wyświetlenia, do którego strona dopisze czas, albo null, gdy nie liczymy. */
export async function recordView(db: D1Database, request: Request, input: Row, now = Date.now()): Promise<number | null> {
  const ua = request.headers.get("user-agent") ?? "", ip = request.headers.get("cf-connecting-ip") ?? "", section = String(input.section ?? "");
  if (!ua || BOT.test(ua) || request.headers.get("sec-gpc") === "1" || !(SECTIONS as readonly string[]).includes(section) || tooMany(ip, now)) return null;
  const day = warsawDay(now), fresh = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  const d = await db.prepare("INSERT INTO days (day, salt, hits) VALUES (?, ?, 1) ON CONFLICT(day) DO UPDATE SET hits = hits + 1 RETURNING salt, hits").bind(day, fresh).first<Row>();
  if (!d?.salt || d.hits > DAILY_CAP) return null;
  if (d.hits === 1) { const old = warsawDay(now - KEEP_DAYS * 86400e3); await db.batch([db.prepare("UPDATE days SET salt = NULL WHERE day < ?").bind(day), ...["days", "visits", "views"].map((t) => db.prepare(`DELETE FROM ${t} WHERE day < ?`).bind(old))]); }
  const visitor = await digest(d.salt + "|" + ip + "|" + ua), plan = PLANS.includes(String(input.plan)) ? String(input.plan) : "guest", path = cleanPath(input.path);
  const open = await db.prepare("SELECT id FROM visits WHERE visitor = ? AND last > ? ORDER BY last DESC LIMIT 1").bind(visitor, now - VISIT_GAP).first<Row>();
  const visit = open ? Number(open.id) : randomId(), view = randomId(), cf = (request as any).cf ?? {}, a = agentOf(ua);
  const campaign = String(input.campaign ?? "").replace(/[^\p{L}\p{N} ._-]/gu, "").trim().slice(0, 60) || null, lang = /^[a-z]{2}$/.test(String(input.lang)) ? String(input.lang) : null;
  await db.batch([
    open ? db.prepare("UPDATE visits SET last = ?, plan = ? WHERE id = ?").bind(now, plan, visit)
      : db.prepare("INSERT INTO visits (id, day, visitor, started, last, country, city, source, campaign, landing, device, browser, os, lang, plan) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(visit, day, visitor, now, now, /^[A-Z]{2}$/.test(String(cf.country)) ? cf.country : null, cf.city ? String(cf.city).slice(0, 60) : null, sourceOf(input.ref, input.source), campaign, path, a.device, a.browser, a.os, lang, plan),
    db.prepare("INSERT INTO views (id, visit, day, section, path, at) VALUES (?, ?, ?, ?, ?, ?)").bind(view, visit, day, section, path, now),
  ]);
  return view;
}
/** Czas aktywnego oglądania. Nie może być dłuższy niż czas, który minął od wejścia. */
export async function recordTime(db: D1Database, input: Row, now = Date.now()): Promise<void> {
  const id = Number(input.view), ms = Math.round(Number(input.ms)); if (!Number.isSafeInteger(id) || id < 1 || !(ms > 0)) return;
  await db.prepare("UPDATE views SET ms = MAX(ms, MIN(?, ? - at)) WHERE id = ? AND at > ? AND at <= ?").bind(Math.min(ms, MAX_VIEW_MS), now, id, now - 6 * 3600e3, now).run();
}

export async function siteReport(db: D1Database, days: number, now = Date.now()): Promise<Row> {
  const from = warsawDay(now - (days - 1) * 86400e3), to = warsawDay(now), before = warsawDay(now - (2 * days - 1) * 86400e3);
  // Odwiedzający: suma osób z poszczególnych dni, bo tej samej osoby celowo nie łączymy między dniami.
  const totals = (a: string, b: string) => db.prepare(`SELECT (SELECT COUNT(DISTINCT visitor) FROM visits WHERE day >= ?1 AND day ${b}) AS visitors, (SELECT COUNT(*) FROM visits WHERE day >= ?1 AND day ${b}) AS visits,
    (SELECT COUNT(*) FROM views WHERE day >= ?1 AND day ${b}) AS views, (SELECT COALESCE(SUM(ms), 0) FROM views WHERE day >= ?1 AND day ${b}) AS ms,
    (SELECT COUNT(*) FROM (SELECT visit FROM views WHERE day >= ?1 AND day ${b} GROUP BY visit HAVING COUNT(*) = 1)) AS single`).bind(a, b === "<= ?2" ? to : from);
  const top = (col: string, n = 12) => db.prepare(`SELECT ${col} AS k, COUNT(*) AS n FROM visits WHERE day >= ? AND ${col} IS NOT NULL GROUP BY 1 ORDER BY n DESC, k LIMIT ${n}`).bind(from);
  const seen = (col: string, n: number) => db.prepare(`SELECT ${col} AS k, ${col === "path" ? "MIN(section) AS section, " : ""}COUNT(*) AS n, COUNT(DISTINCT visit) AS visits, COALESCE(AVG(NULLIF(ms, 0)), 0) AS avg_ms FROM views WHERE day >= ? GROUP BY 1 ORDER BY n DESC, k LIMIT ${n}`).bind(from);
  const out = await db.batch<Row>([totals(from, "<= ?2"), totals(before, "< ?2"),
    db.prepare("SELECT v.day, COUNT(DISTINCT v.visitor) AS visitors, COUNT(*) AS visits, (SELECT COUNT(*) FROM views w WHERE w.day = v.day) AS views FROM visits v WHERE v.day >= ? GROUP BY v.day").bind(from),
    db.prepare("SELECT COUNT(DISTINCT visitor) AS n FROM visits WHERE last > ?").bind(now - 5 * 60e3),
    seen("section", 20), seen("path", 20), top("source"), top("campaign"), top("country", 20),
    db.prepare("SELECT city AS k, country, COUNT(*) AS n FROM visits WHERE day >= ? AND city IS NOT NULL GROUP BY city, country ORDER BY n DESC, k LIMIT 12").bind(from), top("landing"), top("device"), top("browser"), top("os"), top("lang"), top("plan")]);
  const r = out.map((x) => x.results ?? []), byDay = new Map(r[2]!.map((d) => [d.day, d]));
  const series = Array.from({ length: days }, (_, i) => { const day = warsawDay(now - (days - 1 - i) * 86400e3), d = byDay.get(day); return { day, visitors: d?.visitors ?? 0, visits: d?.visits ?? 0, views: d?.views ?? 0 }; });
  return { from, to, days, totals: r[0]![0], previous: r[1]![0], series, now: r[3]![0]?.n ?? 0, sections: r[4], paths: r[5], sources: r[6], campaigns: r[7], countries: r[8], cities: r[9], landings: r[10], devices: r[11], browsers: r[12], systems: r[13], languages: r[14], plans: r[15] };
}
