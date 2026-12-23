// Alerty Telegram (OT-ADR-17, 6.B.6): czysta logika — preferencje, wybór
// sygnałów dla użytkownika, klucze deduplikacji, treść wiadomości.
import type { MarketValueEvent, MarketValueSignal } from "../shared/market-value";
import type { DroppingOddsEvent } from "../shared/dropping-odds";
import type { MarketMoveEvent } from "../shared/market-move";

export type Plan = "free" | "premium";

export interface AlertPrefs {
  value: { enabled: boolean; stale_only: boolean; min_ev: number };
  dropping: { enabled: boolean; min_drop: number };
  move: { enabled: boolean; min_shift: number };
  news: { enabled: boolean };
  quiet: { enabled: boolean; from: string; to: string };
}

export const DEFAULT_PREFS: AlertPrefs = {
  value: { enabled: true, stale_only: true, min_ev: 3 },
  dropping: { enabled: true, min_drop: 5 },
  move: { enabled: true, min_shift: 6 },
  news: { enabled: true },
  quiet: { enabled: true, from: "23:00", to: "08:00" },
};

// Limity alertów na dobę dla planu Free; Premium bez limitu (jak listy na stronie).
export const FREE_DAILY = { value: 3, dropping: 3, move: 3, news: 3 } as const;
// Bezpiecznik dla każdego planu: tyle sygnałów jednego rodzaju w jednej wiadomości.
export const MAX_PER_DIGEST = 10;

const clamp = (n: unknown, lo: number, hi: number, d: number) => { const x = Number(n); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
const hhmm = (v: unknown, d: string) => (typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : d);
const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);

export function normalizePrefs(input: unknown, base: AlertPrefs = DEFAULT_PREFS): AlertPrefs {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, any>;
  const v = i.value ?? {}, d = i.dropping ?? {}, mv = i.move ?? {}, nw = i.news ?? {}, q = i.quiet ?? {};
  const bm = base.move ?? DEFAULT_PREFS.move;
  return {
    value: { enabled: bool(v.enabled, base.value.enabled), stale_only: bool(v.stale_only, base.value.stale_only), min_ev: clamp(v.min_ev, 3, 50, base.value.min_ev) },
    dropping: { enabled: bool(d.enabled, base.dropping.enabled), min_drop: clamp(d.min_drop, 5, 80, base.dropping.min_drop) },
    move: { enabled: bool(mv.enabled, bm.enabled), min_shift: clamp(mv.min_shift, 3, 30, bm.min_shift) },
    news: { enabled: bool(nw.enabled, (base.news ?? DEFAULT_PREFS.news).enabled) },
    quiet: { enabled: bool(q.enabled, base.quiet.enabled), from: hhmm(q.from, base.quiet.from), to: hhmm(q.to, base.quiet.to) },
  };
}

export function warsawMinutes(now: Date): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Warsaw", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(now);
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24, m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return h * 60 + m;
}

export function inQuietHours(prefs: AlertPrefs, now: Date): boolean {
  if (!prefs.quiet.enabled) return false;
  const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
  const t = warsawMinutes(now), a = toMin(prefs.quiet.from), b = toMin(prefs.quiet.to);
  if (a === b) return false;
  return a < b ? t >= a && t < b : t >= a || t < b;
}

export type ValueCandidate = { key: string; event: MarketValueEvent; signal: MarketValueSignal };
export type DropCandidate = { key: string; event: DroppingOddsEvent; drop: Record<string, any> };
export type MoveCandidate = { key: string; event: MarketMoveEvent };

export function valueKey(e: MarketValueEvent, s: MarketValueSignal) {
  return `v|${e.event_id}|${s.market.canonical_market_id}|${s.market.canonical_line ?? ""}|${s.selection}|${s.provider}`;
}
export function dropKey(e: DroppingOddsEvent, d: Record<string, any>) {
  // Ponowny alert tylko, gdy spadek urośnie o kolejne 5 punktów procentowych.
  const bucket = Math.floor(Number(d.best_drop?.drop_pct ?? 0) / 5);
  return `d|${e.event_id}|${d.market?.canonical_market_id ?? d.market?.kind}|${d.market?.canonical_line ?? ""}|${d.selection}|${bucket}`;
}

