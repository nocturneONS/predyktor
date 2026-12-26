// Redakcja „Social media” (24.12.2026; cztery platformy od 25.12.2026): gotowe materiały po angielsku na X, Facebooka, TikToka i YouTube. Publikuje człowiek; na Facebooku może to zrobić jednym przyciskiem w panelu (26.12.2026), reszta przez kopiowanie.
// TikTok i YouTube to filmy, więc zamiast posta jest krótki scenariusz z opisem. Stan w R2: klucz materiału = X (jak dotąd), klucz#platforma = pozostałe, klucz#all = cały materiał odrzucony.
//   GET   /admin/social                          materiały z newsów, typów, wyników i spadków kursów + ostatnie decyzje
//   PATCH /admin/social {key, platform?, status?, text?}     zapis zmienionego tekstu, „opublikowane”, „odrzucone”, przywrócenie
//   POST  /admin/social/ai {key, platform?}       X i Facebook: pierwsze zdanie, TikTok i YouTube: scenariusz; liczby zawsze z bazy
//   POST  /admin/social/publish {key, platform: "facebook", text}  post na naszej stronie na Facebooku (sekret FACEBOOK_PAGE_TOKEN)
// Zasady: bez nazw bukmacherów i ich liczby w naszej ofercie, mecz po starcie znika z kolejki, wyniki pokazujemy także przegrane.
import type { AiBinding } from "./ai-admin";
import type { DroppingOddsEvent } from "../shared/dropping-odds";

export const SOCIAL_STATE_KEY = "social/state.json";
export const X_LIMIT = 280, MAX_DROPS = 5, RESULT_HOURS = 72, KEEP_DAYS = 30, NEWS_DAYS = 7;
export const PLATFORMS = ["x", "tiktok", "youtube", "facebook"] as const;
export type Platform = (typeof PLATFORMS)[number];
type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<any[]>;
type Bucket = { get(key: string): Promise<{ text(): Promise<string> } | null>; put(key: string, value: string, options?: any): Promise<unknown> };
type Block = { text: string; optional?: boolean };
export type SocialItem = { key: string; kind: "tip" | "result" | "drop" | "news"; sport: string; title: string; start_at: string | null; variants: string[]; text: string; edited: boolean; posts: Record<Platform, { variants: string[]; text: string; status: "pending" | "posted" }> };
type Saved = { status: "pending" | "posted" | "rejected"; text?: string; kind: string; title: string; at: string };
export type SocialState = Record<string, Saved>;
/** Fabuła krótkiego filmu: pierwsze zdanie, treść, zakończenie i tytuł. */
type Story = { hook: string; body: string; close: string; title: string };
type Built = Omit<SocialItem, "text" | "edited" | "posts"> & { blocks: Block[]; facts: string; analysis: string | null; story: Story; url?: string };

const EMOJI: Record<string, string> = { tennis: "🎾", football: "⚽", nba: "🏀", nhl: "🏒", cs2: "🎮" };
const LEAGUES: Record<string, string> = { E0: "Premier League", E1: "Championship", SC0: "Scottish Premiership", D1: "Bundesliga", I1: "Serie A", SP1: "La Liga", F1: "Ligue 1", N1: "Eredivisie", B1: "Belgian Pro League", P1: "Liga Portugal", T1: "Süper Lig", G1: "Super League Greece" };
// Nazwy drużyn piłkarskich mamy od polskich bukmacherów, więc miasta bywają po polsku.
const CITIES: Record<string, string> = { Monachium: "Munich", Mediolan: "Milan", Madryt: "Madrid", Turyn: "Turin", Neapol: "Napoli", Marsylia: "Marseille", Lizbona: "Lisbon", Kolonia: "Cologne", Sewilla: "Seville", Genua: "Genoa", Moguncja: "Mainz", Brugia: "Brugge", Paryż: "Paris", Ateny: "Athens", Pireus: "Piraeus", Walencja: "Valencia", Stambuł: "Istanbul", Werona: "Verona", Bolonia: "Bologna", Lipsk: "Leipzig", Brema: "Bremen", Strasburg: "Strasbourg", Nicea: "Nice", Fryburg: "Freiburg", Saloniki: "Thessaloniki", Bruksela: "Brussels", Antwerpia: "Antwerp", Rzym: "Rome", Rotterdam: "Rotterdam" };
export const englishName = (v: unknown) => String(v ?? "").trim().split(" ").map((w) => CITIES[w] ?? w).join(" ");
const englishLeague = (sport: string, v: unknown) => { const s = String(v ?? "").trim(); return sport === "football" ? LEAGUES[s] ?? s.replace("(Grecja)", "Greece").replace("Jupiler Pro League", "Belgian Pro League") : s; };
const odds = (v: unknown) => Number(v).toFixed(2);
const signed = (v: number) => (v > 0 ? "+" : "") + v;
const when = (iso: string) => { const d = new Date(iso); return d.toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).replace(",", "") + ", " + d.toISOString().slice(11, 16) + " UTC"; };

