// Zapis zbiorczy (json_each): kilka zapytań na przebieg, niezależnie od liczby meczów.
import type { Match, Price } from "./lib";

export const SQL = {
  saveMatches: `INSERT INTO matches(id, provider, league, tournament, start_ms, home, away, first_seen, last_seen)
    SELECT j.value->>'id', 'superbet', j.value->>'league', j.value->>'tournament', j.value->>'start_ms', j.value->>'home', j.value->>'away', ?2, ?2 FROM json_each(?1) j WHERE true
    ON CONFLICT(id) DO UPDATE SET league = excluded.league, tournament = excluded.tournament, home = excluded.home, away = excluded.away, last_seen = excluded.last_seen,
      next_check = CASE WHEN matches.start_ms <> excluded.start_ms THEN 0 ELSE matches.next_check END, start_ms = excluded.start_ms`,
  due: `SELECT id, home, away, start_ms FROM matches WHERE next_check <= ?1 AND start_ms > ?1 ORDER BY start_ms LIMIT ?2`,
  // Historia musi iść przed aktualizacją kursu bieżącego, bo porównuje się z poprzednim.
  history: `INSERT OR IGNORE INTO odds_history(match_id, pick, price, at)
    SELECT j.value->>'id', j.value->>'pick', j.value->>'price', ?2 FROM json_each(?1) j
    LEFT JOIN odds o ON o.match_id = j.value->>'id' AND o.pick = j.value->>'pick'
    WHERE j.value->>'price' IS NOT NULL AND (o.price IS NULL OR o.price <> j.value->>'price')`,
  odds: `INSERT INTO odds(match_id, pick, price, active, open_price, open_at, changed_at, checked_at)
    SELECT j.value->>'id', j.value->>'pick', j.value->>'price', 1, j.value->>'price', ?2, ?2, ?2 FROM json_each(?1) j WHERE j.value->>'price' IS NOT NULL
    ON CONFLICT(match_id, pick) DO UPDATE SET active = 1, checked_at = excluded.checked_at,
      changed_at = CASE WHEN odds.price <> excluded.price THEN excluded.changed_at ELSE odds.changed_at END, price = excluded.price`,
  // Kurs wstrzymany albo zdjęty z oferty: zostaje ostatnia cena, ale oznaczona jako nieaktywna.
  inactive: `UPDATE odds SET active = 0, checked_at = ?2 WHERE checked_at < ?2 AND match_id IN (SELECT value FROM json_each(?1))`,
  schedule: `UPDATE matches SET last_checked = CASE WHEN j.value->>'ok' = 1 THEN ?2 ELSE last_checked END, next_check = j.value->>'next' FROM json_each(?1) j WHERE matches.id = j.value->>'id'`,
  state: `INSERT INTO state(k, v, at) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at`,
};

export type Read = { id: string; prices: Price[] };
export type Schedule = { id: string; ok: 0 | 1; next: number };

export const saveMatches = (db: D1Database, matches: Match[], now: number) => db.prepare(SQL.saveMatches).bind(JSON.stringify(matches), now).run();
export const saveState = (db: D1Database, k: string, v: unknown, now: number) => db.prepare(SQL.state).bind(k, JSON.stringify(v), now).run();

export function saveReads(db: D1Database, reads: Read[], schedule: Schedule[], now: number) {
  const rows = JSON.stringify(reads.flatMap((r) => r.prices.map((p) => ({ id: r.id, pick: p.pick, price: p.price }))));
  return db.batch([
    db.prepare(SQL.history).bind(rows, now), db.prepare(SQL.odds).bind(rows, now),
    db.prepare(SQL.inactive).bind(JSON.stringify(reads.map((r) => r.id)), now), db.prepare(SQL.schedule).bind(JSON.stringify(schedule), now),
  ]);
}
