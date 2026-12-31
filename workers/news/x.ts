// Insiderzy na X przez płatne API (właściciel, 30.12.2026, 9:55 i 10:01): 12 osób, najwyżej ok. 10 USD miesięcznie, same konkrety. Plotki, zapowiedzi i szum odpadają.
// Płacimy za każdy zwrócony post, więc pierwszy filtr jest w zapytaniu, a drugi (keepPost) chroni poczekalnię i limit AI. Bez klucza X_BEARER_TOKEN nic nie działa i nic nie kosztuje.
import type { Sport } from "./feeds";
import { fold } from "./network";

export interface Person { id: string; user: string; name: string; sport: Sport; group: Group }
export type Group = "romano" | "football" | "us" | "f1";
const p = (group: Group, sport: Sport, user: string, name: string): Person => ({ id: "x-" + fold(name).replace(/ /g, "-"), user, name, sport, group });
export const PEOPLE: Person[] = [
  p("romano", "football", "FabrizioRomano", "Fabrizio Romano"),
  p("football", "football", "David_Ornstein", "David Ornstein"), p("football", "football", "Plettigoal", "Florian Plettenberg"), p("football", "football", "DiMarzio", "Gianluca Di Marzio"),
  p("us", "nba", "ShamsCharania", "Shams Charania"), p("us", "nba", "TheSteinLine", "Marc Stein"), p("us", "nhl", "FriedgeHNIC", "Elliotte Friedman"), p("us", "nhl", "PierreVLeBrun", "Pierre LeBrun"), p("us", "nfl", "AdamSchefter", "Adam Schefter"), p("us", "nfl", "RapSheet", "Ian Rapoport"),
  p("f1", "f1", "lawrobarretto", "Lawrence Barretto"), p("f1", "f1", "ChrisMedlandF1", "Chris Medland"),
];
/** Cena posta, zapytania o liczbę i profilu (docs.x.com, 30.12.2026). Limity w postach: miesiąc, doba (UTC) z podziałem na grupy, żeby styczniowe okno nie zjadło NBA i NFL. */
export const PRICE = { post: 0.005, count: 0.005, user: 0.01 }, MONTH_POSTS = 1800, MONTH_CAP_USD = 10;
export const DAY_POSTS: Record<Group, number> = { romano: 12, football: 14, us: 28, f1: 6 }, EVERY: Record<Group, number> = { romano: 5, football: 5, us: 5, f1: 30 }, PAGE = 10;

// ---------- pierwszy filtr: zapytanie (najwyżej 512 znaków) ----------
// U Romano „here we go” przechodzi zawsze. Reszta tylko ze słowem o dokonanym fakcie i bez słów zdradzających plotkę.
const NOISE = "-podcast -\"here we go soon\"";
const WORDS: Record<Group, string> = {
  romano: `("here we go" OR (("deal done" OR "done deal" OR medical OR signs OR signed OR sacked OR appointed OR "part ways" OR "head coach" OR injury OR injured OR surgery OR "ruled out" OR ACL OR official) -interested -interest -monitoring -bid -talks -race -rumours))`,
  football: `("here we go" OR (("deal done" OR "done deal" OR agreed OR medical OR signs OR signed OR sacked OR appointed OR "head coach" OR injury OR injured OR surgery OR "ruled out" OR ACL OR ufficiale OR visite OR esonerato OR infortunio) -interested -interest -monitoring -rumours))`,
  us: `(out OR injury OR injured OR surgery OR questionable OR doubtful OR trade OR traded OR trading OR signing OR agreed OR fired OR hired OR hiring OR waived OR suspended OR activated OR "injured reserve" OR ACL OR MRI) -interested -monitoring`,
  f1: `(confirmed OR announced OR signs OR signed OR replaces OR replacing OR contract OR injured OR injury OR "team principal" OR seat) -interested -rumours`,
};
export const query = (group: Group, people: Person[]) => (people.length > 1 ? "(" + people.map((x) => "from:" + x.user).join(" OR ") + ")" : "from:" + people[0]!.user) + ` ${WORDS[group]} -is:reply -is:retweet ${NOISE}`;

