// Silnik AI Owltips (22.12.2026): fakty dla analizy typu i kontrola szkicu.
// Zasada: kod liczy (bilanse, wybór nawierzchni, zaokrąglenia), model tylko pisze tekst z gotowej listy faktów.
// Po generowaniu checkDraft() oznacza liczby i nazwy spoza faktów oraz zakazane słowa — szkic zatwierdza admin.

import { VOICE_RULE } from "./voice";
export interface TipContext {
  market_key: string;
  selection_key: string;
  line_value?: number | null;
  selection_label?: string | null;
  odds?: number | null;
  provider?: string | null;
  players: { a: string; b: string };
  tournament?: { tournament_name?: string | null; category?: string | null; tour?: string | null; city?: string | null; country?: string | null; surface?: string | null; indoor?: boolean | null } | null;
  scheduled_at?: string | null;
  model?: { a?: number | null; b?: number | null } | null;
  books?: number | null;
  statistics?: Record<string, any> | null;
  news?: { source?: string | null; title?: string | null; summary?: string | null }[];
}

const PROVIDERS: Record<string, string> = { sts: "STS", efortuna: "Fortuna", lvbet: "LVBet", superbet: "Superbet", betclic: "Betclic", betfan: "Betfan" };
const SURFACE_PL: Record<string, string> = { Hard: "korty twarde", Clay: "korty ziemne", Grass: "korty trawiaste" };

/** Liczba po polsku: przecinek dziesiętny, najwyżej 1 miejsce po przecinku, bez „,0”. */
export function num(v: unknown, digits = 1): string | null {
  const n = Number(v);
  if (v === null || v === undefined || v === "" || !Number.isFinite(n)) return null;
  return String(Number(n.toFixed(digits))).replace(".", ",");
}
const pct = (v: unknown) => { const n = Number(v); if (v === null || v === undefined || !Number.isFinite(n)) return null; return num(n <= 1 && n >= 0 && !Number.isInteger(n) ? n * 100 : n) + "%"; };
const plDate = (iso?: string | null) => { const t = Date.parse(String(iso ?? "")); if (!Number.isFinite(t)) return null; return new Date(t).toLocaleDateString("pl-PL", { timeZone: "Europe/Warsaw", day: "2-digit", month: "2-digit", year: "numeric" }); };

export function selectionText(c: TipContext): string {
  const m = String(c.market_key || "").toUpperCase();
  const line = num(c.line_value, 2);
  if (c.selection_key === "player_a") return `${c.players.a} wygra mecz`;
  if (c.selection_key === "player_b") return `${c.players.b} wygra mecz`;
  const side = c.selection_key === "over" ? "Powyżej" : c.selection_key === "under" ? "Poniżej" : c.selection_label ?? c.selection_key;
  if (/SETS/.test(m)) return `${side} ${line ?? ""} seta w meczu`.replace(/\s+/g, " ");
  if (/GAMES/.test(m)) return `${side} ${line ?? ""} gema w meczu`.replace(/\s+/g, " ");
  return String(c.selection_label ?? c.selection_key);
}

/** Odmiana po polsku: 1 wygrana, 2–4 wygrane, 5+ wygranych. */
export function plural(n: number, one: string, few: string, many: string): string {
  const d = n % 10, t = n % 100;
  return n === 1 ? one : d >= 2 && d <= 4 && (t < 12 || t > 14) ? few : many;
}

function formCount(form: unknown): { w: number; l: number; n: number } | null {
  if (!Array.isArray(form) || !form.length) return null;
  const last = form.slice(0, 10);
  const w = last.filter((m: any) => m?.result === "W").length;
  return { w, l: last.length - w, n: last.length };
}