/** Zakład po angielsku. Nieznany rynek = null: takiej propozycji nie pokazujemy. */
export function pickText(market: string, selection: string, line: unknown, a: string, b: string): string | null {
  const m = market.toUpperCase().replace(/^(TENNIS_MATCH|TENNIS|FOOTBALL|NBA|NHL|CS2)_/, ""), s = selection.toLowerCase();
  const l = line === null || line === undefined || line === "" ? null : Number(line);
  const sixty = /_60$|60$|^REGULATION$/.test(m) ? " in regulation" : "";
  const team = /^(player_a|home|home60|hcp_home)$/.test(s) ? a : /^(player_b|away|away60|hcp_away)$/.test(s) ? b : null;
  if (/^(WINNER|WINNER_60|1X2|REGULATION)$/.test(m)) return team ? `${team} to win${sixty}` : null;
  if (/^HANDICAP/.test(m)) return team && l !== null && Number.isFinite(l) ? `${team} ${signed(l)}${m === "HANDICAP_MAPS" ? " maps" : ""}` : null;
  if (m === "BTTS") return /yes$/.test(s) ? "Both teams to score" : /no$/.test(s) ? "Both teams to score: No" : null;
  if (/^(GOALS|TOTAL)/.test(m)) {
    const side = /^over/.test(s) ? "Over" : /^under/.test(s) ? "Under" : null; if (!side || l === null || !Number.isFinite(l)) return null;
    const unit = /GAMES/.test(m) ? "games" : /SETS/.test(m) ? "sets" : /MAPS/.test(m) ? "maps" : /POINTS/.test(m) || market.startsWith("NBA_") ? "points" : /GOALS/.test(m) || market.startsWith("NHL_") ? "goals" : null;
    return unit ? `${side} ${l} ${unit}${sixty}` : null;
  }
  return null;
}

/** Długość liczona jak na X: znaki spoza podstawowych alfabetów (np. emoji, strzałka) za 2, link za 23. */
export function xLength(text: string): number {
  let n = 0;
  for (const ch of text.replace(/https?:\/\/\S+/g, "x".repeat(23)).normalize("NFC")) { const c = ch.codePointAt(0)!; n += c <= 4351 || (c >= 8192 && c <= 8205) || (c >= 8208 && c <= 8223) || (c >= 8242 && c <= 8247) ? 1 : 2; }
  return n;
}
/** Skleja akapity; gdy post jest za długi, usuwa od końca te, bez których się obejdzie. */
export function compose(blocks: Block[]): string {
  const left = blocks.filter((b) => b.text), text = () => left.map((b) => b.text).join("\n\n");
  while (xLength(text()) > X_LIMIT) { const i = left.map((b) => !!b.optional).lastIndexOf(true); if (i < 0) break; left.splice(i, 1); }
  return text();
}