export function valueCandidates(events: MarketValueEvent[], prefs: AlertPrefs): ValueCandidate[] {
  if (!prefs.value.enabled) return [];
  const out: ValueCandidate[] = [];
  for (const e of events) for (const s of e.signals) {
    if (prefs.value.stale_only && s.signal_type !== "stale_bookmaker") continue;
    if (s.ev_pct < prefs.value.min_ev) continue;
    out.push({ key: valueKey(e, s), event: e, signal: s });
  }
  return out.sort((a, b) => b.signal.ev_pct - a.signal.ev_pct);
}

export function dropCandidates(events: DroppingOddsEvent[], prefs: AlertPrefs): DropCandidate[] {
  if (!prefs.dropping.enabled) return [];
  const out: DropCandidate[] = [];
  for (const e of events) for (const d of e.drops) {
    if (Number(d.best_drop?.drop_pct ?? 0) < prefs.dropping.min_drop) continue;
    out.push({ key: dropKey(e, d), event: e, drop: d });
  }
  return out.sort((a, b) => Number(b.drop.best_drop?.drop_pct ?? 0) - Number(a.drop.best_drop?.drop_pct ?? 0));
}

export function moveKey(e: MarketMoveEvent) {
  // Ponowny alert, gdy ruch urośnie o kolejne 3 pp albo zmieni stronę.
  return `m|${e.event_id}|${e.move.side}|${Math.floor(e.move.shift_pp / 3)}`;
}

export function moveCandidates(events: MarketMoveEvent[], prefs: AlertPrefs): MoveCandidate[] {
  if (!prefs.move?.enabled) return [];
  return events.filter((e) => e.move.shift_pp >= prefs.move.min_shift)
    .map((e) => ({ key: moveKey(e), event: e }))
    .sort((a, b) => b.event.move.shift_pp - a.event.move.shift_pp);
}

/** Ile jeszcze można wysłać: Free — limit dobowy minus już wysłane; Premium/właściciel — bezpiecznik na wiadomość. */
export function allowance(plan: Plan, isOwner: boolean, kind: "value" | "dropping" | "move" | "news", sentLast24h: number): number {
  if (plan === "premium" || isOwner) return MAX_PER_DIGEST;
  return Math.max(0, Math.min(MAX_PER_DIGEST, FREE_DAILY[kind] - sentLast24h));
}

const BOOKS: Record<string, string> = { sts: "STS", efortuna: "Fortuna", lvbet: "LV BET", superbet: "Superbet", betclic: "Betclic", betfan: "Betfan" };
const MARKETS: Record<string, string> = { TENNIS_MATCH_WINNER: "Zwycięzca meczu", TENNIS_MATCH_TOTAL_GAMES: "Liczba gemów", TENNIS_MATCH_TOTAL_SETS: "Liczba setów", TENNIS_MATCH_SET_SCORE: "Wynik w setach" };

export const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const book = (p: string) => BOOKS[p] ?? p;
const odds = (n: unknown) => Number(n).toFixed(2);
function when(v: unknown) {
  const t = Date.parse(String(v ?? ""));
  if (!Number.isFinite(t)) return "";
  return new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(t));
}
function selectionLabel(sel: string, line: unknown, e: { home_player: unknown; away_player: unknown }) {
  if (sel === "player_a") return esc(e.home_player);
  if (sel === "player_b") return esc(e.away_player);
  if (sel === "over") return `Powyżej ${esc(line)}`;
  if (sel === "under") return `Poniżej ${esc(line)}`;
  return esc(sel);
}
const header = (e: { home_player: unknown; away_player: unknown; tournament_name: unknown; event_start: unknown }) =>
  `<b>${esc(e.home_player)} – ${esc(e.away_player)}</b>\n${esc(e.tournament_name)} · ${when(e.event_start)}`;

export const FOOTER = "\n\n<i>18+ · Graj odpowiedzialnie. Sygnał to informacja o kursach, nie gwarancja wyniku.</i>";

export function valueDigest(items: ValueCandidate[], more: number): string {
  const blocks = items.map(({ event: e, signal: s }) => {
    const type = s.signal_type === "stale_bookmaker" ? "spóźniony bukmacher" : "własny ruch kursu";
    return `${header(e)}\n${esc(MARKETS[s.market.canonical_market_id] ?? s.market.name)}: ${selectionLabel(s.selection, s.market.canonical_line, e)}\n`
      + `${book(s.provider)} <b>${odds(s.odds)}</b> · kurs rynku bez marży ${odds(s.fair_odds)} · <b>+${s.ev_pct.toFixed(1)}%</b>\n`
      + `<i>${type}, porównanie z ${s.reference_count} bukmacherami</i>`;
  });
  return `<b>Valuebety (${items.length})</b>\n\n${blocks.join("\n\n")}${more > 0 ? `\n\n+${more} więcej na stronie Owltips.` : ""}${FOOTER}`;
}

