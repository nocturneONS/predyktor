// Statystyki strony (25.12.2026): własne, bez cookies i bez narzędzi z zewnątrz. Dane w D1 predyktor-site-stats, widzi je tylko admin.
// Osobę w danym dniu rozpoznaje skrót z adresu IP, przeglądarki i losowej soli. Sól znika następnego dnia, więc skrótu nie da się odtworzyć
// ani połączyć między dniami. Adresu IP nie zapisujemy. Ruch redakcji (admin, moderator, redaktor) pomija strona.
export const SECTIONS = ["news", "post", "statistics", "strategies", "calculators", "rankings", "community", "market-edge", "value", "dropping", "dashboard", "tips", "premium", "settings", "help", "login", "start"] as const;
/** Dyscypliny liczymy od 27.12.2026: sport otwartego typu, rankingu albo wybrany w filtrze. */
export const SPORTS = ["tennis", "football", "nba", "euroleague", "nhl", "cs2", "nfl", "f1"] as const;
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
  if (d.hits === 1) { const old = warsawDay(now - KEEP_DAYS * 86400e3); await db.batch([db.prepare("UPDATE days SET salt = NULL WHERE day < ?").bind(day), ...["days", "visits", "views", "sports"].map((t) => db.prepare(`DELETE FROM ${t} WHERE day < ?`).bind(old))]); }
  const visitor = await digest(d.salt + "|" + ip + "|" + ua), plan = PLANS.includes(String(input.plan)) ? String(input.plan) : "guest", path = cleanPath(input.path);
  const open = await db.prepare("SELECT id FROM visits WHERE visitor = ? AND last > ? ORDER BY last DESC LIMIT 1").bind(visitor, now - VISIT_GAP).first<Row>();
  const visit = open ? Number(open.id) : randomId(), view = randomId(), cf = (request as any).cf ?? {}, a = agentOf(ua);
  const campaign = String(input.campaign ?? "").replace(/[^\p{L}\p{N} ._-]/gu, "").trim().slice(0, 60) || null, lang = /^[a-z]{2}$/.test(String(input.lang)) ? String(input.lang) : null;
  await db.batch([
    open ? db.prepare("UPDATE visits SET last = ?, plan = ? WHERE id = ?").bind(now, plan, visit)
      : db.prepare("INSERT INTO visits (id, day, visitor, started, last, country, city, source, campaign, landing, device, browser, os, lang, plan) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(visit, day, visitor, now, now, /^[A-Z]{2}$/.test(String(cf.country)) ? cf.country : null, cf.city ? String(cf.city).slice(0, 60) : null, sourceOf(input.ref, input.source), campaign, path, a.device, a.browser, a.os, lang, plan),
    db.prepare("INSERT INTO views (id, visit, day, section, path, at) VALUES (?, ?, ?, ?, ?, ?)").bind(view, visit, day, section, path, now),
    ...((SPORTS as readonly string[]).includes(String(input.sport)) ? [db.prepare("INSERT OR IGNORE INTO sports (view, sport, day, section) VALUES (?, ?, ?, ?)").bind(view, String(input.sport), day, section)] : []),
  ]);
  return view;
}
/** Czas aktywnego oglądania. Nie może być dłuższy niż czas, który minął od wejścia. */
export async function recordTime(db: D1Database, input: Row, now = Date.now()): Promise<void> {
  const id = Number(input.view), ms = Math.round(Number(input.ms)); if (!Number.isSafeInteger(id) || id < 1 || !(ms > 0)) return;
  await db.prepare("UPDATE views SET ms = MAX(ms, MIN(?, ? - at)) WHERE id = ? AND at > ? AND at <= ?").bind(Math.min(ms, MAX_VIEW_MS), now, id, now - 6 * 3600e3, now).run();
}

/** Sport wybrany w filtrze już otwartej sekcji. W jednym wyświetleniu każdy sport liczy się raz. */
export async function recordSport(db: D1Database, input: Row, now = Date.now()): Promise<void> {
  const id = Number(input.view), sport = String(input.sport ?? ""); if (!Number.isSafeInteger(id) || id < 1 || !(SPORTS as readonly string[]).includes(sport)) return;
  await db.prepare("INSERT OR IGNORE INTO sports (view, sport, day, section) SELECT id, ?, day, section FROM views WHERE id = ? AND at > ?").bind(sport, id, now - 6 * 3600e3).run();
}

