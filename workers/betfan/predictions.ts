import type { Client } from "pg";
import { matchEvent, normalizeName, selectMarkets } from "./mapping";

type Prediction = {
  id: number; tour: string; kickoff_utc: Date | string; player_a: string; player_b: string;
  player_a_id: string | null; player_b_id: string | null; best_of: number; model_favorite_side: string;
};
type ProviderEvent = { eventId: number; categoryId: number; event: any; names: string[]; start: Date | null };
const categories: Record<string, number[]> = { ATP: [396], WTA: [399, 1238], CHALLENGER: [210] };
const strategies = ["hades", "zeus", "hera", "winner_a", "winner_b"];

export async function syncSelectedPredictions(client: Client, events: ProviderEvent[], write: boolean) {
  const selected = await client.query<Prediction>(
    `SELECT p.id,p.tour,p.kickoff_utc,p.player_a,p.player_b,p.player_a_id,p.player_b_id,p.best_of,p.model_favorite_side
     FROM predictions p WHERE p.status='pending' AND p.kickoff_utc>now()
       AND NOT EXISTS (SELECT 1 FROM betfan_events e WHERE e.prediction_id=p.id)
     ORDER BY p.kickoff_utc`,
  );
  const predictions = selected.rows;
  const aliases = new Map<string, Set<string>>();
  const canonical = new Map<string, string>();
  const add = (name: string, id: string, full: string) => {
    const key = normalizeName(name);
    if (!key || !id) return;
    if (!aliases.has(key)) aliases.set(key, new Set());
    aliases.get(key)!.add(id);
    if (!canonical.has(id)) canonical.set(id, full);
  };
  for (const p of predictions) {
    if (p.player_a_id) add(p.player_a, p.player_a_id, p.player_a);
    if (p.player_b_id) add(p.player_b, p.player_b_id, p.player_b);
  }
  const known = await client.query("SELECT alias_norm,player_id,canonical_name FROM betfan_player_aliases WHERE status='confirmed'");
  for (const row of known.rows) add(row.alias_norm, String(row.player_id), row.canonical_name);

  const stats = { selected: predictions.length, matched: 0, unmatched: 0, quotes_changed: 0, write_enabled: write };
  for (const p of predictions) {
    const permitted = categories[p.tour] ?? [];
    const candidates = events.filter(e => permitted.includes(e.categoryId));
    let best: { row: ProviderEvent; names: string[]; ids: string[]; distance: number } | null = null;
    let tied = false;
    for (const row of candidates) {
      const match = matchEvent({ ...row.event, participants: row.names }, p, aliases, canonical);
      if (!match) continue;
      const distance = row.start ? Math.abs(row.start.getTime() - new Date(p.kickoff_utc).getTime()) : Number.MAX_SAFE_INTEGER;
      if (row.start && distance > 48 * 60 * 60 * 1000) continue;
      if (!best || distance < best.distance) { best = { row, names: match.names, ids: match.ids, distance }; tied = false; }
      else if (distance === best.distance) tied = true;
    }
    if (!best || tied) { stats.unmatched++; continue; }
    const eventId = Number(best.row.eventId);
    const markets = selectMarkets(best.row.event, best.names, best.ids, p);
    if (write) {
      await client.query("BEGIN");
      try {
        const lock = await client.query("SELECT pg_try_advisory_xact_lock(20261203, 1) AS locked");
        if (!lock.rows[0]?.locked) throw new Error("sync_lock_busy");
        await client.query(
          `INSERT INTO betfan_events(prediction_id,event_id,category_id,event_name,event_start,matched_at)
           VALUES($1,$2,$3,$4,$5,now())
           ON CONFLICT(prediction_id) DO UPDATE SET event_id=EXCLUDED.event_id,category_id=EXCLUDED.category_id,
             event_name=EXCLUDED.event_name,event_start=EXCLUDED.event_start,matched_at=now()`,
          [p.id,eventId,best.row.categoryId,best.row.event?.eventName ?? null,best.row.start],
        );
        const payload: Record<string, unknown> = {};
        for (const [strategy, item] of Object.entries(markets)) {
          const odds = Number(item.outcome?.outcomeOdds);
          const gameId = Number(item.game?.gameId), outcomeId = Number(item.outcome?.outcomeId);
          if (!Number.isSafeInteger(gameId) || !Number.isSafeInteger(outcomeId) || odds <= 1 ||
              !Number.isFinite(odds) || !["100","100.0"].includes(String(item.outcome?.status))) continue;
          await client.query(
            `INSERT INTO betfan_market_outcomes(prediction_id,strategy,market_key,event_id,game_id,outcome_id,selection_key,updated_at)
             VALUES($1,$2,$3,$4,$5,$6,$7,now())
             ON CONFLICT(prediction_id,strategy) DO UPDATE SET market_key=EXCLUDED.market_key,event_id=EXCLUDED.event_id,
               game_id=EXCLUDED.game_id,outcome_id=EXCLUDED.outcome_id,selection_key=EXCLUDED.selection_key,updated_at=now()`,
            [p.id,strategy,item.market,eventId,gameId,outcomeId,String(item.outcome.outcomeName ?? item.selection)],
          );
          const previous = await client.query("SELECT odds FROM betfan_odds_current WHERE prediction_id=$1 AND strategy=$2",[p.id,strategy]);
          const changed = !previous.rowCount || Number(previous.rows[0].odds) !== odds;
          await client.query(
            `INSERT INTO betfan_odds_current(prediction_id,strategy,event_id,game_id,outcome_id,odds,observed_at,last_seen_at)
             VALUES($1,$2,$3,$4,$5,$6,now(),now())
             ON CONFLICT(prediction_id,strategy) DO UPDATE SET event_id=EXCLUDED.event_id,game_id=EXCLUDED.game_id,
               outcome_id=EXCLUDED.outcome_id,odds=EXCLUDED.odds,observed_at=now(),last_seen_at=now()`,
            [p.id,strategy,eventId,gameId,outcomeId,odds],
          );
          if (changed) {
            stats.quotes_changed++;
            await client.query(
              "INSERT INTO betfan_odds_history(prediction_id,strategy,event_id,game_id,outcome_id,odds,observed_at) VALUES($1,$2,$3,$4,$5,$6,now())",
              [p.id,strategy,eventId,gameId,outcomeId,odds],
            );
          }
          payload[strategy] = { odds,event_id:eventId,game_id:gameId,outcome_id:outcomeId,market:item.market,selection:item.outcome.outcomeName ?? item.selection };
        }
        for (const strategy of strategies) if (!(strategy in payload)) {
          await client.query("DELETE FROM betfan_market_outcomes WHERE prediction_id=$1 AND strategy=$2",[p.id,strategy]);
          await client.query("DELETE FROM betfan_odds_current WHERE prediction_id=$1 AND strategy=$2",[p.id,strategy]);
        }
        await client.query(
          "UPDATE predictions SET betfan_odds=$1::jsonb,betfan_event_id=$2,betfan_updated_at=now(),updated_at=now() WHERE id=$3",
          [JSON.stringify(payload),eventId,p.id],
        );
        await client.query("COMMIT");
      } catch (error) { await client.query("ROLLBACK"); throw error; }
    }
    stats.matched++;
  }
  return stats;
}
