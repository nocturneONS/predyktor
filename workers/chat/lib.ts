// Czat live OwlTips — czyste funkcje (testowane bez Workers).
// Decyzja właściciela 21.12.2026: kanały Ogólny i VIP, historia 24 h, maks. 50 wiadomości
// na kanał, maks. 50 znaków na wiadomość.
export const CHANNELS = ["general", "vip"] as const;
export type Channel = typeof CHANNELS[number];
export const MAX_CHARS = 50;
export const MAX_MESSAGES = 50;
export const RETENTION_MS = 24 * 3600_000;
export const MIN_INTERVAL_MS = 3_000;      // jedna wiadomość na 3 s na osobę
export const DUPLICATE_WINDOW_MS = 60_000; // ta sama treść tej samej osoby: nie częściej niż co minutę

export interface ChatUser { uid: string; nick: string | null; role: string; vip: boolean }
export interface ChatMessage { id: number; ts: number; nick: string; badge: "admin" | "vip" | null; text: string }

export function isChannel(v: unknown): v is Channel {
  return typeof v === "string" && (CHANNELS as readonly string[]).includes(v);
}

/** Kanał VIP: tylko VIP i admin. Kanał ogólny: każdy zalogowany. */
export function canJoin(user: ChatUser, channel: Channel): boolean {
  return channel === "general" || user.vip || user.role === "admin";
}

/** Czyści treść: bez znaków sterujących i niewidocznych, białe znaki zwinięte, limit 50 znaków (znaki Unicode). */
export function cleanText(raw: unknown): { ok: true; text: string } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: false, error: "empty" };
  const text = raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return { ok: false, error: "empty" };
  if (Array.from(text).length > MAX_CHARS) return { ok: false, error: "too_long" };
  return { ok: true, text };
}

export function badgeFor(user: ChatUser): ChatMessage["badge"] {
  return user.role === "admin" ? "admin" : user.vip ? "vip" : null;
}

/** Limit częstotliwości i powtórzeń dla jednej osoby. */
export function rateCheck(prev: { ts: number; text: string } | undefined, now: number, text: string): string | null {
  if (!prev) return null;
  if (now - prev.ts < MIN_INTERVAL_MS) return "too_fast";
  if (prev.text.toLowerCase() === text.toLowerCase() && now - prev.ts < DUPLICATE_WINDOW_MS) return "duplicate";
  return null;
}

/** Które wiadomości zostają: najnowsze 50 z ostatnich 24 h (rosnąco po id). */
export function retained<T extends { id: number; ts: number }>(rows: T[], now: number): T[] {
  return rows.filter((r) => now - r.ts <= RETENTION_MS).sort((a, b) => a.id - b.id).slice(-MAX_MESSAGES);
}

/** Ban na pisanie: 1–8760 godzin (maks. rok), liczba całkowita. */
export function parseBanHours(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 8760 ? n : null;
}
