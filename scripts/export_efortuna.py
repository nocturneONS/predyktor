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
    COALESCE(ep.raw_payload->>'name', '') AS event_name,
    COALESCE(
        (SELECT participant->>'name'
         FROM jsonb_array_elements(ep.raw_payload->'participants') AS participant
         WHERE participant->>'type' = 'HOME' LIMIT 1), ''
    ) AS home_player,
    COALESCE(
        (SELECT participant->>'name'
         FROM jsonb_array_elements(ep.raw_payload->'participants') AS participant
         WHERE participant->>'type' = 'AWAY' LIMIT 1), ''
    ) AS away_player,
    COALESCE(e.tournament_name, '') AS tournament_name,
    jsonb_object_agg(
        o.outcome_name,
        jsonb_build_object(
            'odds', o.odds::double precision,
            'previous_odds', o.previous_odds::double precision,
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
FROM tennis_event_provider_ids ep
JOIN tennis_events e ON e.id = ep.event_id
JOIN tennis_event_markets m ON m.event_provider_id = ep.id
JOIN tennis_event_outcomes o ON o.market_id = m.id
WHERE ep.provider = 'efortuna'
  AND e.scheduled_at >= now()
  AND replace(m.market_type_name, chr(160), ' ') = 'Zwycięzca meczu (krecz=zwrot)'
  AND o.outcome_name IN ('1', '2')
  AND o.odds > 1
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
            "event_name": row["event_name"],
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
    destination = export_dir / "efortuna-upcoming.json"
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