export function dropDigest(items: DropCandidate[], more: number): string {
  const blocks = items.map(({ event: e, drop: d }) => {
    const b = d.best_drop ?? {};
    const marketName = MARKETS[d.market?.canonical_market_id] ?? d.market?.name ?? d.market?.kind;
    return `${header(e)}\n${esc(marketName)}: ${selectionLabel(String(d.selection), d.market?.canonical_line, e)}\n`
      + `${book(b.provider)} ${odds(b.opening_odds)} → <b>${odds(b.current_odds)}</b> (−${Number(b.drop_pct).toFixed(1)}%) · spada u ${d.bookmaker_count} bukmacherów`;
  });
  return `<b>Dropping Odds (${items.length})</b>\n\n${blocks.join("\n\n")}${more > 0 ? `\n\n+${more} więcej na stronie Owltips.` : ""}${FOOTER}`;
}

const STRENGTH: Record<string, string> = { moderate: "umiarkowany", strong: "silny", very_strong: "bardzo silny" };
const pct = (n: number) => `${(n * 100).toFixed(0)}%`;

export function moveDigest(items: MoveCandidate[], more: number): string {
  const blocks = items.map(({ event: e }) => {
    const m = e.move;
    const who = m.side === "player_a" ? esc(e.home_player) : esc(e.away_player);
    const first = m.first_mover ? ` · pierwszy ruszył ${book(m.first_mover.provider)}` : "";
    return `${header(e)}\nRynek przesuwa się na: <b>${who}</b>\n`
      + `Szansa wg kursów ${pct(m.open_prob)} → <b>${pct(m.current_prob)}</b> (+${m.shift_pp.toFixed(1)} pp; ostatnie 24 h ${m.shift_24h_pp >= 0 ? "+" : ""}${m.shift_24h_pp.toFixed(1)} pp)\n`
      + `<i>Ruch ${STRENGTH[m.strength] ?? m.strength}: ${m.agreeing} z ${m.providers_total} bukmacherów${first}</i>`;
  });
  return `<b>Ruch rynku (${items.length})</b>\n<i>Szacunek z ruchu kursów, nie kwoty postawione.</i>\n\n${blocks.join("\n\n")}${more > 0 ? `\n\n+${more} więcej na stronie Owltips.` : ""}${FOOTER}`;
}

export interface NewsItem { id: string; type_label: string; summary: string; source: string; url: string; match_label: string | null; event_start: string | null }
export function newsMessage(n: NewsItem): string {
  const safeUrl = /^https:\/\//i.test(n.url) ? n.url : "";
  return `<b>Informacja: ${esc(n.type_label)}</b>\n`
    + (n.match_label ? `<b>${esc(n.match_label)}</b>${n.event_start ? ` · ${when(n.event_start)}` : ""}\n` : "")
    + `${esc(n.summary)}\n`
    + (safeUrl ? `Źródło: <a href="${esc(safeUrl)}">${esc(n.source)}</a>` : `Źródło: ${esc(n.source)}`)
    + FOOTER;
}

export function prefsSummary(p: AlertPrefs): string {
  const v = p.value.enabled ? `włączone, od +${p.value.min_ev}%${p.value.stale_only ? ", tylko spóźniony bukmacher" : ""}` : "wyłączone";
  const d = p.dropping.enabled ? `włączone, spadek od ${p.dropping.min_drop}%` : "wyłączone";
  const mv = p.move?.enabled ? `włączony, od ${p.move.min_shift} pp` : "wyłączony";
  const q = p.quiet.enabled ? `${p.quiet.from}–${p.quiet.to}` : "brak";
  const nw = p.news?.enabled ? "włączone" : "wyłączone";
  return `Valuebety: ${v}\nDropping Odds: ${d}\nRuch rynku: ${mv}\nInformacje prasowe: ${nw}\nCiche godziny: ${q}`;
}

/** Kod parametru /start: 32 znaki base64url (Telegram dopuszcza A–Z a–z 0–9 _ -). */
export function newLinkCode(): string {
  const b = new Uint8Array(24); crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function webhookSecret(token: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(token), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("owltips-telegram-webhook")));
  return Array.from(sig).map((x) => x.toString(16).padStart(2, "0")).join("").slice(0, 48);
}