/** Lista faktów do analizy: tylko to, co jest w danych, policzone i sformatowane przez kod. */
export function buildTipFacts(c: TipContext): { header: string[]; facts: string[] } {
  const t = c.tournament ?? {};
  const surface = t.surface && SURFACE_PL[t.surface] ? t.surface : null;
  const place = [t.city, t.country].filter(Boolean).join(", ");
  const where = t.tournament_name ? t.tournament_name + (place ? ` (${place})` : "") : place;
  const kind = [t.tour && t.category ? String(t.category).replace("_", " ") : t.tour, surface ? SURFACE_PL[surface] + (t.indoor ? " w hali" : "") : null].filter(Boolean).join(", ");
  const header = [
    `TYP: ${selectionText(c)}${c.odds ? ` (kurs ${num(c.odds, 2)}${c.provider ? ", " + (PROVIDERS[String(c.provider).toLowerCase()] ?? c.provider) : ""})` : ""}.`,
    `MECZ: ${c.players.a} – ${c.players.b}${where ? ", " + where : ""}${kind ? ", " + kind : ""}${plDate(c.scheduled_at) ? ", " + plDate(c.scheduled_at) : ""}.`,
  ];
  const facts: string[] = [];
  const st = c.statistics ?? {};
  const pa = st?.players?.a, pb = st?.players?.b;
  const A = c.players.a, B = c.players.b;
  const ra = pa?.ranking?.rank, rb = pb?.ranking?.rank;
  if (ra != null || rb != null) {
    const tour = String(st?.tour ?? t.tour ?? "").toUpperCase();
    const part = (n: string, r: any) => r?.rank != null ? `${n} ${r.rank}.${r.points != null ? ` (${r.points} pkt)` : ""}` : `${n} bez rankingu w danych`;
    facts.push(`Ranking${tour === "ATP" || tour === "WTA" ? " " + tour : ""}: ${part(A, pa?.ranking)}, ${part(B, pb?.ranking)}.`);
  }
  const h = st?.head_to_head;
  if (h && Number(h.total_matches) > 0) {
    facts.push(`H2H: ${A} ${h.player_a_wins} – ${h.player_b_wins} ${B} (${h.total_matches} ${plural(Number(h.total_matches), "mecz", "mecze", "meczów")} w archiwum).`);
    const last = Array.isArray(h.matches) ? h.matches[0] : null;
    if (last?.winner && last?.score) facts.push(`Ostatni mecz bezpośredni${plDate(last.date) ? " (" + plDate(last.date) + ")" : ""}: zwycięstwo ${last.winner}, ${last.score}${last.surface ? ", " + (SURFACE_PL[last.surface] ?? last.surface) : ""}.`);
  } else if (h) {
    facts.push("H2H: brak meczów bezpośrednich w archiwum.");
  }
  const fa = formCount(pa?.form), fb = formCount(pb?.form);
  if (fa || fb) {
    const part = (n: string, f: ReturnType<typeof formCount>) => f ? `${n} ${f.w} ${plural(f.w, "wygrana", "wygrane", "wygranych")} i ${f.l} ${plural(f.l, "porażka", "porażki", "porażek")}` : `${n} brak danych`;
    facts.push(`Forma, ostatnie mecze w archiwum (do 10): ${part(A, fa)}; ${part(B, fb)}.`);
  }
  // Statystyki gemów: dla nawierzchni turnieju, jeśli są; inaczej wszystkie nawierzchnie.
  const block = (p: any) => {
    const s = p?.stats ?? {};
    const bs = surface && s.by_surface?.[surface];
    return bs && (bs.games_sample_matches_lifetime ?? 0) > 0 ? { s: bs, label: SURFACE_PL[surface!] } : { s, label: "wszystkie nawierzchnie" };
  };
  const ba = block(pa), bb = block(pb);
  const gem = (key: "service" | "return") => {
    const f = (p: { s: any }, n: string) => {
      const life = pct(p.s[`${key}_games_won_pct_lifetime`]), l5 = pct(p.s[`${key}_games_won_pct_last5`]);
      return life || l5 ? `${n} ${[life ? life + " od 2020" : null, l5 ? l5 + " w ostatnich 5 meczach" : null].filter(Boolean).join(" i ")}` : null;
    };
    const xa = f(ba, A), xb = f(bb, B);
    if (xa || xb) facts.push(`% wygranych gemów ${key === "service" ? "serwisowych" : "returnowych"} (${ba.label === bb.label ? ba.label : ba.label + " / " + bb.label}): ${[xa, xb].filter(Boolean).join("; ")}.`);
  };
  // Breakpointy (właściciel, 27.12.2026): te same liczby co w szczegółach typu. Starsze typy ich nie mają, wtedy faktu nie ma.
  const breaks = (key: "converted" | "saved") => {
    const f = (p: { s: any }, n: string) => {
      const life = pct(p.s[`bp_${key}_pct_lifetime`]), l5 = pct(p.s[`bp_${key}_pct_last5`]), won = p.s[`bp_${key}_last5`], of = p.s[key === "converted" ? "bp_chances_last5" : "bp_faced_last5"];
      return life || l5 ? `${n} ${[life ? life + " od 2020" : null, l5 ? `${l5} w ostatnich 5 meczach${won != null && of ? ` (${won} z ${of})` : ""}` : null].filter(Boolean).join(" i ")}` : null;
    };
    const xa = f(ba, A), xb = f(bb, B);
    if (xa || xb) facts.push(`% ${key === "converted" ? "wykorzystanych" : "obronionych"} breakpointów (${ba.label === bb.label ? ba.label : ba.label + " / " + bb.label}): ${[xa, xb].filter(Boolean).join("; ")}.`);
  };
  if (pa || pb) { gem("service"); gem("return"); breaks("converted"); breaks("saved"); }
  const ma = pa?.stats?.minutes_7d, mb = pb?.stats?.minutes_7d; // 7 dni przed meczem (właściciel, 29.12.2026, 14:15)
  if (ma != null || mb != null) facts.push(`Minuty na korcie w ostatnich 7 dniach: ${A} ${ma ?? "brak danych"}, ${B} ${mb ?? "brak danych"}.`);
  const small = [[A, ba], [B, bb]].filter(([, b]: any) => { const n = b.s?.games_sample_matches_lifetime; return n != null && n > 0 && n < 20; }) as [string, { s: any; label: string }][];
  for (const [n, b] of small) facts.push(`Uwaga: archiwum ${n} to tylko ${b.s.games_sample_matches_lifetime} ${plural(Number(b.s.games_sample_matches_lifetime), "mecz", "mecze", "meczów")} (${b.label}) od 2020 — mała próbka.`);
  const pm = c.model;
  if (pm && (pm.a != null || pm.b != null)) {
    const sel = c.selection_key === "player_b" ? "b" : c.selection_key === "player_a" ? "a" : null;
    if (sel) facts.push(`Nasza prognoza: prawdopodobieństwo wygranej ${sel === "a" ? A : B} ${pct(pm[sel])}, rywala ${pct(pm[sel === "a" ? "b" : "a"])}.`);
    else facts.push(`Nasza prognoza: prawdopodobieństwo wygranej ${A} ${pct(pm.a)}, ${B} ${pct(pm.b)}.`);
  }
  if (c.books != null && c.books > 0) facts.push(`Kursy porównane u ${c.books} bukmacherów.`);
  for (const n of (c.news ?? []).slice(0, 3)) {
    const text = String(n.summary || n.title || "").trim().slice(0, 400);
    if (text) facts.push(`News${n.source ? " (" + n.source + ")" : ""}: ${text}`);
  }
  return { header, facts };
}