const NOTE = "Picks are analysis, not a guarantee. 18+", SLOGAN = "Read the move. Not the hype. 18+";
export function buildTip(r: any, now: number): Built | null {
  const a = englishName(r.player_a), b = englishName(r.player_b), pick = pickText(String(r.market_key), String(r.selection_key), r.line_value, a, b), price = Number(r.odds);
  const start = Date.parse(r.scheduled_at);
  if (!pick || !a || !b || !(price > 1) || !(start > now)) return null;
  const e = EMOJI[r.sport] ?? "🦉", iso = new Date(start).toISOString(), place = [englishLeague(r.sport, r.tournament_name), when(iso)].filter(Boolean).join(" · ");
  const core = { text: `${a} vs ${b}\n${place}` }, bet = { text: `Our pick: ${pick} @ ${odds(price)}` }, blocks = [{ text: `${e} ${core.text}` }, bet, { text: NOTE }];
  return { key: "tip|" + r.id, kind: "tip", sport: r.sport, title: `${a} – ${b}`, start_at: iso, blocks, analysis: r.analysis_text ?? null, story: { hook: `Eyes on ${a} vs ${b}.`, body: `Our pick: ${pick}, odds ${odds(price)}. Start: ${when(iso)}.`, close: "It is analysis, not a guarantee.", title: `${a} vs ${b}: our pick` },
    facts: `Match: ${a} vs ${b}. ${place}. Pick: ${pick}. Odds: ${odds(price)}.`,
    variants: [compose(blocks), compose([{ text: `Eyes on ${a} vs ${b} 🦉` }, { text: `Pick: ${pick}\nOdds: ${odds(price)}\nStart: ${when(iso)}` }, { text: NOTE }]), compose([{ text: `${e} ${pick} @ ${odds(price)}` }, core, { text: NOTE }])] };
}

/** Wynik tenisowy od strony zwycięzcy. Źródła zapisują go raz od jednego, raz od drugiego zawodnika. */
export function winnerScore(raw: unknown): string | null {
  const sets = String(raw ?? "").trim().split(/\s+/).map((s) => s.match(/^(\d+)[-:](\d+)(\(\d+\))?$/));
  if (!sets.length || sets.some((m) => !m)) return null;
  const left = sets.filter((m) => +m![1]! > +m![2]!).length, right = sets.filter((m) => +m![1]! < +m![2]!).length;
  if (left === right) return null;
  return sets.map((m) => (left > right ? `${m![1]}-${m![2]}` : `${m![2]}-${m![1]}`) + (m![3] ?? "")).join(" ");
}

const OUTCOME: Record<string, [string, string]> = { won: ["✅", "Won"], lost: ["❌", "Lost"], void: ["↩", "Void"] };
export function buildResult(r: any): Built | null {
  const a = englishName(r.player_a), b = englishName(r.player_b), pick = pickText(String(r.market_key), String(r.selection_key), r.line_value, a, b), out = OUTCOME[r.result], price = Number(r.odds);
  if (!pick || !out || !a || !b || !(price > 1)) return null;
  const o = r.official_result ?? {}, m = r.match_result ?? {}, winner = o.winner_name ? englishName(o.winner_name) : null;
  const score = m.status === "final" && m.home != null && m.away != null ? `Final score: ${a} ${m.home}-${m.away} ${b}` : winner && winnerScore(o.score_raw) ? `${winner} won ${winnerScore(o.score_raw)}` : `${a} vs ${b}`;
  const line = `${pick} @ ${odds(price)}`, game = score.startsWith("Final") || score === `${a} vs ${b}` ? score : `${a} vs ${b}\n${score}`;
  const blocks = [{ text: `${out[0]} ${out[1]}: ${line}` }, { text: game }, { text: "We post every result, losses included. 18+", optional: true }];
  return { key: "result|" + r.id + "|" + r.revision, kind: "result", sport: r.sport, title: `${a} – ${b}`, start_at: null, blocks, analysis: null, story: { hook: `${a} vs ${b}: how did our pick do?`, body: `${pick}, odds ${odds(price)}. ${out[1]}. ${score}.`, close: "We post every result, losses included.", title: `${a} vs ${b}: ${out[1].toLowerCase()}` }, facts: `Match: ${a} vs ${b}. Pick: ${line}. Outcome: ${out[1]}. ${score}.`,
    variants: [compose(blocks), compose([{ text: `Result ${EMOJI[r.sport] ?? "🦉"}` }, { text: game }, { text: `Our pick: ${line}\n${out[0]} ${out[1]}` }, { text: "18+" }])] };
}

