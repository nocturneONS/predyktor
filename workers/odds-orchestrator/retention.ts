// Przenoszenie starszych danych z Neon do prywatnego R2 (zgoda właściciela 23.12.2026). Kolejność: zapis pliku, odczyt i policzenie
// tego, co naprawdę jest w pliku, dopiero potem usunięcie. Baza sama porównuje liczby i przy niezgodności nie usuwa nic.
import { gzipText } from "./odds-archive";

type SqlRunner = (query: TemplateStringsArray, ...values: unknown[]) => Promise<Array<Record<string, unknown>>>;
type Bucket = Pick<R2Bucket, "put" | "get">;
export type Dataset = "unused_markets" | "football_history";
export type RetentionResult = { dataset: string; day?: string; ok: boolean; deleted?: number; bytes?: number; error?: string };

const FOLDER: Record<Dataset, string> = { unused_markets: "archive/unused-markets", football_history: "archive/football-odds-history" };
const ITEMS: Record<Dataset, string> = { unused_markets: "outcomes", football_history: "history" };
export const retentionKey = (dataset: Dataset, day: string) => `${FOLDER[dataset]}/${day.slice(0, 4)}/${day}.jsonl.gz`;

async function countArchived(bucket: Bucket, key: string, field: string) {
  const object = await bucket.get(key);
  if (!object) throw new Error("archive_missing_after_write");
  const text = await new Response(object.body.pipeThrough(new DecompressionStream("gzip"))).text();
  const rows = text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
  return { rows: rows.length, items: rows.reduce((n, r) => n + (r[field] as unknown[]).length, 0) };
}

const failure = (dataset: string, error: unknown, day?: string): RetentionResult => {
  const message = error instanceof Error ? error.message.slice(0, 300) : "unknown";
  console.log(JSON.stringify({ event: "retention_failed", dataset, day, message }));
  return { dataset, day, ok: false, error: message };
};

export async function moveDay(sql: SqlRunner, bucket: Bucket, dataset: Dataset, day: string): Promise<RetentionResult> {
  try {
    const rows = await sql`SELECT payload FROM app_private.retention_rows(${dataset}, ${day}::date)`;
    if (!rows.length) return { dataset, day, ok: true, deleted: 0 };
    // Mecz przełożony wstecz mógłby trafić na już zarchiwizowany dzień: wtedy osobny plik, nigdy nadpisanie.
    let key = retentionKey(dataset, day);
    for (let n = 2; await bucket.get(key); n++) key = retentionKey(dataset, day).replace(".jsonl.gz", `.${n}.jsonl.gz`);
    const body = await gzipText(rows.map((r) => JSON.stringify(r.payload)).join("\n") + "\n");
    await bucket.put(key, body, { httpMetadata: { contentType: "application/x-ndjson", contentEncoding: "gzip" }, customMetadata: { rows: String(rows.length), day, schema: `${dataset}-v1` } });
    const file = await countArchived(bucket, key, ITEMS[dataset]);
    const result = await sql`SELECT app_private.retention_prune(${dataset}, ${day}::date, ${file.rows}::bigint, ${file.items}::bigint) AS deleted`;
    return { dataset, day, ok: true, deleted: Number(result[0]?.deleted ?? 0), bytes: body.byteLength };
  } catch (error) { return failure(dataset, error, day); }
}

export async function retentionDays(sql: SqlRunner, dataset: Dataset): Promise<string[]> {
  try { return (await sql`SELECT day::text AS day FROM app_private.retention_days(${dataset}, 5)`).map((r) => String(r.day)); }
  catch (error) { failure(dataset, error); return []; }
}

export async function pruneLogs(sql: SqlRunner): Promise<RetentionResult> {
  try { return { dataset: "technical_logs", ok: true, deleted: Number((await sql`SELECT app_private.retention_prune_logs() AS deleted`)[0]?.deleted ?? 0) }; }
  catch (error) { return failure("technical_logs", error); }
}
