// Czat live Owltips — czyste funkcje (testowane bez Workers).
// Decyzja właściciela 21.12.2026 (21:09): kanały Ogólny i VIP; w każdym kanale istnieje tylko
// 20 ostatnich wiadomości — 21. usuwa najstarszą od razu (bez limitu czasu, nic nie archiwizujemy);
// maks. 100 znaków na wiadomość.
// 22.12.2026: trzeci kanał „Mod” — tylko Moderatorzy i admin.
// 28.12.2026, 11:34: kanał VIP usunięty (właściciel). Złoty pseudonim konta Premium zostaje.
// 24.12.2026: kanał języka strony (czwarta karta); te same kody co LANGS w src/platform-v3.js.
export const CHANNELS = ["general", "mod", "lang-de", "lang-es", "lang-it", "lang-pl", "lang-pt", "lang-us"] as const;
/** Usunięte kanały: nikt tam nie wejdzie, ale skasowanie konta czyści też ich ostatnie wpisy. */
export const RETIRED = ["vip", "lang-en"] as const;
export type Channel = typeof CHANNELS[number];
export const MAX_CHARS = 100;
export const MAX_MESSAGES = 20;
export const MIN_INTERVAL_MS = 3_000;      // jedna wiadomość na 3 s na osobę
export const DUPLICATE_WINDOW_MS = 60_000; // ta sama treść tej samej osoby: nie częściej niż co minutę

export interface ChatUser { uid: string; nick: string | null; role: string; vip: boolean; mod?: boolean; avatar?: string | null }
export interface ChatMessage { id: number; ts: number; nick: string; badge: "admin" | "mod" | "vip" | null; text: string; avatar?: string | null }

export function isChannel(v: unknown): v is Channel {
  return typeof v === "string" && (CHANNELS as readonly string[]).includes(v);
}

/** Kanał ogólny i językowe: każdy zalogowany; Mod: Moderator i admin. */
export function canJoin(user: ChatUser, channel: Channel): boolean {
  return channel === "mod" ? !!user.mod || user.role === "admin" : isChannel(channel);
}

/** Moderacja (usuwanie, ban): admin i Moderator. Nadawanie roli Moderator: tylko admin. */
export const canModerate = (user: ChatUser) => user.role === "admin" || !!user.mod;

/** Czyści treść: bez znaków sterujących i niewidocznych, białe znaki zwinięte, limit 50 znaków (znaki Unicode). */
export function cleanText(raw: unknown): { ok: true; text: string } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: false, error: "empty" };
  const text = raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return { ok: false, error: "empty" };
  if (Array.from(text).length > MAX_CHARS) return { ok: false, error: "too_long" };
  const blocked = blockedReason(text);
  if (blocked) return { ok: false, error: blocked };
  return { ok: true, text };
}

// Linki zablokowane na stałe (22.12.2026): adresy z protokołem, www, domeny z popularnymi końcówkami
// (także zapisane jako „kropka”/(dot)), adresy e-mail, zaproszenia t.me / discord.gg.
const TLD = "com|pl|net|org|io|app|me|gg|ly|co|info|bet|xyz|ru|ua|eu|uk|de|fr|es|it|nl|cz|sk|tv|link|site|online|club|top|vip|win|biz|us|cc|to|ws|su|live|shop|store|pro|casino|games|news|ai|dev|page|tk|ml|ga|cf|gq|cn|in|br|ca|au|se|no|fi|dk|at|ch|be|lt|lv|ee|ro|hu|bg|gr|tr|il|jp|kr|ir|ph|vn|id|my|sg|hk|tw|mx|ar|cl|za";
const LINK_PATTERNS = [
  /[a-z][a-z0-9+.-]{1,15}:\/\//i,                    // http://, https://, ftp://, hxxp:// …
  /\b(?:javascript|data|vbscript|file|mailto|tel|sms):/i,
  /\bwww\s*\./i,
  /[\p{L}\p{N}-]+\s*\.\s*[\p{L}]{2,}\s*\/\s*\S/iu,            // domena ze ścieżką: t.me/kanal, bit.ly/x
  new RegExp("[\\p{L}\\p{N}-]{2,}\\s*(?:\\.|\\(\\s*(?:dot|kropka)\\s*\\)|\\[\\s*(?:dot|kropka)\\s*\\]|\\s(?:dot|kropka)\\s)\\s*(?:" + TLD + ")(?![\\p{L}\\p{N}])", "iu"),
  /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+\.[\p{L}]{2,}/iu,
];
// Formuły, kod i składnia znaczników: bez < > { } ` \, linków w stylu [tekst](adres), formuł arkusza
// (=…, @…, +SUMA( …) i typowych wzorców SQL. Zapytania w czacie i tak są parametryzowane, a treść
// wyświetlana jako tekst — to dodatkowa warstwa.
const CODE_PATTERNS = [
  /[<>{}`\\]/,
  /\]\s*\(/,
  /^[=@]/,
  /^[+-]\s*[\p{L}(]/u,
  /\p{L}[\p{L}\p{N}_.]*\s*\([^)]*[;,][^)]*\)/u, // wywołania typu SUM(A1;B2), concat(a,b)
  /--|\/\*|\*\//,
  /\b(?:union\s+(?:all\s+)?select|select\s+.+\s+from|insert\s+into|delete\s+from|drop\s+(?:table|database)|update\s+\w+\s+set|alter\s+table|exec(?:ute)?\s*\(|or\s+['"]?\d+['"]?\s*=\s*['"]?\d+|sleep\s*\(|benchmark\s*\()/i,
  /\$\{|\{\{|<%|%>/,
];

/** Powód odrzucenia: link_blocked albo code_blocked; null = treść dozwolona. */
export function blockedReason(text: string): "link_blocked" | "code_blocked" | null {
  const t = text.normalize("NFKC");
  if (LINK_PATTERNS.some((r) => r.test(t))) return "link_blocked";
  if (CODE_PATTERNS.some((r) => r.test(t))) return "code_blocked";
  return null;
}

export function badgeFor(user: ChatUser): ChatMessage["badge"] {
  return user.role === "admin" ? "admin" : user.mod ? "mod" : user.vip ? "vip" : null;
}

/** Limit częstotliwości i powtórzeń dla jednej osoby. */
export function rateCheck(prev: { ts: number; text: string } | undefined, now: number, text: string): string | null {
  if (!prev) return null;
  if (now - prev.ts < MIN_INTERVAL_MS) return "too_fast";
  if (prev.text.toLowerCase() === text.toLowerCase() && now - prev.ts < DUPLICATE_WINDOW_MS) return "duplicate";
  return null;
}

/** Które wiadomości zostają: tylko 20 najnowszych (rosnąco po id). */
export function retained<T extends { id: number }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => a.id - b.id).slice(-MAX_MESSAGES);
}

/** Ban na pisanie: 1–8760 godzin (maks. rok), liczba całkowita. */
export function parseBanHours(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 8760 ? n : null;
}