export const TIP_SYSTEM_PROMPT = [
  "Jesteś analitykiem tenisowym serwisu Owltips. Piszesz krótką analizę typu po polsku: 80–130 słów, 2 akapity, bez nagłówków, list i emoji.",
  "Zasady bezwzględne:",
  "- Używaj WYŁĄCZNIE faktów z listy FAKTY. Niczego nie licz sam i nie dodawaj innych liczb, imion, nazwisk, kontuzji, motywacji ani stylu gry.",
  "- Liczby przepisuj dokładnie tak, jak są zapisane w FAKTACH (przecinek dziesiętny). Liczby zapisuj cyframi.",
  "- Nie używaj słów: pewniak, pewny, gwarancja, gwarantowany, murowany, zakład.",
  VOICE_RULE,
  "- Każdą liczbę podaj najwyżej raz. Ostatnie zdanie o ryzyku nie może powtarzać wcześniejszego faktu.",
  "- Pisz rzeczowo. Poprawna polszczyzna: „gemy serwisowe”, „gemy returnowe”, „wykorzystane breakpointy”, „obronione breakpointy”, odmiana nazwisk.",
  "- Wybierz 4–6 najważniejszych faktów, porównaj zawodników i wyjaśnij, co przemawia za typem.",
  "- Ostatnie zdanie: krótko o ryzyku, oparte na FAKTACH.",
  "Zwróć sam tekst analizy.",
].join("\n");

export function tipPrompt(c: TipContext): { system: string; user: string; source: string } {
  const { header, facts } = buildTipFacts(c);
  const user = header.join("\n") + "\nFAKTY:\n" + facts.map((f) => "- " + f).join("\n");
  return { system: TIP_SYSTEM_PROMPT, user, source: user };
}