/** Po czym można zawęzić raport. Wartości trafiają do zapytania tylko jako parametry. */
export const FILTERS = { source: "source", campaign: "campaign", country: "country", city: "city", landing: "landing", device: "device", browser: "browser", os: "os", lang: "lang", plan: "plan", section: "", path: "" } as const;
export type Filters = Partial<Record<keyof typeof FILTERS, string>>;
const DAY = /^\d{4}-\d{2}-\d{2}$/, dayTime = (d: string) => Date.parse(d + "T12:00:00Z"), shift = (d: string, n: number) => new Date(dayTime(d) + n * 86400e3).toISOString().slice(0, 10);
/** Zakres z adresu: ?days=7 albo ?from=…&to=… (najwyżej 366 dni, bez przyszłości). null: zły zakres. */
export function reportRange(q: URLSearchParams, now = Date.now()): { from: string; to: string; days: number; before: string } | null {
  const today = warsawDay(now); let from = q.get("from"), to = q.get("to");
  if (!from && !to) { const n = Number(q.get("days") ?? 7); if (![1, 7, 30, 90, 365].includes(n)) return null; to = today; from = shift(today, 1 - n); }
  if (!from || !to || !DAY.test(from) || !DAY.test(to) || !Number.isFinite(dayTime(from)) || !Number.isFinite(dayTime(to)) || shift(from, 0) !== from || shift(to, 0) !== to || from > to || to > today) return null;
  const days = Math.round((dayTime(to) - dayTime(from)) / 86400e3) + 1; return days > 366 ? null : { from, to, days, before: shift(from, -days) };
}
export function reportFilters(q: URLSearchParams): Filters {
  const out: Filters = {}; for (const k of Object.keys(FILTERS) as (keyof typeof FILTERS)[]) { const v = q.get(k); if (v) out[k] = v.slice(0, 120); } return out;
}