// ---------- drugi filtr: treść ----------
const DONE = /\b(here we go|deal (?:is )?(?:done|agreed|completed|sealed|in place)|done deal|(?:agree[sd]?|reach(?:ed)?) (?:a |an |on a |on an )?(?:deal|agreement|terms)|agreed to .{0,60}?(?:deal|terms|join|sign|trade|contract|extension)|medical (?:booked|scheduled|completed|today|tomorrow|done|is the next)|contracts? (?:is |are |all )?signed|has signed|have signed|signs|signed (?:a|an|by|until|for|with)|officially|official(?=\s*[:,!.])|confirmed(?=\s*[:,!.])|unveiled|(?:is|are) (?:signing|hiring|trading|acquiring|waiving|releasing|finalizing)|(?:is|are|has been|have been) (?:being )?(?:traded|acquired|hired|signed|waived)|(?:traded|waived|acquired) (?:to|by|from)|ufficiale|visite mediche|affare fatto|ha firmato)\b|here we go!/i;
const HURT = /\b(injur(?:y|ies|ed)|surgery|ruled out|out (?:for|indefinitely|tonight|until|vs|against|at least|today|tomorrow|sunday|monday|week)|is out|will miss|to miss|sidelined|torn|tear|acl|mri|fracture[ds]?|broken|sprain(?:ed)?|strain(?:ed)?|concussion|hamstring|questionable|doubtful|injured reserve|placed on ir|activated|returns? (?:tonight|to|from)|will (?:play|return|start)|cleared|suspended|suspension|infortunio|lesione|verletz\w*)\b/i;
const COACH = /\b(sack(?:s|ed)?|fire[sd]?|part(?:s|ed)? ways|dismiss(?:es|ed)?|steps? down|resign(?:s|ed)?|relieved of|(?:appoint|name|hire)(?:s|d|ed)? .{0,60}(?:head coach|manager|team principal|as coach)|new (?:head coach|manager|team principal)|esonera\w*|entlassen)\b/i;
const RUMOUR = /\b(interest(?:ed)?|monitoring|keen on|considering|could|might|may (?:leave|join|move|sign)|in talks|talks (?:are |remain |still )*(?:ongoing|continue|planned|with|over)|advanced talks|negotiat\w+|bids?|proposals?|(?:opening|new|verbal) offer|target(?:s|ed)?|shortlist|rumou?rs?|exploring|open to|wants? to|would like|race for|expected to (?:bid|move|push|leave)|not (?:a )?done|no agreement|nothing (?:agreed|done)|close to|closing in|on the verge|here we go soon|soon here we go)\b/i;
const NOT = /\b(no|not|without|avoid(?:ed|s)?) (?:any |a )?(?:here we go|serious injury)|\b(podcast|episode|youtube|newsletter|full story|live now|giveaway|sponsor(?:ed)?|promo ?code|ad)\b|#ad\b|\bpartnership with\b|\bon this day\b|\bhappy birthday\b|\byears? ago today\b/i;
const QUOTE = /^[^\p{L}\p{N}]*(?:🗣|💬|["“«])/u, STATS = /\b(?:\d+ goals?|goals? and assists?|man of the match|motm|top scorer|record)\b/i;
export type Why = "concrete" | "noise" | "quote" | "rumour" | "nothing";
/** Zostaje dokonany transfer, zmiana trenera albo zdrowie i dostępność zawodnika. „here we go” wygrywa ze słowami typu „interest from other clubs”. */
export function keepPost(raw: string): Why {
  const t = raw.replace(/https?:\/\/\S+/g, " ").replace(/\s+/g, " ").trim(), sure = /here we go\b(?! soon)/i.test(t) && !/\b(?:no|not|not yet|soon|almost|waiting for(?: the)?) here we go/i.test(t);
  if (t.length < 20 || NOT.test(t)) return "noise"; if (sure || /^\W*(?:breaking\W+)?official(?:ly)?\b(?! (?:bid|proposal|offer|talks))/i.test(t)) return "concrete";
  const hurt = HURT.test(t), coach = COACH.test(t), done = DONE.test(t);
  if (QUOTE.test(t) && !hurt) return "quote"; if (RUMOUR.test(t) && !(hurt && !/\b(?:bids?|interest(?:ed)?|talks)\b/i.test(t))) return "rumour";
  return hurt || coach || (done && !STATS.test(t)) ? "concrete" : "nothing";
}
export const isDone = (t: string) => DONE.test(t) || COACH.test(t);
/** Tytuł i zajawka wpisu, bez linków i emotikonów. */
export function postItem(text: string): { title: string; description: string | null } {
  const t = text.replace(/https?:\/\/\S+/g, " ").replace(/&amp;/g, "&").replace(/&lt;|&gt;/g, " ").replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}\u200d\ufe0f\u20e3\u{e0020}-\u{e007f}]/gu, " ").replace(/\s+/g, " ").trim();
  const cut = t.length <= 190 ? t.length : Math.max(t.lastIndexOf(". ", 190) + 1, t.lastIndexOf("! ", 190) + 1) || t.lastIndexOf(" ", 190); return { title: t.slice(0, cut).trim(), description: t.slice(cut).trim().slice(0, 400) || null };
}