export function buildDrop(e: DroppingOddsEvent & { sport?: string }, now: number): (Built & { pct: number }) | null {
  const sport = e.sport ?? "tennis", start = Date.parse(String(e.event_start)), a = englishName(e.home_player), b = englishName(e.away_player);
  if (!(start > now) || !a || !b) return null;
  for (const d of e.drops) {
    const pick = pickText(String(d.market?.canonical_market_id ?? ""), String(d.selection), d.market?.canonical_line, a, b), best = d.best_drop, count = Number(d.bookmaker_count);
    if (!pick || !(best?.opening_odds > 1) || !(best?.current_odds > 1)) continue;
    const pct = Math.round((best.opening_odds - best.current_odds) / best.opening_odds * 100), iso = new Date(start).toISOString();
    const move = `${pick}\n${odds(best.opening_odds)} → ${odds(best.current_odds)} (-${pct}%)`, league = englishLeague(sport, e.tournament_name), match = `${EMOJI[sport] ?? "🦉"} ${a} vs ${b}\n${[league, when(iso)].filter(Boolean).join(" · ")}`;
    const wide = `${count} bookmakers have cut this price by 5% or more since opening.`, blocks = [{ text: "Dropping odds 📉" }, { text: match }, { text: move }, { text: wide, optional: true }, { text: SLOGAN }];
    return { key: ["drop", sport, a, b, iso.slice(0, 10)].join("|").slice(0, 240), kind: "drop", sport, title: `${a} – ${b}`, start_at: iso, pct, blocks, analysis: null, story: { hook: "Odds move for a reason.", body: `${a} vs ${b}. ${pick}: ${odds(best.opening_odds)} down to ${odds(best.current_odds)}, a ${pct}% drop. ${wide}`, close: "What do you think is behind it?", title: `${a} vs ${b}: odds are dropping` },
      facts: `Match: ${a} vs ${b}. ${league}. Market: ${pick}. Biggest move since opening: ${odds(best.opening_odds)} to ${odds(best.current_odds)}, down ${pct}%. ${wide} The reason for the move is unknown.`,
      variants: [compose(blocks), compose([{ text: "Odds move for a reason." }, { text: match }, { text: move }, { text: "What do you think is behind it? 18+" }]), compose([{ text: `${a} vs ${b}: the market is moving 👀` }, { text: move }, { text: wide, optional: true }, { text: `Start: ${when(iso)}. 18+` }])] };
  }
  return null;
}

