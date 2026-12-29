// Etap 7/5: dzienne archiwum historii kursów w prywatnym R2.
// Cel: zachować materiał do backtestu Dropping Odds (Etap 5) zanim w Neon zostanie
// włączona retencja surowych zmian kursów (decyzja z 15.12: 72 h). Tylko odczyt z Neon,
// zapis do R2 nadpisuje plik danego dnia (operacja idempotentna). Nigdy nie usuwa danych.

export const ODDS_ARCHIVE_PREFIX = "archive/odds-history";

type SqlRunner = (query: TemplateStringsArray, ...values: unknown[]) => Promise<Array<Record<string, unknown>>>;

interface R2Writer {
  put(key: string, value: ArrayBuffer | Uint8Array, options?: Record<string, unknown>): Promise<unknown>;
}

export interface ArchiveResult {
  day: string;
  key: string;
  ok: boolean;
  rows?: number;
  bytes?: number;
  error?: string;
}

export function isArchiveDay(day: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(`${day}T00:00:00Z`));
}

export function previousUtcDay(nowMs: number): string {
  return new Date(nowMs - 86_400_000).toISOString().slice(0, 10);
}

export function archiveKey(day: string): string {
  return `${ODDS_ARCHIVE_PREFIX}/${day.slice(0, 4)}/${day}.jsonl.gz`;
}

export async function gzipText(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export function toJsonl(rows: Array<Record<string, unknown>>): string {
  return rows.map((row) => JSON.stringify(row, (_key, value) => (value instanceof Date ? value.toISOString() : value))).join("\n") + (rows.length ? "\n" : "");
}

export async function archiveOddsHistoryDay(sql: SqlRunner, bucket: R2Writer, day: string): Promise<ArchiveResult> {
  const key = archiveKey(day);
  if (!isArchiveDay(day)) return { day, key, ok: false, error: "invalid_day" };
  const from = `${day}T00:00:00Z`;
  const to = new Date(Date.parse(from) + 86_400_000).toISOString();
  try {
    const rows = await sql`
      SELECT h.id AS history_id, h.observed_at, h.odds,
             o.id AS outcome_id, o.outcome_name, o.canonical_selection_id, o.canonical_selection_value,
             m.id AS market_id, m.market_name, m.approved_market_kind, m.canonical_market_id,
             COALESCE(o.canonical_line, m.canonical_line) AS canonical_line,
             p.provider, p.provider_event_id, p.event_id, e.scheduled_at, e.tournament_name
        FROM tennis_event_odds_history h
        JOIN tennis_event_outcomes o ON o.id = h.outcome_id
        JOIN tennis_event_markets m ON m.id = o.market_id
        JOIN tennis_event_provider_ids p ON p.id = m.event_provider_id
        LEFT JOIN tennis_events e ON e.id = p.event_id
       WHERE h.observed_at >= ${from}::timestamptz AND h.observed_at < ${to}::timestamptz
       ORDER BY h.observed_at, h.id`;
    const body = await gzipText(toJsonl(rows));
    await bucket.put(key, body, {
      httpMetadata: { contentType: "application/x-ndjson", contentEncoding: "gzip" },
      customMetadata: { rows: String(rows.length), day, generated_at: new Date().toISOString(), schema: "odds-history-v1" },
    });
    return { day, key, ok: true, rows: rows.length, bytes: body.byteLength };
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 200) : "unknown";
    console.log(JSON.stringify({ event: "odds_archive_failed", day, message }));
    return { day, key, ok: false, error: message };
  }
}

export interface PruneResult {
  day: string;
  ok: boolean;
  deleted?: number;
  skipped?: string;
  error?: string;
}

/** Days eligible for pruning: archive day older than 30 full days, newest first, with a short catch-up window. */
export function pruneCandidateDays(nowMs: number, catchUpDays = 7): string[] {
  const days: string[] = [];
  for (let offset = 31; offset < 31 + catchUpDays; offset += 1) {
    days.push(new Date(nowMs - offset * 86_400_000).toISOString().slice(0, 10));
  }
  return days;
}

interface R2Header {
  head(key: string): Promise<{ customMetadata?: Record<string, string> } | null>;
}

/**
 * Prunes intermediate odds changes for one archived day through the guarded DB function
 * app_private.prune_odds_history_day (keeps opening and closing price of every selection,
 * refuses days younger than 30 days or with fewer archived rows than Neon holds).
 */
export async function pruneArchivedDay(sql: SqlRunner, bucket: R2Header, day: string): Promise<PruneResult> {
  if (!isArchiveDay(day)) return { day, ok: false, error: "invalid_day" };
  try {
    const head = await bucket.head(archiveKey(day));
    const archivedRows = Number(head?.customMetadata?.rows);
    if (!head || !Number.isInteger(archivedRows) || archivedRows < 0) return { day, ok: true, skipped: "no_archive" };
    const rows = await sql`SELECT app_private.prune_odds_history_day(${day}::date, ${archivedRows}::bigint) AS deleted`;
    return { day, ok: true, deleted: Number(rows[0]?.deleted ?? 0) };
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 200) : "unknown";
    console.log(JSON.stringify({ event: "odds_retention_failed", day, message }));
    return { day, ok: false, error: message };
  }
}