// ---------- licznik i harmonogram ----------
export interface XState { month: string; posts: number; usd: number; day: string; by: Partial<Record<Group, number>>; next: Partial<Record<Group, number>>; since: Partial<Record<Group, number>>; kept: number; rest?: number; error?: string; checked?: number; refused?: string[]; ids?: Record<string, string>; week?: Record<string, number>; last?: Partial<Record<Group, { id: string; at: number }>> }
export function roll(s: XState | undefined, now: number): XState {
  const day = new Date(now).toISOString().slice(0, 10), month = day.slice(0, 7), base: XState = s ?? { month, posts: 0, usd: 0, day, by: {}, next: {}, since: {}, kept: 0 };
  return { ...base, ...(base.month === month ? {} : { month, posts: 0, usd: 0, kept: 0 }), ...(base.day === day ? {} : { day, by: {} }) };
}
/** Grupy do odczytania teraz. Strona wyników to najwyżej 10 postów, więc limit można przekroczyć najwyżej o nią. */
export const dueGroups = (s: XState, now: number): Group[] => s.posts + PAGE > MONTH_POSTS || s.usd + PAGE * PRICE.post > MONTH_CAP_USD || (s.rest ?? 0) > now ? [] : (Object.keys(DAY_POSTS) as Group[]).filter((g) => (s.next[g] ?? 0) <= now && (s.by[g] ?? 0) < DAY_POSTS[g]);
/** Od poprzedniego odczytu z zapasem 2 minut, najwyżej 3 godziny wstecz: po przerwie nie kupujemy starych postów. */
export const startTime = (s: XState, g: Group, now: number) => new Date(Math.max((s.since[g] ?? now - 3600e3) - 120e3, now - 3 * 3600e3)).toISOString().slice(0, 19) + "Z";

/** Od ostatniego przeczytanego postu, żeby ten sam nie wracał z zapasu i nie był liczony drugi raz (31.12.2026). X przyjmuje numery z ostatnich 7 dni, więc starszy zastępuje czas. */
export const from = (s: XState, g: Group, now: number): Record<string, string> => { const l = s.last?.[g]; return l && now - l.at < 5 * 86400e3 ? { since_id: l.id } : { start_time: startTime(s, g, now) }; };

export interface Post { id: string; text: string; at: string; person: Person }
type Json = { status: number; body: any };
async function get(token: string, path: string, params: Record<string, string>): Promise<Json> {
  const r = await fetch("https://api.x.com/2/" + path + "?" + new URLSearchParams(params), { signal: AbortSignal.timeout(12e3), headers: { authorization: "Bearer " + token, "user-agent": "OwltipsNews/1 (+https://owltips.app)" } });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const refuse = (s: XState, status: number, now: number) => { s.error = "x:" + status; s.rest = now + (status === 429 ? 15 : [401, 402, 403].includes(status) ? 360 : 30) * 60e3; };
/** Raz na początku: czy konta należą do tych osób (konta podszywające się odpadają) i ile postów po filtrze dała każda w ostatnim tygodniu. Ok. 0,18 USD. */
export async function check(token: string, s: XState, now: number): Promise<void> {
  const u = await get(token, "users/by", { usernames: PEOPLE.map((x) => x.user).join(","), "user.fields": "public_metrics" }); if (u.status !== 200) return refuse(s, u.status, now);
  const found: any[] = u.body?.data ?? []; s.usd += found.length * PRICE.user;
  s.refused = PEOPLE.filter((x) => { const a = found.find((y) => String(y.username).toLowerCase() === x.user.toLowerCase()); return !a || !fold(String(a.name)).includes(fold(x.name).split(" ").pop()!) || Number(a.public_metrics?.followers_count) < 30_000; }).map((x) => x.id);
  s.ids = Object.fromEntries(PEOPLE.flatMap((x) => { const a = found.find((y) => String(y.username).toLowerCase() === x.user.toLowerCase()); return a && !s.refused!.includes(x.id) ? [[x.id, String(a.id)]] : []; })); s.week = {};
  for (const x of PEOPLE) { if (s.refused.includes(x.id)) continue; const c = await get(token, "tweets/counts/recent", { query: query(x.group, [x]), granularity: "day" }); if (c.status !== 200) return refuse(s, c.status, now); s.usd += PRICE.count; s.week[x.id] = Number(c.body?.meta?.total_tweet_count ?? 0); }
  s.checked = now; delete s.error;
}
/** Nowe posty jednej grupy. Autora poznajemy po numerze konta zapisanym przy sprawdzeniu: profile w odpowiedzi są płatne osobno. */
export async function read(token: string, s: XState, g: Group, now: number): Promise<Post[]> {
  const people = PEOPLE.filter((x) => x.group === g && !s.refused?.includes(x.id)); s.next[g] = now + EVERY[g] * 60e3; if (!people.length) return [];
  const r = await get(token, "tweets/search/recent", { query: query(g, people), max_results: String(PAGE), ...from(s, g, now), "tweet.fields": "author_id,created_at" }); if (r.status !== 200) { refuse(s, r.status, now); return []; }
  const list: any[] = r.body?.data ?? []; s.posts += list.length; s.usd += list.length * PRICE.post; s.by[g] = (s.by[g] ?? 0) + list.length; s.since[g] = now; delete s.error;
  for (const t of list) { const id = String(t.id), was = s.last?.[g]?.id ?? ""; if (/^\d+$/.test(id) && (id.length > was.length || (id.length === was.length && id > was))) s.last = { ...s.last, [g]: { id, at: Date.parse(t.created_at ?? "") || now } }; }
  return list.flatMap((t) => { const person = people.find((x) => s.ids?.[x.id] === String(t.author_id)); return person ? [{ id: String(t.id), text: String(t.text ?? ""), at: String(t.created_at ?? new Date(now).toISOString()), person }] : []; });
}