/** News z angielskim tłumaczeniem. Bez niego materiału nie ma: konta są po angielsku. */
export type NewsPost = { id: string; slug: string; category: string | null; at: string; en: { title?: string; lead?: string; body_md?: string } | null };
const NEWS_SPORT: Record<string, string> = { tennis: "tennis", football: "football", basketball: "nba", hockey: "nhl", esport: "cs2" };
export function buildNews(p: NewsPost, now: number): Built | null {
  const title = p.en?.title?.trim(), lead = p.en?.lead?.trim(), age = now - Date.parse(p.at);
  if (!title || !lead || !(age >= 0 && age < NEWS_DAYS * 86400e3)) return null;
  const sport = NEWS_SPORT[p.category ?? ""] ?? "", e = EMOJI[sport] ?? "🦉", url = "https://owltips.app/en/news/" + p.slug;
  const body = String(p.en?.body_md ?? "").replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/^(##|-|>) /gm, "").replace(/\*\*/g, "").trim().slice(0, 2500);
  const blocks = [{ text: `${e} ${title}` }, { text: lead, optional: true }, { text: url }];
  return { key: "news|" + p.id, kind: "news", sport, title, start_at: null, blocks, analysis: null, url, facts: `${title}. ${lead}\n${body}`, story: { hook: title.replace(/[.!?]?$/, "."), body: lead, close: "Full story on Owltips.", title },
    variants: [compose(blocks), compose([{ text: lead }, { text: `Full story 👇\n${url}` }]), compose([{ text: title }, { text: url }])] };
}

const adult = (t: string) => (/18\+/.test(t) ? t : t + " 18+"), SITE = "owltips.app";
/** Wersje na pozostałe platformy z tych samych, sprawdzonych zdań. */
export function platformVariants(b: Pick<Built, "blocks" | "story" | "variants" | "url">, p: Platform): string[] {
  if (p === "x") return b.variants;
  const { hook, body, close, title } = b.story, link = b.url ?? SITE;
  if (p === "facebook") return [adult([...b.blocks.map((x) => x.text).filter((t) => t !== b.url), `More: ${link}`].join("\n\n")), adult([hook, body, close, `More: ${link}`].join("\n\n"))];
  if (p === "tiktok") return [`0–3 s: ${hook}\n3–18 s: ${body}\n18–25 s: ${close}\n\nCaption: ${adult(title + ". Link in bio.")}`, `0–3 s: ${title}.\n3–18 s: ${body}\n18–25 s: Follow Owltips for more.\n\nCaption: ${adult(hook)}`];
  return [`Title: ${title.slice(0, 95)}\n\nDescription: ${adult(`${body} ${close} ${link}`)}\n\nScript:\n0–3 s: ${hook}\n3–20 s: ${body}\n20–30 s: ${close}`];
}

export async function readState(bucket: Pick<Bucket, "get">): Promise<SocialState> { const o = await bucket.get(SOCIAL_STATE_KEY); return o ? JSON.parse(await o.text()) as SocialState : {}; }
async function writeState(bucket: Bucket, state: SocialState, now: number) {
  const fresh = Object.fromEntries(Object.entries(state).filter(([, s]) => now - Date.parse(s.at) < KEEP_DAYS * 86400e3));
  await bucket.put(SOCIAL_STATE_KEY, JSON.stringify(fresh), { httpMetadata: { contentType: "application/json" } });
}

export type SocialDeps = { json(body: unknown, status?: number): Response; error(status: number, code: string, message: string): Response; readJson(): Promise<Record<string, unknown> | null>;
  bucket: Bucket | undefined; ai: AiBinding | undefined; drops(): Promise<Array<DroppingOddsEvent & { sport?: string }>>; news?(): Promise<NewsPost[]>; now?: number; facebookToken?: string };

/** Post na stronie, do której należy token (Graph API, /me/feed). Nigdy nie ponawiamy sami: po przerwanym połączeniu post mógł już wyjść. */
export async function postToFacebook(token: string, message: string, link: string | null): Promise<{ ok: true; id: string } | { ok: false; error: string; status: number }> {
  let r: Response;
  try {
    r = await fetch("https://graph.facebook.com/v27.0/me/feed", { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify({ message, ...(link ? { link } : {}) }), signal: AbortSignal.timeout(20000) });
  } catch (e) { console.error(JSON.stringify({ event: "facebook_post_unknown", error: String((e as Error)?.name ?? e) })); return { ok: false, error: "facebook_unknown", status: 504 }; }
  const body = await r.json().catch(() => null) as { id?: string; error?: { code?: number; error_subcode?: number; type?: string } } | null;
  if (r.ok && body?.id) return { ok: true, id: String(body.id) };
  const code = Number(body?.error?.code ?? 0); console.error(JSON.stringify({ event: "facebook_post_failed", status: r.status, code, subcode: body?.error?.error_subcode ?? null }));
  if (r.ok || (r.status >= 500 && !code)) return { ok: false, error: "facebook_unknown", status: 504 };
  return { ok: false, status: 502, error: code === 190 ? "facebook_token_expired" : code === 10 || (code >= 200 && code < 300) ? "facebook_no_permission" : code === 506 ? "facebook_duplicate" : [4, 17, 32, 368, 613].includes(code) ? "facebook_limit" : "facebook_failed" };
}

async function collect(sql: Sql, d: SocialDeps, now: number): Promise<{ items: Built[]; drops_ok: boolean; news_waiting: number }> {
  const rows = await sql`
    SELECT p.id::text, p.status, p.market_key, p.selection_key, p.line_value::float8 AS line_value, p.publication_snapshot->>'odds' AS odds, p.analysis_text,
           COALESCE(sm.sport,'tennis') AS sport, COALESCE(e.scheduled_at,sm.start_at) AS scheduled_at, COALESCE(e.tournament_name,sm.league) AS tournament_name,
           COALESCE(pa.display_name,sm.home) AS player_a, COALESCE(pb.display_name,sm.away) AS player_b, sm.result AS match_result, s.result, s.revision, s.official_result
    FROM public.published_tips p
    LEFT JOIN public.tennis_events e ON e.id=p.event_id
    LEFT JOIN public.tennis_players pa ON pa.id=e.player_a_id
    LEFT JOIN public.tennis_players pb ON pb.id=e.player_b_id
    LEFT JOIN public.sport_matches sm ON sm.id=p.match_id
    LEFT JOIN LATERAL (SELECT x.result, x.revision, x.official_result, x.settled_at FROM public.published_tip_settlements x WHERE x.tip_id=p.id ORDER BY x.revision DESC LIMIT 1) s ON true
    WHERE p.tip_type <> 'strategic_value' AND ((p.status='published' AND COALESCE(e.scheduled_at,sm.start_at) > now())
       OR (p.status='settled' AND s.settled_at > now() - make_interval(hours => ${RESULT_HOURS})))
    ORDER BY COALESCE(s.settled_at, p.published_at) DESC LIMIT 60`;
  const own = rows.map((r) => r.status === "settled" ? buildResult(r) : buildTip(r, now)).filter((x): x is Built => !!x);
  let drops: Built[] = [], drops_ok = true;
  try { drops = (await d.drops()).map((e) => buildDrop(e, now)).filter((x) => !!x).sort((x, y) => y.pct - x.pct); }
  catch (error) { drops_ok = false; console.error("PREDYKTOR social drops failed", error); }
  let posts: NewsPost[] = [];
  try { posts = (await d.news?.()) ?? []; } catch (error) { console.error("PREDYKTOR social news failed", error); }
  const news = posts.map((p) => buildNews(p, now)).filter((x): x is Built => !!x);
  return { items: [...news, ...own, ...drops], drops_ok, news_waiting: posts.filter((p) => !p.en && now - Date.parse(p.at) < NEWS_DAYS * 86400e3).length };
}

const NAMES = /\b(sts|fortuna|efortuna|betclic|superbet|lvbet|betfan)\b/i, HYPE = /guarante|sure (thing|bet|win)|\block\b|risk.?free|free money|can.?t lose|easy money|insider|fixed|\bbet now\b/i;
/** Zdanie od AI przechodzi tylko wtedy, gdy nie ma w nim obcych liczb, nazw bukmacherów ani obietnic. */
export function checkHook(raw: string, source: string): string | null {
  const text = raw.replace(/\*\*/g, "").trim().split("\n")[0]!.replace(/^["“]|["”]$/g, "").trim(), known = new Set((source.replace(/,/g, ".").match(/\d+(\.\d+)?/g) ?? []).map(Number));
  if (text.length < 15 || xLength(text) > 130 || /[#@]|https?:/.test(text) || NAMES.test(text) || HYPE.test(text) || /[ąćęłńśźż]/i.test(text)) return null;
  return (text.match(/\d+(\.\d+)?/g) ?? []).every((n) => known.has(Number(n))) ? text : null;
}
/** Scenariusz od AI: ma wymagane wiersze, żadnych obcych liczb (poza czasem scen), nazw bukmacherów ani obietnic. */
export function checkScript(raw: string, source: string, p: "tiktok" | "youtube"): string | null {
  const text = raw.replace(/\*\*/g, "").replace(/^```\w*\n?|\n?```$/g, "").trim(), scenes = text.match(/^\d+\s*[–-]\s*\d+ s:/gm) ?? [];
  if (text.length < 80 || text.length > 1500 || scenes.length < 3 || !(p === "tiktok" ? /^Caption: \S/m : /^Title: .{5,100}$/m).test(text) || (p === "youtube" && !/^Description: \S/m.test(text))) return null;
  if (/#|@|https?:/.test(text) || NAMES.test(text) || HYPE.test(text) || /[ąćęłńśźż]/i.test(text)) return null;
  const known = new Set((source.replace(/,/g, ".").match(/\d+(\.\d+)?/g) ?? []).map(Number)), plain = text.replace(/^\d+\s*[–-]\s*\d+ s:/gm, "").replace(/18\+/g, "").replace(/,/g, ".");
  return (plain.match(/\d+(\.\d+)?/g) ?? []).every((n) => known.has(Number(n))) ? text : null;
}
const VIDEO = (p: "tiktok" | "youtube") => [`You write a short vertical video script in English for ${p === "tiktok" ? "TikTok (25 seconds)" : "a YouTube Short (30 seconds)"} by Owltips, a sports analysis account.`,
  "Rules: use only the FACTS and ANALYSIS. Add no numbers, injuries, motives or reasons that are not there. Calm and sharp tone. No hashtags, emoji, links, bookmaker names, betting advice or promises of winning.",
  "Answer with exactly these lines and nothing else:", ...(p === "youtube" ? ["Title: up to 90 characters", "Description: two sentences", ""] : []), "0–3 s: one hook sentence", "3–18 s: two or three short sentences", "18–25 s: one closing sentence", ...(p === "tiktok" ? ["", "Caption: up to 120 characters"] : [])].join("\n");
const SYSTEM = ["You write one opening sentence in English for a post on X by Owltips, a sports odds analysis account. Return only that sentence.",
  "Rules: at most 110 characters. Use only the FACTS and ANALYSIS. Add no numbers, injuries, motives or reasons that are not there. If the reason for a move is unknown, do not guess it.",
  "Calm and sharp tone. No hashtags, emoji, links, bookmaker names, betting advice or promises of winning."].join("\n");

export const isSocialRoute = (p: string) => p === "/admin/social" || p === "/admin/social/ai" || p === "/admin/social/publish";
export async function handleSocial(request: Request, url: URL, sql: Sql, d: SocialDeps): Promise<Response | null> {
  if (!isSocialRoute(url.pathname)) return null;
  if (!d.bucket) return d.error(503, "snapshot_storage_not_configured", "Storage is unavailable");
  const now = d.now ?? Date.now();
  if (url.pathname === "/admin/social" && request.method === "GET") {
    const [{ items, drops_ok, news_waiting }, state] = await Promise.all([collect(sql, d, now), readState(d.bucket)]);
    let drops = 0;
    const slot = (key: string, p: Platform) => state[p === "x" ? key : key + "#" + p];
    const queue: SocialItem[] = items.filter((i) => state[i.key + "#all"]?.status !== "rejected" && slot(i.key, "x")?.status !== "rejected" && PLATFORMS.some((p) => slot(i.key, p)?.status !== "posted") && (i.kind !== "drop" || ++drops <= MAX_DROPS)).map((i) => {
      const posts = Object.fromEntries(PLATFORMS.map((p) => { const v = platformVariants(i, p), mine = slot(i.key, p); return [p, { variants: v, text: mine?.text ?? v[0]!, status: mine?.status === "posted" ? "posted" : "pending" }]; })) as SocialItem["posts"];
      return { key: i.key, kind: i.kind, sport: i.sport, title: i.title, start_at: i.start_at, variants: i.variants, text: posts.x.text, edited: !!state[i.key]?.text, posts };
    });
    const history = Object.entries(state).filter(([, s]) => s.status !== "pending").map(([key, s]) => { const [base, p] = key.split("#"); return { key: base!, platform: p === "all" ? null : p ?? (s.status === "rejected" ? null : "x"), kind: s.kind, title: s.title, status: s.status, at: s.at }; }).sort((x, y) => y.at.localeCompare(x.at)).slice(0, 50);
    return d.json({ items: queue, history, drops_ok, news_waiting, ai: !!d.ai, facebook: !!d.facebookToken, limit: X_LIMIT, platforms: PLATFORMS });
  }
  if (url.pathname === "/admin/social" ? request.method !== "PATCH" : request.method !== "POST") return d.error(405, "method_not_allowed", "Method not allowed");
  const b = await d.readJson();
  if (!b || typeof b.key !== "string" || !b.key || b.key.length > 240 || (b.text !== undefined && (typeof b.text !== "string" || !b.text.trim() || b.text.length > 4000))) return d.error(400, "invalid_input", "Invalid payload");
  if (b.platform !== undefined && !PLATFORMS.includes(b.platform as Platform)) return d.error(400, "invalid_platform", "Unknown platform");
  const platform = (b.platform as Platform | undefined) ?? "x", text = typeof b.text === "string" ? b.text.trim() : undefined;
  if (url.pathname === "/admin/social/ai") {
    if (!d.ai) return d.error(503, "ai_not_configured", "AI engine is unavailable");
    const item = (await collect(sql, d, now)).items.find((i) => i.key === b.key);
    if (!item) return d.error(404, "item_not_found", "This post is no longer in the queue");
    const source = `FACTS: ${item.facts}${item.analysis ? `\nANALYSIS (Polish): ${item.analysis.slice(0, 2500)}` : ""}`;
    if (platform === "tiktok" || platform === "youtube") {
      for (let i = 0; i < 2; i++) {
        const r = await d.ai.generate({ task: "social_post", system: VIDEO(platform), user: source, max_tokens: 420, temperature: 0.6 });
        if (!r.ok || !r.text) return d.error(r.error === "daily_limit" ? 429 : 502, r.error ?? "ai_failed", r.error === "daily_limit" ? "Daily AI limit reached" : "AI generation failed");
        const script = checkScript(r.text, source, platform); if (!script) continue;
        return d.json({ text: script.replace(platform === "tiktok" ? /^(Caption: .+)$/m : /^(Description: .+)$/m, (line) => adult(platform === "youtube" ? `${line} ${item.url ?? SITE}` : line)), model: r.model });
      }
      return d.error(422, "ai_rejected", "AI text did not pass the checks");
    }
    for (let i = 0; i < 2; i++) {
      const r = await d.ai.generate({ task: "social_post", system: SYSTEM, user: source, max_tokens: 120, temperature: 0.7 });
      if (!r.ok || !r.text) return d.error(r.error === "daily_limit" ? 429 : 502, r.error ?? "ai_failed", r.error === "daily_limit" ? "Daily AI limit reached" : "AI generation failed");
      const hook = checkHook(r.text, source);
      if (!hook) continue;
      const rest = item.blocks.filter((x) => x.text !== "Dropping odds 📉");
      return d.json({ text: platform === "facebook" ? adult([hook, ...rest.map((x) => x.text).filter((t) => t !== item.url), `More: ${item.url ?? SITE}`].join("\n\n")) : compose([{ text: hook }, ...(item.kind === "news" ? rest.slice(1) : rest)]), model: r.model });
    }
    return d.error(422, "ai_rejected", "AI text did not pass the checks");
  }
  if (url.pathname === "/admin/social/publish") {
    if (platform !== "facebook" || !text) return d.error(400, "invalid_input", "Only Facebook posts with text can be published");
    if (!d.facebookToken) return d.error(503, "facebook_not_configured", "Facebook is not connected");
    const state = await readState(d.bucket), slot = b.key + "#facebook"; if (state[slot]?.status === "posted") return d.error(409, "already_posted", "This post is already published");
    const item = (await collect(sql, d, now)).items.find((i) => i.key === b.key); if (!item) return d.error(404, "item_not_found", "This post is no longer in the queue");
    const sent = await postToFacebook(d.facebookToken, text, item.url ?? null); if (!sent.ok) return d.error(sent.status, sent.error, "Facebook did not accept the post");
    // Stan czytamy jeszcze raz: w czasie wysyłki ktoś mógł zapisać inny tekst.
    const fresh = await readState(d.bucket); fresh[slot] = { status: "posted", text, kind: item.kind, title: item.title, at: new Date(now).toISOString() }; await writeState(d.bucket, fresh, now);
    return d.json({ ok: true, key: b.key, platform, status: "posted", url: "https://www.facebook.com/" + sent.id });
  }
  const status = b.status ?? "pending";
  if (!["pending", "posted", "rejected"].includes(String(status))) return d.error(400, "invalid_status", "Invalid status");
  // Odrzucenie i przywrócenie bez platformy dotyczy całego materiału.
  const slots = b.platform === undefined && status === "rejected" ? [b.key + "#all"] : [platform === "x" ? b.key : b.key + "#" + platform];
  const state = await readState(d.bucket), known = [b.key, ...["all", ...PLATFORMS].map((p) => b.key + "#" + p)].map((k) => state[k]).find(Boolean);
  const item = known ? null : (await collect(sql, d, now)).items.find((i) => i.key === b.key);
  if (!known && !item) return d.error(404, "item_not_found", "This post is no longer in the queue");
  if (status === "pending" && b.platform === undefined) { delete state[b.key + "#all"]; }
  for (const k of slots) {
    const old = state[k];
    state[k] = { status: status as Saved["status"], text: text ?? old?.text ?? (status === "posted" && platform === "x" ? item?.variants[0] : undefined), kind: known?.kind ?? item!.kind, title: known?.title ?? item!.title, at: new Date(now).toISOString() };
  }
  await writeState(d.bucket, state, now);
  return d.json({ ok: true, key: b.key, platform: b.platform ?? null, status });
}
