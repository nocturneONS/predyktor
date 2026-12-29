// Dziennik partii kursów dla panelu „Stan systemu” (23.12.2026). Mały plik w prywatnym R2: ostatnie 100 partii (ponad 8 dni).
// Pisze go tylko partia kursów (jedna naraz), czyta panel admina. Błąd zapisu nigdy nie zmienia wyniku partii.
export const JOURNAL_KEY = "status/batches.json";
const KEEP = 100;

export type FootballPart = { discovered: number; prices: number; errors: number; error: string | null };
export type ProviderPart = { ok: boolean; seconds: number | null; matches: number | null; error: string | null; football: FootballPart | null; nba?: FootballPart | null; nhl?: FootballPart | null; cs2?: FootballPart | null; nfl?: FootballPart | null; euroleague?: FootballPart | null; f1?: FootballPart | null };
export type BatchEntry = {
  run_key: string; source: string; started_at: string; finished_at: string; ok: boolean; error: string | null;
  providers: Record<string, ProviderPart>; catalogue_events: number | null;
  database: { ok: boolean; ms: number | null } | null; pipeline_at: string | null; archive_ok: boolean | null; retention_ok: boolean | null;
  telegram: { ok: boolean; subscribers: number | null; sent: number; errors: number; error: string | null } | null;
  news: { ok: boolean; feeds: number; added: number; errors: string[] } | null;
  picks: { ok: boolean; evaluated: number; proposals: number; error: string | null } | null;
  value: { ok: boolean; count: number; error: string | null } | null;
  models: { football_at: string | null; tennis_at: string | null } | null;
};
interface Bucket { get(key: string): Promise<{ text(): Promise<string> } | null>; put(key: string, value: string, options?: any): Promise<unknown> }
const cut = (v: unknown, n = 300) => (v == null || v === "" ? null : String(v).slice(0, n));
const num = (v: unknown) => (Number.isFinite(Number(v)) && v != null ? Number(v) : null);

/** Wynik przebiegu jednego bukmachera z odpowiedzi Workflow: liczby i pierwszy błąd, bez danych meczów. */
export function providerPart(raw: any, ok: boolean, seconds: number | null): ProviderPart {
  const out = raw && typeof raw === "object" ? raw.output : null, row = Array.isArray(out?.providers) ? out.providers[0] : null, part = (f: any): FootballPart | null => (f ? { discovered: num(f.discovered) ?? 0, prices: num(f.prices) ?? 0, errors: Array.isArray(f.errors) ? f.errors.length : 0, error: cut(f.errors?.[0]) } : null);
  return { ok, seconds, matches: num(row?.discovered), error: ok ? null : cut(raw?.error?.message ?? raw?.error ?? "nieznany błąd"),
    football: part(out?.football), nba: part(out?.nba), nhl: part(out?.nhl), cs2: part(out?.cs2), nfl: part(out?.nfl), euroleague: part(out?.euroleague), f1: part(out?.f1) };
}
export function telegramPart(r: any): BatchEntry["telegram"] {
  if (!r) return null;
  return { ok: r.ok !== false && !num(r.errors), subscribers: num(r.subscribers), sent: ["value_sent", "dropping_sent", "move_sent"].reduce((s, k) => s + (num(r[k]) ?? 0), 0), errors: num(r.errors) ?? 0, error: cut(r.error ?? (r.skipped === "token_missing" ? "brak tokenu bota" : null)) };
}
export function newsPart(r: any): BatchEntry["news"] {
  if (!r) return null;
  const errors = Array.isArray(r.errors) ? r.errors.map((e: unknown) => String(e).slice(0, 100)).slice(0, 5) : r.error ? [String(r.error).slice(0, 100)] : [];
  return { ok: !errors.length, feeds: num(r.feeds) ?? 0, added: num(r.new) ?? 0, errors };
}
export function picksPart(r: any): Pick<BatchEntry, "picks" | "value" | "models"> {
  if (!r) return { picks: null, value: null, models: null };
  const d = r.differences;
  return { picks: { ok: r.ok !== false, evaluated: num(r.evaluated) ?? 0, proposals: num(r.proposals_new) ?? 0, error: cut(r.error) },
    value: d ? { ok: !d.error, count: (num(d.football) ?? 0) + (num(d.tennis) ?? 0) + (num(d.us) ?? 0), error: cut(d.error) } : null,
    models: d && !d.error ? { football_at: d.football_model_at ?? null, tennis_at: d.tennis_model_at ?? null } : null };
}

export async function readJournal(bucket: Pick<Bucket, "get">): Promise<BatchEntry[]> {
  const o = await bucket.get(JOURNAL_KEY); if (!o) return [];
  const d = JSON.parse(await o.text()); return Array.isArray(d?.batches) ? d.batches : [];
}
export async function appendJournal(bucket: Bucket, entry: BatchEntry): Promise<{ ok: boolean }> {
  try {
    const old = await readJournal(bucket).catch(() => []);
    const batches = [...old.filter((b) => b.run_key !== entry.run_key), entry].slice(-KEEP);
    await bucket.put(JOURNAL_KEY, JSON.stringify({ batches }), { httpMetadata: { contentType: "application/json" } }); return { ok: true };
  } catch (e) { console.error(JSON.stringify({ event: "journal_failed", message: e instanceof Error ? e.message : String(e) })); return { ok: false }; }
}
