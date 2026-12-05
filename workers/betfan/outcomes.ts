import type { Client } from "pg";

type MappedRow = {
  prediction_id: number;
  strategy: string;
  event_id: number;
  game_id: number;
  outcome_id: number;
};

export function parseOutcomeRows(payload: any): any[] {
  const data = payload?.data;
  if (Array.isArray(data)) return data.filter((row) => row && typeof row === "object");
  if (data && typeof data === "object") {
    for (const key of ["outcomes", "items"]) {
      if (Array.isArray(data[key])) return data[key].filter((row: any) => row && typeof row === "object");
    }
    return Object.values(data).filter((row: any) => row && typeof row === "object" && row.outcomeId !== undefined);
  }
  return [];
}

export async function refreshMappedOutcomes(
  client: Client,
  providerJson: (path: string, stage: string) => Promise<any>,
  write: boolean,
  limit = 2147483647,
  offset = 0,
) {
  const totalResult = await client.query<{ total: string }>(
    `SELECT COUNT(DISTINCT o.outcome_id)::text AS total
     FROM betfan_market_outcomes o
     JOIN predictions p ON p.id=o.prediction_id
     WHERE p.status='pending' AND p.kickoff_utc>now()`,
  );
  const totalUniqueOutcomeIds = Number(totalResult.rows[0]?.total ?? 0);
  const selected = await client.query<MappedRow>(
    `SELECT o.prediction_id,o.strategy,o.event_id,o.game_id,o.outcome_id
     FROM betfan_market_outcomes o
     JOIN predictions p ON p.id=o.prediction_id
     WHERE p.status='pending' AND p.kickoff_utc>now()
       AND o.outcome_id IN (
         SELECT DISTINCT o2.outcome_id
         FROM betfan_market_outcomes o2
         JOIN predictions p2 ON p2.id=o2.prediction_id
         WHERE p2.status='pending' AND p2.kickoff_utc>now()
         ORDER BY o2.outcome_id
         LIMIT $1 OFFSET $2
       )
     ORDER BY p.kickoff_utc`,
    [limit, offset],
  );
  const byId = new Map<number, MappedRow[]>();
  for (const row of selected.rows) {
    const id = Number(row.outcome_id);
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id)!.push(row);
  }

  const stats = {
    mapped_rows: selected.rows.length,
    unique_outcome_ids: byId.size,
    total_unique_outcome_ids: totalUniqueOutcomeIds,
    offset,
    next_offset: offset + byId.size < totalUniqueOutcomeIds ? offset + byId.size : null,
    batches: 0,
    changed: 0,
    unavailable: 0,
    write_enabled: write,
  };
  const ids = [...byId.keys()];
  for (let offset = 0; offset < ids.length; offset += 100) {
    const batch = ids.slice(offset, offset + 100);
    const payload = await providerJson(
      "/api/v1/market/game-outcomes-data/" + batch.join(","),
      `mapped_outcomes:${offset / 100 + 1}`,
    );
    stats.batches++;
    const rows = parseOutcomeRows(payload);
    const seen = new Set<number>();
    if (write) await client.query("BEGIN");
    try {
      if (write) {
        const lock = await client.query("SELECT pg_try_advisory_xact_lock(20261203, 1) AS locked");
        if (!lock.rows[0]?.locked) throw new Error("sync_lock_busy");
      }
      for (const outcome of rows) {
        const outcomeId = Number(outcome.outcomeId);
        if (!Number.isSafeInteger(outcomeId)) continue;
        seen.add(outcomeId);
        const mapped = byId.get(outcomeId) ?? [];
        const odds = Number(outcome.outcomeOdds ?? 0);
        const valid = ["100", "100.0"].includes(String(outcome.status)) && Number.isFinite(odds) && odds > 1;
        for (const item of mapped) {
          if (!valid) {
            stats.unavailable++;
            if (write) {
              await client.query(
                "DELETE FROM betfan_odds_current WHERE prediction_id=$1 AND strategy=$2",
                [item.prediction_id, item.strategy],
              );
              await client.query(
                "UPDATE predictions SET betfan_odds=COALESCE(betfan_odds,'{}'::jsonb)-$1,betfan_updated_at=now(),updated_at=now() WHERE id=$2",
                [item.strategy, item.prediction_id],
              );
            }
            continue;
          }
          const previous = await client.query(
            "SELECT odds FROM betfan_odds_current WHERE prediction_id=$1 AND strategy=$2",
            [item.prediction_id, item.strategy],
          );
          const changed = !previous.rowCount || Number(previous.rows[0].odds) !== odds;
          if (changed) stats.changed++;
          if (!write) continue;
          const now = new Date();
          if (changed) {
            await client.query(
              `INSERT INTO betfan_odds_history(prediction_id,strategy,event_id,game_id,outcome_id,odds,observed_at)
               VALUES($1,$2,$3,$4,$5,$6,$7)`,
              [item.prediction_id,item.strategy,item.event_id,item.game_id,outcomeId,odds,now],
            );
          }
          await client.query(
            `INSERT INTO betfan_odds_current(prediction_id,strategy,event_id,game_id,outcome_id,odds,observed_at,last_seen_at)
             VALUES($1,$2,$3,$4,$5,$6,$7,$7)
             ON CONFLICT(prediction_id,strategy) DO UPDATE SET event_id=EXCLUDED.event_id,
               game_id=EXCLUDED.game_id,outcome_id=EXCLUDED.outcome_id,odds=EXCLUDED.odds,
               observed_at=EXCLUDED.observed_at,last_seen_at=EXCLUDED.last_seen_at`,
            [item.prediction_id,item.strategy,item.event_id,item.game_id,outcomeId,odds,now],
          );
          await client.query(
            `UPDATE predictions SET betfan_odds=jsonb_set(
               COALESCE(betfan_odds,'{}'::jsonb),ARRAY[$1],
               COALESCE(betfan_odds->$1,'{}'::jsonb)||$2::jsonb,true),
               betfan_updated_at=$3,updated_at=now() WHERE id=$4`,
            [item.strategy,JSON.stringify({odds,updated_at:now.toISOString()}),now,item.prediction_id],
          );
        }
      }
      for (const missingId of batch) {
        if (seen.has(missingId)) continue;
        for (const item of byId.get(missingId) ?? []) {
          stats.unavailable++;
          if (write) {
            await client.query(
              "DELETE FROM betfan_odds_current WHERE prediction_id=$1 AND strategy=$2",
              [item.prediction_id,item.strategy],
            );
            await client.query(
              "UPDATE predictions SET betfan_odds=COALESCE(betfan_odds,'{}'::jsonb)-$1,betfan_updated_at=now(),updated_at=now() WHERE id=$2",
              [item.strategy,item.prediction_id],
            );
          }
        }
      }
      if (write) await client.query("COMMIT");
    } catch (error) {
      if (write) await client.query("ROLLBACK");
      throw error;
    }
  }
  return stats;
}