export async function siteReport(db: D1Database, range: { from: string; to: string; days: number; before: string }, filters: Filters = {}, now = Date.now()): Promise<Row> {
  const { from, to, days, before } = range, last = shift(from, -1);
  const visits = (a: string, b: string): [string, string[]] => {
    let w = "day >= ? AND day <= ?"; const args = [a, b];
    for (const [k, col] of Object.entries(FILTERS)) { const v = filters[k as keyof Filters]; if (!v) continue; if (col) { w += ` AND ${col} = ?`; args.push(v); } else { w += ` AND id IN (SELECT visit FROM views WHERE day >= ? AND day <= ? AND ${k} = ?)`; args.push(a, b, v); } }
    return [w, args];
  };
  const narrowed = Object.keys(filters).length > 0;
  const views = (a: string, b: string): [string, string[]] => { if (!narrowed) return ["day >= ? AND day <= ?", [a, b]]; const [w, args] = visits(a, b); return [`day >= ? AND day <= ? AND visit IN (SELECT id FROM visits WHERE ${w})`, [a, b, ...args]]; };
  const [V, va] = visits(from, to), [W, wa] = views(from, to);
  // Odwiedzający: suma osób z poszczególnych dni, bo tej samej osoby celowo nie łączymy między dniami.
  const totals = (a: string, b: string) => { const [v, x] = visits(a, b), [w, y] = views(a, b); return db.prepare(`SELECT (SELECT COUNT(DISTINCT visitor) FROM visits WHERE ${v}) AS visitors, (SELECT COUNT(*) FROM visits WHERE ${v}) AS visits,
    (SELECT COUNT(*) FROM views WHERE ${w}) AS views, (SELECT COALESCE(SUM(ms), 0) FROM views WHERE ${w}) AS ms,
    (SELECT COUNT(*) FROM (SELECT visit FROM views WHERE ${w} GROUP BY visit HAVING COUNT(*) = 1)) AS single`).bind(...x, ...x, ...y, ...y, ...y); };
  const perDay = (a: string, b: string) => { const [v, x] = visits(a, b), [w, y] = views(a, b); return [db.prepare(`SELECT day, COUNT(DISTINCT visitor) AS visitors, COUNT(*) AS visits FROM visits WHERE ${v} GROUP BY day`).bind(...x), db.prepare(`SELECT day, COUNT(*) AS views FROM views WHERE ${w} GROUP BY day`).bind(...y)]; };
  const top = (col: string, n = 12) => db.prepare(`SELECT ${col} AS k, COUNT(*) AS n FROM visits WHERE ${V} AND ${col} IS NOT NULL GROUP BY 1 ORDER BY n DESC, k LIMIT ${n}`).bind(...va);
  const seen = (col: string, n: number, only = "") => db.prepare(`SELECT ${col} AS k, ${col === "path" ? "MIN(section) AS section, " : ""}COUNT(*) AS n, COUNT(DISTINCT visit) AS visits, COALESCE(AVG(NULLIF(ms, 0)), 0) AS avg_ms FROM views WHERE ${W}${only} GROUP BY 1 ORDER BY n DESC, k LIMIT ${n}`).bind(...wa);
  const sport = (cols: string) => db.prepare(`SELECT sport AS k, ${cols}COUNT(*) AS n FROM sports WHERE day >= ? AND day <= ?${narrowed ? ` AND view IN (SELECT id FROM views WHERE ${W})` : ""} GROUP BY ${cols ? "1, 2" : "1"} ORDER BY n DESC, k`).bind(from, to, ...(narrowed ? wa : []));
  const out = await db.batch<Row>([totals(from, to), totals(before, last), ...perDay(from, to), ...perDay(before, last),
    db.prepare("SELECT COUNT(DISTINCT visitor) AS n FROM visits WHERE last > ?").bind(now - 5 * 60e3),
    seen("section", 20), seen("path", 20), top("source"), top("campaign"), top("country", 20),
    db.prepare(`SELECT city AS k, country, COUNT(*) AS n FROM visits WHERE ${V} AND city IS NOT NULL GROUP BY city, country ORDER BY n DESC, k LIMIT 12`).bind(...va), top("landing"), top("device"), top("browser"), top("os"), top("lang"), top("plan"),
    seen("path", 15, " AND section = 'post'"), seen("path", 15, " AND section = 'tips' AND path LIKE '/tips/%'"), seen("path", 15, " AND section = 'strategies' AND path LIKE '/strategies/%'"), seen("path", 15, " AND section = 'calculators' AND path LIKE '/calculators/%'"), seen("path", 15, " AND section = 'rankings' AND path LIKE '#rankings-%'"),
    sport(""), sport("section, "), db.prepare(`SELECT day, plan, COUNT(DISTINCT visitor) AS n FROM visits WHERE ${V} AND plan <> 'guest' GROUP BY 1, 2`).bind(...va)]);
  const r = out.map((x) => x.results ?? []);
  const line = (start: string, a: Row[], b: Row[]) => { const x = new Map(a.map((d) => [d.day, d])), y = new Map(b.map((d) => [d.day, d.views])); return Array.from({ length: days }, (_, i) => { const day = shift(start, i), d = x.get(day); return { day, visitors: d?.visitors ?? 0, visits: d?.visits ?? 0, views: y.get(day) ?? 0 }; }); };
  const signed = new Map(r[26]!.map((d) => [d.day + d.plan, d.n]));
  return { from, to, days, filters, totals: r[0]![0], previous: r[1]![0], series: line(from, r[2]!, r[3]!), series_before: line(before, r[4]!, r[5]!), now: r[6]![0]?.n ?? 0, sections: r[7], paths: r[8], sources: r[9], campaigns: r[10], countries: r[11], cities: r[12], landings: r[13], devices: r[14], browsers: r[15], systems: r[16], languages: r[17], plans: r[18],
    content: { posts: r[19], tips: r[20], strategies: r[21], calculators: r[22], rankings: r[23] }, sports: r[24], sports_by_section: r[25],
    signed_in: Array.from({ length: days }, (_, i) => { const day = shift(from, i); return { day, free: signed.get(day + "free") ?? 0, premium: signed.get(day + "premium") ?? 0 }; }) };
}
