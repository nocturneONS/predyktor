// Alerty Telegram (OT-ADR-17, 6.B.6): czysta logika — preferencje, wybór
// sygnałów dla użytkownika, klucze deduplikacji, treść wiadomości.
import type { DroppingOddsEvent } from "../shared/dropping-odds";
import { csLeague } from "../shared/cs2-leagues";
import { FOOTBALL_LEAGUES } from "../user-api/sport-tips";
import { line, number, over, POLISH, say, sayBet, sayF1, when, words, type Lang, type Reader } from "./lang";

// 28.12.2026 (właściciel): alerty ma każde konto, ale spadki kursów i typy tylko Premium. Ruch kursu i wiadomości prasowe usunięte 26.12. Typy społeczności wróciły 31.12.2026 (21:23) pod nową nazwą „crowd”, domyślnie wyłączone. min_yes: najmniejszy udział głosów na TAK, 0 = wszystkie od razu. Value Bets też usunięte tego dnia (20:55). Dawne pola „move”, „news”, „community” i „value” w zapisanych ustawieniach są pomijane.
export interface AlertPrefs {
  tips: { enabled: boolean; min_yes: number };
  crowd: { enabled: boolean; min_yes: number };
  dropping: { enabled: boolean; min_drop: number };
  quiet: { enabled: boolean; from: string; to: string };
}

export const DEFAULT_PREFS: AlertPrefs = {
  tips: { enabled: true, min_yes: 0 },
  crowd: { enabled: false, min_yes: 0 },
  dropping: { enabled: true, min_drop: 5 },
  quiet: { enabled: true, from: "23:00", to: "08:00" },
};

// Bezpiecznik: tyle sygnałów jednego rodzaju w jednej wiadomości.
export const MAX_PER_DIGEST = 10;

const clamp = (n: unknown, lo: number, hi: number, d: number) => { const x = Number(n); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
const hhmm = (v: unknown, d: string) => (typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : d);
const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);

export function normalizePrefs(input: unknown, base: AlertPrefs = DEFAULT_PREFS): AlertPrefs {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, any>;
  const d = i.dropping ?? {}, q = i.quiet ?? {}, votes = (k: "tips" | "crowd") => ({ enabled: bool(i[k]?.enabled, base[k].enabled), min_yes: Math.round(clamp(i[k]?.min_yes ?? undefined, 0, 100, base[k].min_yes)) });
  return {
    tips: votes("tips"),
    crowd: votes("crowd"),
    dropping: { enabled: bool(d.enabled, base.dropping.enabled), min_drop: clamp(d.min_drop, 5, 80, base.dropping.min_drop) },
    quiet: { enabled: bool(q.enabled, base.quiet.enabled), from: hhmm(q.from, base.quiet.from), to: hhmm(q.to, base.quiet.to) },
  };
}

export function minutesIn(zone: string, now: Date): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(now);
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24, m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return h * 60 + m;
}

/** Ciche godziny w strefie czasowej z ustawień (właściciel, 31.12.2026, 20:50). */
export function inQuietHours(prefs: AlertPrefs, now: Date, zone: string): boolean {
  if (!prefs.quiet.enabled) return false;
  const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
  const t = minutesIn(zone, now), a = toMin(prefs.quiet.from), b = toMin(prefs.quiet.to);
  if (a === b) return false;
  return a < b ? t >= a && t < b : t >= a || t < b;
}

export type DropCandidate = { key: string; event: DroppingOddsEvent; drop: Record<string, any> };

