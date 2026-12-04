from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from pathlib import Path

import psycopg
from psycopg.rows import dict_row


QUERY = """
SELECT
    e.id::text AS event_id,
    e.scheduled_at,
    COALESCE(ep.raw_payload->'home'->>0, '') AS home_player,
    COALESCE(ep.raw_payload->'away'->>0, '') AS away_player,
    COALESCE(e.tournament_name, '') AS tournament_name,
    jsonb_object_agg(
        CASE
            WHEN lower(trim(o.outcome_name)) = lower(trim(ep.raw_payload->'home'->>0)) THEN '1'
            ELSE '2'
        END,
        jsonb_build_object(
            'odds', o.odds::double precision,
            'previous_odds', COALESCE((
                SELECT history_row.odds
                FROM tennis_event_odds_history AS history_row
                WHERE history_row.outcome_id = o.id
                  AND history_row.odds <> o.odds
                ORDER BY history_row.observed_at DESC
                LIMIT 1
            ), o.previous_odds)::double precision,
            'updated_at', o.updated_at,
            'history', COALESCE((
                SELECT jsonb_agg(
                    jsonb_build_object(
                        'odds', history_row.odds::double precision,
                        'updated_at', history_row.observed_at
                    )
                    ORDER BY history_row.observed_at DESC
                )
                FROM (
                    SELECT odds, observed_at
                    FROM tennis_event_odds_history
                    WHERE outcome_id = o.id
                    ORDER BY observed_at DESC
                    LIMIT 5
                ) AS history_row
            ), '[]'::jsonb)
        )
    ) AS odds
FROM tennis_event_provider_ids AS ep
JOIN tennis_events AS e ON e.id = ep.event_id
JOIN tennis_event_markets AS m ON m.event_provider_id = ep.id
JOIN tennis_event_outcomes AS o ON o.market_id = m.id
WHERE ep.provider = 'lvbet'
  AND e.scheduled_at >= now()
  AND m.market_name = 'Zwycięzca meczu'
  AND m.market_type_name = 'match winner'
  AND o.display_status = 'open'
  AND o.odds > 1
  AND lower(trim(o.outcome_name)) IN (
      lower(trim(ep.raw_payload->'home'->>0)),
      lower(trim(ep.raw_payload->'away'->>0))
  )
GROUP BY e.id, e.scheduled_at, ep.raw_payload, e.tournament_name
HAVING COUNT(DISTINCT o.outcome_name) = 2
ORDER BY e.scheduled_at
"""


def json_default(value):
    if hasattr(value, "isoformat"):
        return value.isoformat()
    raise TypeError(f"Cannot JSON-serialize {type(value).__name__}")


def main() -> int:
    dsn = os.environ.get("NEON_DATABASE_URL") or os.environ.get("DATABASE_URL")
    if not dsn:
        raise RuntimeError("Missing NEON_DATABASE_URL")

    export_dir = Path(os.environ.get("PREDYKTOR_EXPORT_DIR", "data"))
    export_dir.mkdir(parents=True, exist_ok=True)

    with psycopg.connect(dsn, row_factory=dict_row, connect_timeout=30) as conn:
        with conn.cursor() as cur:
            cur.execute(QUERY)
            rows = cur.fetchall()

    events = []
    for row in rows:
        if not row["home_player"] or not row["away_player"]:
            continue
        events.append({
            "event_id": row["event_id"],
            "event_start": row["scheduled_at"],
            "event_name": f'{row["home_player"]} - {row["away_player"]}',
            "tournament_name": row["tournament_name"],
            "home_player": row["home_player"],
            "away_player": row["away_player"],
            "odds": row["odds"],
        })

    payload = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "count": len(events),
        "events": events,
    }
    destination = export_dir / "lvbet-upcoming.json"
    destination.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2, default=json_default) + "\n",
        encoding="utf-8",
    )
    print(json.dumps({
        "export": str(destination),
        "events": len(events),
        "generated_at": payload["generated_at"],
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
