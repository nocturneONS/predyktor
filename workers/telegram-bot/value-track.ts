// Zapis sygnałów Value Bets do śledzenia skuteczności (22.12.2026). Wywoływane po każdej partii kursów.
import { buildMarketValueSnapshot, quoteFor, readCatalogueEvents } from "../shared/market-value";
import { trackKey, type TrackRow } from "../shared/value-tracking";

interface Bucket { get(key: string): Promise<{ text(): Promise<string> } | null> }

let ready = false;
export async function ensureTrackTable(db: D1Database) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS value_track (
      key TEXT PRIMARY KEY, event_id TEXT NOT NULL, event_start INTEGER NOT NULL, home_player TEXT NOT NULL, away_player TEXT NOT NULL,
      tournament TEXT, tour TEXT, market TEXT NOT NULL, line REAL, selection TEXT NOT NULL, provider TEXT NOT NULL, signal_type TEXT NOT NULL,
      first_seen INTEGER NOT NULL, odds_first REAL NOT NULL, fair_first REAL NOT NULL, ev_first REAL NOT NULL,
      last_seen INTEGER NOT NULL, ev_max REAL NOT NULL, seen_count INTEGER NOT NULL DEFAULT 1,
      close_odds REAL, close_fair REAL, close_at INTEGER, close_refs INTEGER)`),
    db.prepare("CREATE INDEX IF NOT EXISTS value_track_start ON value_track(event_start)"),
  ]);
  ready = true;
}

const CLOSE_WINDOW_MS = 3 * 86400e3;

export async function trackValue(db: D1Database, bucket: Bucket, now = new Date()) {
  const cat = await readCatalogueEvents(bucket);
  if (!cat.ok) return { ok: false, error: cat.error };
  await ensureTrackTable(db);
  const nowMs = now.getTime();
  const snap = buildMarketValueSnapshot(cat.events, now);
  const upserts: D1PreparedStatement[] = [];
  for (const e of snap.events) {
    const start = Date.parse(String(e.event_start));
    for (const s of e.signals) {
      const key = trackKey(e.event_id, s.market.canonical_market_id, s.market.canonical_line, s.selection, s.provider);
      upserts.push(db.prepare(`INSERT INTO value_track (key, event_id, event_start, home_player, away_player, tournament, tour, market, line, selection, provider, signal_type,
          first_seen, odds_first, fair_first, ev_first, last_seen, ev_max, seen_count)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
        ON CONFLICT(key) DO UPDATE SET last_seen = excluded.last_seen, ev_max = MAX(value_track.ev_max, excluded.ev_first), seen_count = value_track.seen_count + 1`)
        .bind(key, e.event_id, start, String(e.home_player ?? ""), String(e.away_player ?? ""), e.tournament_name == null ? null : String(e.tournament_name),
          e.tour == null ? null : String(e.tour), s.market.canonical_market_id, s.market.canonical_line, s.selection, s.provider, s.signal_type,
          nowMs, s.odds, s.fair_prob, s.ev_pct, nowMs, s.ev_pct));
    }
  }
  for (let i = 0; i < upserts.length; i += 50) await db.batch(upserts.slice(i, i + 50));
  // Ostatnia obserwacja przed startem = przybliżony kurs zamknięcia.
  const open = (await db.prepare("SELECT key, event_id, market, line, selection, provider FROM value_track WHERE event_start > ? AND event_start < ?")
    .bind(nowMs, nowMs + CLOSE_WINDOW_MS).all<Pick<TrackRow, "key" | "event_id" | "market" | "line" | "selection" | "provider">>()).results ?? [];
  const byId = new Map(cat.events.map((e) => [String(e.event_id), e]));
  const closes: D1PreparedStatement[] = [];
  for (const r of open) {
    const ev = byId.get(r.event_id);
    const q = ev ? quoteFor(ev, r.market, r.line, r.selection, r.provider, nowMs) : null;
    if (q) closes.push(db.prepare("UPDATE value_track SET close_odds = ?, close_fair = ?, close_refs = ?, close_at = ? WHERE key = ?").bind(q.odds, q.fair, q.refs, nowMs, r.key));
  }
  for (let i = 0; i < closes.length; i += 50) await db.batch(closes.slice(i, i + 50));
  return { ok: true, signals: upserts.length, closes: closes.length };
}

export async function trackRows(db: D1Database, sinceMs: number, limit: number): Promise<TrackRow[]> {
  await ensureTrackTable(db);
  return ((await db.prepare("SELECT * FROM value_track WHERE event_start >= ? ORDER BY event_start DESC LIMIT ?").bind(sinceMs, limit).all<TrackRow>()).results ?? []);
}