const BANNED = ["pewniak", "pewny", "pewna wygrana", "gwarancj", "gwarantowan", "murowan", "100%"];
const numbersIn = (s: string) => (s.match(/\d+(?:[.,]\d+)?/g) ?? []).map((x) => x.replace(",", ".").replace(/^0+(?=\d)/, ""));
const words = (s: string) => s.normalize("NFC").split(/[^\p{L}'’-]+/u).filter(Boolean);

/** Kontrola szkicu: liczby i nazwy spoza źródła, zakazane słowa, długość. Zwraca listę ostrzeżeń (puste = OK). */
export function checkDraft(text: string, source: string, opts: { minWords?: number; maxWords?: number } = {}): string[] {
  const warnings: string[] = [];
  const allowed = new Set(numbersIn(source).flatMap((n) => [n, String(Number(n))]));
  const extra = [...new Set(numbersIn(text).filter((n) => !allowed.has(n) && !allowed.has(String(Number(n)))))];
  if (extra.length) warnings.push("Liczby spoza danych: " + extra.slice(0, 8).join(", "));
  const lower = text.toLowerCase();
  const banned = BANNED.filter((b) => lower.includes(b));
  if (banned.length) warnings.push("Zakazane słowa: " + banned.join(", "));
  // Nazwy własne w środku zdania (wielka litera nie po kropce), których rdzenia nie ma w źródle.
  const stems = new Set(words(source).filter((w) => /^\p{Lu}/u.test(w)).map((w) => w.toLowerCase().slice(0, 5)));
  const unknown = new Set<string>();
  for (const sentence of text.split(/(?<=[.!?…])\s+|\n+/)) {
    const ws = words(sentence);
    for (let i = 1; i < ws.length; i++) {
      const w = ws[i];
      if (!/^\p{Lu}/u.test(w) || w.length < 3) continue;
      if (!stems.has(w.toLowerCase().slice(0, 5))) unknown.add(w);
    }
  }
  if (unknown.size) warnings.push("Nazwy spoza danych: " + [...unknown].slice(0, 8).join(", "));
  const n = words(text).length;
  if (opts.minWords && n < opts.minWords) warnings.push(`Za krótko: ${n} słów`);
  if (opts.maxWords && n > opts.maxWords) warnings.push(`Za długo: ${n} słów`);
  return warnings;
}

// ---------------- Wpisy z newsów (22.12.2026) ----------------
export interface NewsSource { source: string; title: string; description?: string | null; published_at?: string | null; /** Sama plotka: tekst musi to mówić. */ unconfirmed?: boolean }
export interface NewsExtra { facts: string[]; from: number; to: number; now: number }
export const NEWS_SYSTEM_PROMPT = [
  "Jesteś redaktorem serwisu sportowego Owltips (piłka nożna, tenis, koszykówka, hokej, Formuła 1, NFL, Counter-Strike). Na podstawie krótkich informacji z mediów piszesz WŁASNY, oryginalny artykuł po polsku.",
  "Zasady bezwzględne:",
  "- Tylko fakty z danych. Nie dodawaj dat, wyników, nazwisk, cytatów ani okoliczności, których nie ma w danych.",
  "- Imiona i nazwiska zawodników pisz DOKŁADNIE tak, jak na liście ZAWODNICY (jeśli jest). Nie dopisuj imion, których nie znasz.",
  "- FAKTY DODATKOWE (jeśli są) to sprawdzone dane: wiek, kariera, tabela, wyniki, najbliższy mecz. Użyj tylko tych, które pomagają zrozumieć wiadomość, w osobnym akapicie po niej. O klubie podaj najwyżej miejsce, punkty i 1–2 ostatnie wyniki pełnym zdaniem, nie przepisuj listy liczb. Nie łącz ich z wiadomością związkiem, którego nie ma w danych (np. nie pisz, że transfer ma poprawić miejsce w tabeli).",
  "- Sprawdź daty: jeśli mecz lub termin z wiadomości według pola DZIŚ już minął, nie pisz o nim jak o przyszłym.",
  "- Nie powtarzaj tej samej informacji innymi słowami i nie wyjaśniaj rzeczy oczywistych (np. co robi pomocnik).",
  "- Nie dopisuj celów, ocen, opinii ani zapowiedzi, których nie ma w danych. Gdy fakty się kończą — zakończ tekst.",
  "- Nie tłumacz zdań źródła jeden do jednego — napisz tekst własnymi słowami. Najwyżej jeden krótki cytat, przetłumaczony na polski, w cudzysłowie „…”.",
  "- Pole pewnosc = \"niepotwierdzone\": to doniesienia, nie fakt. Napisz to w tytule i we wstępie („według…”, „media:”) i podaj, kto o tym pisze. Nie pisz, że coś się stało.",
  "- Długość wynika z faktów. Pole DŁUGOŚĆ to orientacja: wykorzystaj wszystkie istotne fakty ze wszystkich źródeł, a gdy się skończą, zakończ, nawet poniżej tej liczby. Liczby zapisuj cyframi.",
  "- Ton rzeczowy, bez clickbaitu i bez zachęt do gry.",
  "Zwróć WYŁĄCZNIE poprawny JSON (bez ```), z polami:",
  '{"title": "tytuł do 70 znaków", "alt_titles": ["3 inne tytuły"], "lead": "1–2 zdania", "body_markdown": "akapity po 2–4 zdania; do 150 słów bez nagłówków, powyżej 1–3 konkretne nagłówki ##; najważniejsze w pierwszym akapicie", "seo_title": "do 60 znaków", "meta_description": "do 155 znaków", "slug": "male-litery-bez-polskich-znakow", "tags": ["3–6 tagów"]}',
].join("\n");

const warsaw = (t: number) => (Number.isFinite(t) ? new Date(t).toLocaleString("pl-PL", { timeZone: "Europe/Warsaw", weekday: "long", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
export function newsPrompt(sources: NewsSource[], players: string[], extra?: NewsExtra): { system: string; user: string; source: string } {
  const data = { zrodla: sources.slice(0, 10).map((s) => ({ zrodlo: s.source, tytul: s.title, opis: s.description ?? "", ...(s.published_at ? { opublikowano: warsaw(Date.parse(s.published_at)) } : {}), ...(s.unconfirmed ? { pewnosc: "niepotwierdzone" } : {}) })) };
  const user = (extra ? "DZIŚ: " + warsaw(extra.now) + "\nDŁUGOŚĆ: ok. " + extra.from + "–" + extra.to + " słów\n" : "") + (players.length ? "ZAWODNICY (pisownia z bazy Owltips): " + players.join(", ") + "\n" : "") + "Informacje (JSON):\n" + JSON.stringify(data) + (extra?.facts.length ? "\nFAKTY DODATKOWE:\n" + extra.facts.map((x) => "- " + x).join("\n") : "");
  return { system: NEWS_SYSTEM_PROMPT, user, source: user };
}

export interface NewsDraft { title: string; alt_titles: string[]; lead: string; body_md: string; seo_title: string; meta_description: string; slug: string; tags: string[] }
/** Odczyt JSON z odpowiedzi modelu (także w bloku ```json). */
export function parseNewsDraft(text: string): NewsDraft | null {
  const raw = String(text ?? "").trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
  const start = raw.indexOf("{"), end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const d = JSON.parse(raw.slice(start, end + 1));
    const s = (v: unknown, n: number) => typeof v === "string" ? v.trim().slice(0, n) : "";
    const arr = (v: unknown, n: number, m: number) => Array.isArray(v) ? v.map((x) => s(x, m)).filter(Boolean).slice(0, n) : [];
    const out = { title: s(d.title, 140), alt_titles: arr(d.alt_titles, 3, 140), lead: s(d.lead, 400), body_md: s(d.body_markdown ?? d.body_md, 20000),
      seo_title: s(d.seo_title, 70), meta_description: s(d.meta_description, 170), slug: s(d.slug, 90), tags: arr(d.tags, 8, 40) };
    return out.title && out.body_md ? out : null;
  } catch { return null; }
}

/** Kandydaci na nazwiska z tytułów i opisów (słowa z wielkiej litery, min. 4 znaki) — do wyszukania w bazie zawodników. */
export function nameCandidates(sources: NewsSource[]): string[] {
  const stop = new Set(["The", "This", "That", "With", "From", "After", "Open", "Australian", "French", "Masters", "Cup", "Finals", "Tennis", "Majors", "January", "February", "March", "April", "June", "July", "August", "September", "October", "November", "December", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday", "Italian", "Russian", "American", "British", "French", "Spanish", "German", "Melbourne", "Paris", "London", "World", "Grand", "Slam", "King", "Billie", "Jean", "Davis", "United", "States"]);
  const words = sources.flatMap((s) => (String(s.title) + " " + String(s.description ?? "")).match(/\b\p{Lu}[\p{L}'’-]{3,}/gu) ?? []);
  return [...new Set(words.filter((w) => !stop.has(w)))].slice(0, 12);
}