export function dropKey(e: DroppingOddsEvent, d: Record<string, any>) {
  // Ponowny alert tylko, gdy spadek urośnie o kolejne 5 punktów procentowych.
  const bucket = Math.floor(Number(d.best_drop?.drop_pct ?? 0) / 5);
  // Poza tenisem identyfikator meczu zależy od bukmachera, który akurat był pierwszy, więc ten sam mecz rozpoznajemy po drużynach i dniu (mecze w USA zaczynają się około północy UTC).
  const sport = (e as { sport?: string }).sport ?? "tennis", start = Date.parse(String(e.event_start));
  const match = sport === "tennis" || !Number.isFinite(start) ? e.event_id : [sport, e.home_player, e.away_player, new Date(start - 8 * 3600e3).toISOString().slice(0, 10)].join("/");
  return `d|${match}|${d.market?.canonical_market_id ?? d.market?.kind}|${d.market?.canonical_line ?? ""}|${d.selection}|${bucket}`;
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

// Te same nazwy rynków co DO_MARKET w src/platform-v3.js.
const TEAM_MARKETS = { WINNER: "Zwycięzca meczu", HANDICAP: "Handicap", TOTAL: "Liczba punktów" };
const MARKETS: Record<string, string> = { ...Object.fromEntries(["NBA", "NFL", "EUROLEAGUE"].flatMap((l) => Object.entries(TEAM_MARKETS).map(([k, v]) => [`${l}_${k}`, v]))),
  NHL_WINNER: "Zwycięzca (z dogrywką)", NHL_REGULATION: "Zwycięzca meczu", NHL_HANDICAP: "Handicap", NHL_TOTAL: "Liczba goli", NHL_TOTAL60: "Liczba goli po 60 minutach",
  FOOTBALL_WINNER: "Zwycięzca meczu", FOOTBALL_GOALS: "Liczba goli", FOOTBALL_BTTS: "Obie drużyny strzelą",
  TENNIS_MATCH_WINNER: "Zwycięzca meczu", TENNIS_MATCH_TOTAL_GAMES: "Liczba gemów", TENNIS_MATCH_TOTAL_SETS: "Liczba setów", TENNIS_MATCH_SET_SCORE: "Wynik w setach" };

export const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function selectionLabel(sel: string, points: unknown, e: { home_player: unknown; away_player: unknown }, lang: Lang) {
  const v = Number(points), size = points == null || points === "" ? "" : number(Math.abs(v), lang), plain = size.replace(".", ",");
  if (/^hcp_(home|away)$/.test(sel)) return `${esc(sel === "hcp_home" ? e.home_player : e.away_player)} ${v > 0 ? "+" : v < 0 ? "−" : ""}${size}`;
  if (/^(player_a|home|home60)$/.test(sel)) return esc(e.home_player);
  if (/^(player_b|away|away60)$/.test(sel)) return esc(e.away_player);
  if (/^over/.test(sel)) return over(true, plain, lang);
  if (/^under/.test(sel)) return over(false, plain, lang);
  if (sel === "btts_yes") return say("Tak", lang); if (sel === "btts_no") return say("Nie", lang);
  return esc(sel);
}
/** Turnieje CS2 mają w bazie „liga · etap” i bywają bardzo długie. */
const leagueName = (v: unknown, lang: Lang) => (String(v ?? "").includes(" · ") ? csLeague(v) : say(FOOTBALL_LEAGUES[String(v)] ?? v, lang));
const header = (e: { home_player: unknown; away_player: unknown; tournament_name: unknown; event_start: unknown }, r: Reader) =>
  `<b>${esc(e.home_player)}${e.away_player ? " – " + esc(e.away_player) : ""}</b>\n${esc(leagueName(e.tournament_name, r.lang))} · ${when(e.event_start, r)}`;

const oddsMove = (b: Record<string, any> | undefined) => { const was = Number(b?.opening_odds ?? b?.avg_open), now = Number(b?.current_odds ?? b?.avg_odds); return was > 1 && now > 1 ? `\n<s>${was.toFixed(2)}</s> → <b>${now.toFixed(2)}</b>` : ""; };
/** Największy spadek wśród bukmacherów z kraju użytkownika: procent i pod nim stary kurs przekreślony → obecny (właściciel, 31.12.2026, 21:43), bez bukmachera, nagłówka i stopki (30.12.2026, 20:55). W kraju bez bukmacherów to średnie kursy, tak jak procent. */
export function dropDigest(items: DropCandidate[], more: number, r: Reader = POLISH): string {
  const blocks = items.map(({ event: e, drop: d }) => {
    const marketName = MARKETS[d.market?.canonical_market_id] ?? d.market?.name ?? d.market?.kind;
    return `${header(e, r)}\n${esc(say(marketName, r.lang))}: ${d.market?.label ? esc(sayF1(d.market.label, r.lang)) : selectionLabel(String(d.selection), d.market?.canonical_line, e, r.lang)}\n${line(r.lang, "drop")}: <b>−${Math.round(Number(d.best_drop?.drop_pct))}%</b>${oddsMove(d.best_drop)}`;
  });
  return `${blocks.join("\n\n")}${more > 0 ? `\n\n${line(r.lang, "more", more)}` : ""}`;
}

export type NewTip = { id: string; community: boolean; label: string; market_key: string; tournament_name: string; event_start: string; home_player: string; away_player: string; odds?: number | null;
  /** Strona społeczności, głosy, świeży (12 godzin) i czy głosów jest już dość na procent. */ side?: "up" | "down"; up?: number; down?: number; fresh?: boolean; enough?: boolean };
export type TipCandidate = { key: string; tip: NewTip };
/** Próg 0: każdy nowy typ od razu. Wyżej: dopiero gdy typ ma dość głosów i taki udział na TAK, także później niż po publikacji; typy na NIE wtedy nie przychodzą (właściciel, 31.12.2026, 21:23). */
export const tipCandidates = (tips: NewTip[], community: boolean, minYes: number): TipCandidate[] => tips.filter((t) => t.community === community && (minYes > 0 ? !!t.enough && t.side !== "down" && 100 * Number(t.up) >= minYes * (Number(t.up) + Number(t.down)) : !!t.fresh)).map((tip) => ({ key: "t|" + tip.id, tip }));
/** Przy typie społeczności, po której stronie stoi i z jakim udziałem głosów. */
function crowdLine(t: NewTip, lang: Lang): string {
  const up = Number(t.up) || 0, all = up + (Number(t.down) || 0); if (!t.community || !all) return "";
  return `\n${line(lang, t.side === "down" ? "crowdNo" : "crowdYes", Math.round(100 * (t.side === "down" ? all - up : up) / all))}`;
}
/** Mecz, liga, godzina, typ i na dole najwyższy kurs z chwili publikacji, bez nazwy bukmachera (właściciel, 31.12.2026, 20:33). Bez nagłówka i stopki (30.12.2026, 20:42). */
export function tipDigest(items: TipCandidate[], more: number, r: Reader = POLISH): string {
  const blocks = items.map(({ tip: t }) => `${header(t, r)}\n<b>${esc(sayBet(t.label, t.market_key, r.lang))}</b>${Number(t.odds) > 1 ? `\n${line(r.lang, "odds")}: <b>${Number(t.odds).toFixed(2)}</b>` : ""}${crowdLine(t, r.lang)}`);
  return `${blocks.join("\n\n")}${more > 0 ? `\n\n${line(r.lang, "more", more)}` : ""}`;
}

export function prefsSummary(p: AlertPrefs, premium = true, lang: Lang = "pl"): string {
  const t = words(lang), paid = t.premium, votes = (v: { enabled: boolean; min_yes: number }) => (!premium ? paid : !v.enabled ? t.off : v.min_yes ? line(lang, "fromYes", v.min_yes) : t.on);
  return `${t.picks}: ${votes(p.tips)}\n${t.crowd}: ${votes(p.crowd)}\n${t.drops}: ${premium ? (p.dropping.enabled ? line(lang, "fromDrop", p.dropping.min_drop) : t.off) : paid}\n${t.quiet}: ${p.quiet.enabled ? `${p.quiet.from}–${p.quiet.to}` : t.none}`;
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
