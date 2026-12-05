import type { Client } from "pg";

export async function withAdvisoryXactLock<T>(
  client: Client,
  key1: number,
  key2: number,
  operation: () => Promise<T>,
): Promise<{ locked: boolean; value?: T }> {
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock($1, $2)", [key1, key2]);
    const value = await operation();
    await client.query("COMMIT");
    return { locked: true, value };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
