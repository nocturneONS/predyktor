/** Returns a canonical event ID only when the database supplied exactly one candidate. */
export function selectUniqueCanonicalEventId(rows: Array<{ id?: unknown }>): string | null {
  if (rows.length !== 1) return null;
  const id = String(rows[0]?.id ?? "").trim();
  return id || null;
}
