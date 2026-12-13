"""Persist isolated, append-only ML v1/v2 shadow predictions and settlements.

The collector is intentionally opt-in. It never writes to the legacy predictions
pipeline; it copies its verified prediction/result snapshots into ML monitoring.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from src.prediction_v2.inference import run_dry_run
from src.prediction_v2.normalize import norm_name

ROOT = Path(__file__).resolve().parents[2]
LEGACY_DATASET_SHA = hashlib.sha256(b"predyktor-ml-v1-legacy-dataset-unknown").hexdigest()


def segment_for_legacy(row: dict[str, Any]) -> str | None:
    level = str(row.get("competition_level") or "").upper()
    tour = str(row.get("tour") or "").upper()
    if "CHALLENGER" in level or tour == "CHALLENGER":
        return "CHALLENGER"
    if tour == "WTA" or "WTA" in level:
        return "WTA"
    if tour == "ATP" or "ATP" in level:
        return "ATP"
    return None


def orient_legacy_prediction(row: dict[str, Any]) -> dict[str, Any] | None:
    """Map a legacy prediction to canonical event A/B using exact IDs or names."""
    old_a_id = str(row.get("player_a_id") or "")
    old_b_id = str(row.get("player_b_id") or "")
    archive_a = str(row.get("event_player_a_archive_id") or "")
    archive_b = str(row.get("event_player_b_archive_id") or "")
    def name_key(value: Any) -> tuple[str, ...]:
        tokens = norm_name(value).split()
        return tuple(sorted(tokens)) if len(tokens) >= 2 and all(len(token) > 1 for token in tokens) else ()

    pred_a = name_key(row.get("player_a"))
    pred_b = name_key(row.get("player_b"))
    event_a_key = name_key(row.get("event_player_a_name"))
    event_b_key = name_key(row.get("event_player_b_name"))
    direct_name = bool(event_a_key and event_b_key and pred_a == event_a_key and pred_b == event_b_key)
    reverse_name = bool(event_a_key and event_b_key and pred_a == event_b_key and pred_b == event_a_key)

    id_orientation = None
    if archive_a:
        if old_a_id == archive_a:
            id_orientation = False
        elif old_b_id == archive_a:
            id_orientation = True
        else:
            return None
    if archive_b:
        if old_b_id == archive_b:
            side_orientation = False
        elif old_a_id == archive_b:
            side_orientation = True
        else:
            return None
        if id_orientation is not None and id_orientation != side_orientation:
            return None
        id_orientation = side_orientation

    if id_orientation is not None:
        if (direct_name and id_orientation) or (reverse_name and not id_orientation):
            return None
        reverse = id_orientation
    elif direct_name != reverse_name:
        reverse = reverse_name
    else:
        return None

    try:
        p_a = float(row.get("model_probability_a"))
    except (TypeError, ValueError):
        return None
    if not 0.0 < p_a < 1.0:
        return None
    probability_a = 1.0 - p_a if reverse else p_a
    winner_side = str(row.get("winner_side") or "").upper()
    winner_player_id = None
    if (str(row.get("status") or "").lower() == "settled" and winner_side in ("A", "B")
            and str(row.get("result_type") or "").lower() == "regular"):
        event_side = ("B" if winner_side == "A" else "A") if reverse else winner_side
        winner_player_id = row.get("event_player_b_id") if event_side == "B" else row.get("event_player_a_id")
    return {
        "probability_a": probability_a,
        "probability_b": 1.0 - probability_a,
        "reverse": reverse,
        "winner_player_id": winner_player_id,
        "event_player_a_id": row["event_player_a_id"],
        "event_player_b_id": row["event_player_b_id"],
    }


def _sha(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _as_datetime(value: Any) -> datetime:
    if isinstance(value, datetime):
        return value
    return datetime.fromisoformat(str(value).replace("Z", "+00:00"))


def forecasts_comparable(v1_time: Any, v2_time: Any, scheduled_at: Any,
                         max_skew_hours: float = 12.0) -> bool:
    try:
        old_time, new_time, start = map(_as_datetime, (v1_time, v2_time, scheduled_at))
    except (TypeError, ValueError):
        return False
    return old_time < start and new_time < start and abs((old_time - new_time).total_seconds()) <= max_skew_hours * 3600


def _load_csv(path: Path) -> list[dict[str, str]]:
    if not path.exists():
        return []
    with path.open(encoding="utf-8", newline="") as handle:
        return list(csv.DictReader(handle))


def _registry_v1(cur, segment: str) -> str:
    version = f"ml_v1_legacy_{segment.lower()}"
    artifact_sha = _sha(f"predyktor-legacy-v1:{segment}")
    cur.execute(
        """
        INSERT INTO public.ml_v2_model_registry
          (model_version,model_family,segment,artifact_uri,artifact_sha256,
           feature_schema_version,training_dataset_sha256,trained_at,train_through,
           calibration_metadata,evaluation_metrics,lifecycle_status)
        VALUES (%s,'ml_v1',%s,'legacy://public.predictions/model_probability_a',%s,
                'legacy-v1',%s,NULL,NULL,
                %s::jsonb,'{}'::jsonb,'approved')
        ON CONFLICT (model_version) DO NOTHING
        """,
        (version, segment, artifact_sha, LEGACY_DATASET_SHA,
         json.dumps({"source_table": "public.predictions", "training_metadata_known": False})),
    )
    return version


def _registry_v2(cur, row: dict[str, str], run_id: str) -> None:
    version = row["model_version"]
    segment = row["segment"]
    cur.execute(
        """
        INSERT INTO public.ml_v2_model_registry
          (model_version,model_family,segment,artifact_uri,artifact_sha256,
           feature_schema_version,training_dataset_sha256,trained_at,train_through,
           calibration_metadata,evaluation_metrics,lifecycle_status)
        VALUES (%s,'ml_v2',%s,%s,%s,'1.0.0',%s,%s,%s,%s::jsonb,'{}'::jsonb,'candidate')
        ON CONFLICT (model_version) DO NOTHING
        """,
        (
            version, segment,
            f"github-actions://run/{run_id}/artifact/ml-v2-dataset-qa/{segment.lower()}_candidate.joblib",
            row["model_artifact_sha256"], row["training_dataset_sha256"],
            row.get("model_trained_at") or None, row.get("train_through") or None,
            json.dumps({"temperature": _float(row.get("feature_snapshot"), "temperature")}),
        ),
    )


def _is_cold_start_snapshot(snapshot: dict[str, Any]) -> bool:
    """Cold-start outputs are research-only and must not enter production picks."""
    if snapshot.get("cold_start") is True:
        return True
    return any(
        snapshot.get(key) == "itf_cold_start"
        for key in ("player_a_identity_resolution", "player_b_identity_resolution")
    )


def _float(snapshot: str | None, key: str) -> float | None:
    try:
        return float(json.loads(snapshot or "{}").get(key))
    except (TypeError, ValueError, json.JSONDecodeError):
        return None


def _legacy_rows(cur) -> list[dict[str, Any]]:
    cur.execute(
        """
        SELECT p.id::text AS legacy_prediction_id,
               p.provider_match_id AS event_id,p.tour,p.competition_level,
               p.kickoff_utc,p.player_a,p.player_b,p.player_a_id,p.player_b_id,
               p.model_probability_a,p.model_probability_b,p.status,p.winner_side,
               p.result_type,p.score_raw,p.created_at,
               e.player_a_id::text AS event_player_a_id,
               e.player_b_id::text AS event_player_b_id,
               pa.display_name AS event_player_a_name,
               pb.display_name AS event_player_b_name,
               ma.provider_player_id AS event_player_a_archive_id,
               mb.provider_player_id AS event_player_b_archive_id,
               e.scheduled_at AS canonical_scheduled_at
        FROM public.predictions p
        JOIN public.tennis_events e
          ON e.id::text=p.provider_match_id AND p.provider='tennis_events'
        JOIN public.tennis_players pa ON pa.id=e.player_a_id
        JOIN public.tennis_players pb ON pb.id=e.player_b_id
        LEFT JOIN public.tennis_player_provider_ids ma
          ON ma.player_id=e.player_a_id AND ma.provider='predyktor_archive'
        LEFT JOIN public.tennis_player_provider_ids mb
          ON mb.player_id=e.player_b_id AND mb.provider='predyktor_archive'
        WHERE p.model_probability_a IS NOT NULL
          AND p.status IN ('pending','settled')
        ORDER BY p.created_at,p.id
        FOR SHARE OF e
        """
    )
    return list(cur.fetchall())


def _insert_prediction(cur, values: tuple[Any, ...]) -> tuple[int | None, bool]:
    cur.execute(
        """
        INSERT INTO public.ml_v2_predictions
          (event_id,model_version,model_family,segment,predicted_at,scheduled_at,
           player_a_id,player_b_id,probability_a,probability_b,feature_schema_version,
           feature_snapshot,feature_snapshot_sha256,source_dataset_sha256,
           odds_snapshot,odds_provider,odds_market_id,odds_a,odds_b,odds_observed_at,
           odds_are_verified_prematch)
        VALUES (%s,%s,%s,%s,%s,%s,%s::uuid,%s::uuid,%s,%s,%s,%s::jsonb,%s,%s,
                %s::jsonb,%s,%s,%s,%s,%s,%s)
        ON CONFLICT (event_id,model_family) DO NOTHING
        RETURNING id
        """,
        values,
    )
    inserted = cur.fetchone()
    if inserted:
        return int(inserted["id"] if isinstance(inserted, dict) else inserted[0]), True
    cur.execute(
        "SELECT id FROM public.ml_v2_predictions WHERE event_id=%s::uuid AND model_family=%s",
        (values[0], values[2]),
    )
    existing = cur.fetchone()
    return (int(existing["id"] if isinstance(existing, dict) else existing[0]), False) if existing else (None, False)


def _canonical_event_snapshot_mismatch(cur, event_id: str, scheduled_at: datetime,
                                       player_a_id: str, player_b_id: str) -> str | None:
    """Return why a dry-run snapshot no longer matches the locked canonical event."""
    cur.execute(
        """
        SELECT scheduled_at, player_a_id::text, player_b_id::text
        FROM public.tennis_events WHERE id=%s::uuid
        FOR SHARE
        """,
        (event_id,),
    )
    row = cur.fetchone()
    if row is None:
        return "missing_event"
    if isinstance(row, dict):
        canonical_time, canonical_a, canonical_b = row["scheduled_at"], row["player_a_id"], row["player_b_id"]
    else:
        canonical_time, canonical_a, canonical_b = row
    if canonical_time != scheduled_at:
        return "schedule_changed"
    if str(canonical_a) != str(player_a_id) or str(canonical_b) != str(player_b_id):
        return "player_orientation_changed"
    return None


def _settle(cur, prediction_id: int, winner_player_id: str, score: str | None, source_id: str) -> bool:
    cur.execute(
        """
        INSERT INTO public.ml_v2_prediction_settlements
          (prediction_id,settlement_status,result_type,winner_player_id,winner_side,
           score_raw,result_source,result_payload)
        SELECT %s,'settled','regular',%s::uuid,
               CASE WHEN p.player_a_id=%s::uuid THEN 'A' ELSE 'B' END,
               %s::text,'public.predictions',jsonb_build_object('legacy_prediction_id',%s::text)
        FROM public.ml_v2_predictions p WHERE p.id=%s
          AND %s::uuid IN (p.player_a_id,p.player_b_id)
        ON CONFLICT (prediction_id) DO NOTHING
        RETURNING id
        """,
        (prediction_id, winner_player_id, winner_player_id, score, source_id,
         prediction_id, winner_player_id),
    )
    return cur.fetchone() is not None


def _settle_existing_v2_predictions(cur, legacy_results: dict[str, dict[str, Any]]) -> int:
    """Apply newly confirmed regular results to immutable v2 snapshots already stored."""
    settlements = 0
    for event_id, result in legacy_results.items():
        cur.execute(
            """
            SELECT id FROM public.ml_v2_predictions
            WHERE event_id=%s::uuid AND model_family='ml_v2'
            """,
            (event_id,),
        )
        for row in cur.fetchall():
            prediction_id = int(row["id"] if isinstance(row, dict) else row[0])
            if _settle(
                cur, prediction_id, result["winner_player_id"],
                result.get("score"), result["source_id"],
            ):
                settlements += 1
    return settlements


def persist_monitoring_snapshots(
    connection: Any, prediction_rows: list[dict[str, str]],
    odds_rows: list[dict[str, str]], run_id: str = "manual",
) -> dict[str, int]:
    odds_by_event: dict[str, list[dict[str, str]]] = {}
    for odds in odds_rows:
        odds_by_event.setdefault(odds["event_id"], []).append(odds)

    counts = {"legacy_registered": 0, "legacy_snapshots": 0, "v2_registered": 0,
              "v2_snapshots": 0, "legacy_existing": 0, "v2_existing": 0,
              "settlements": 0, "legacy_identity_skipped": 0, "legacy_time_skipped": 0,
              "v2_event_missing": 0, "v2_schedule_skipped": 0, "v2_identity_skipped": 0,
              "v2_cold_start_skipped": 0}
    with connection.cursor() as cur:
        legacy = _legacy_rows(cur)
        v2_prediction_times: dict[str, datetime] = {}
        cur.execute("""
            SELECT event_id::text, predicted_at
            FROM public.ml_v2_predictions WHERE model_family='ml_v2'
        """)
        for existing in cur.fetchall():
            event_id = existing["event_id"] if isinstance(existing, dict) else existing[0]
            predicted_at = existing["predicted_at"] if isinstance(existing, dict) else existing[1]
            v2_prediction_times[str(event_id)] = predicted_at
        for item in prediction_rows:
            if item.get("event_id") and item["event_id"] not in v2_prediction_times:
                try:
                    v2_prediction_times[item["event_id"]] = _as_datetime(item["predicted_at"])
                except (KeyError, TypeError, ValueError):
                    continue

        legacy_results: dict[str, dict[str, Any]] = {}
        for row in legacy:
            oriented = orient_legacy_prediction(row)
            if not oriented:
                counts["legacy_identity_skipped"] += 1
                continue
            segment = segment_for_legacy(row)
            if not segment:
                counts["legacy_identity_skipped"] += 1
                continue
            predicted_at = row.get("created_at")
            scheduled_at = row.get("kickoff_utc")
            v2_predicted_at = v2_prediction_times.get(row["event_id"])
            if (not predicted_at or not scheduled_at
                    or scheduled_at != row.get("canonical_scheduled_at")
                    or not v2_predicted_at or not forecasts_comparable(
                        predicted_at, v2_predicted_at, scheduled_at
                    )):
                counts["legacy_time_skipped"] += 1
                continue
            version = _registry_v1(cur, segment)
            counts["legacy_registered"] += 1
            snapshot = {
                "source": "public.predictions", "legacy_prediction_id": row["legacy_prediction_id"],
                "legacy_orientation_reversed": oriented["reverse"],
                "legacy_player_a": row["player_a"], "legacy_player_b": row["player_b"],
            }
            snapshot_json = json.dumps(snapshot, sort_keys=True, separators=(",", ":"))
            snapshot_hash = _sha(snapshot_json)
            prediction_id, inserted = _insert_prediction(cur, (
                row["event_id"], version, "ml_v1", segment, predicted_at, scheduled_at,
                oriented["event_player_a_id"], oriented["event_player_b_id"],
                oriented["probability_a"], oriented["probability_b"], "legacy-v1",
                snapshot_json, snapshot_hash, LEGACY_DATASET_SHA, "{}",
                None, None, None, None, None, False,
            ))
            counts["legacy_snapshots" if inserted else "legacy_existing"] += 1
            if row.get("result_type") == "regular" and oriented["winner_player_id"]:
                legacy_results[row["event_id"]] = {
                    "winner_player_id": oriented["winner_player_id"],
                    "score": row.get("score_raw"),
                    "source_id": row["legacy_prediction_id"],
                }
                if prediction_id and _settle(cur, prediction_id, oriented["winner_player_id"],
                                             row.get("score_raw"), row["legacy_prediction_id"]):
                    counts["settlements"] += 1

        # A single immutable v2 prediction is retained per event, even when a
        # later scheduled run trains a newer candidate version.
        for row in prediction_rows:
            if not row.get("event_id") or not row.get("model_version"):
                continue
            try:
                snapshot = json.loads(row.get("feature_snapshot") or "{}")
                scheduled = _as_datetime(row["scheduled_at"])
                predicted = _as_datetime(row["predicted_at"])
                probability_a = float(row["probability_a"])
                probability_b = float(row["probability_b"])
            except (KeyError, TypeError, ValueError, json.JSONDecodeError):
                continue
            if _is_cold_start_snapshot(snapshot):
                counts["v2_cold_start_skipped"] += 1
                continue
            mismatch = _canonical_event_snapshot_mismatch(
                cur, row["event_id"], scheduled, row["player_a_id"], row["player_b_id"]
            )
            if mismatch == "missing_event":
                counts["v2_event_missing"] += 1
                continue
            if mismatch == "schedule_changed":
                counts["v2_schedule_skipped"] += 1
                continue
            if mismatch:
                counts["v2_identity_skipped"] += 1
                continue
            _registry_v2(cur, row, run_id)
            counts["v2_registered"] += 1
            event_odds = odds_by_event.get(row["event_id"], [])
            event_odds.sort(key=lambda x: ({"sts": 0, "efortuna": 1, "betclic": 2, "lvbet": 3,
                                            "superbet": 4, "betfan": 5}.get(x.get("provider", ""), 9),
                                           x.get("provider", "")))
            chosen = None
            verified_odds = []
            for item in event_odds:
                try:
                    oa, ob = float(item["odds_a"]), float(item["odds_b"])
                    ta = datetime.fromisoformat(item["observed_at_a"].replace("Z", "+00:00"))
                    tb = datetime.fromisoformat(item["observed_at_b"].replace("Z", "+00:00"))
                    start = datetime.fromisoformat(item["scheduled_at"].replace("Z", "+00:00"))
                    valid_pair = (
                        oa > 1 and ob > 1 and ta < start and tb < start
                        and float(item.get("minutes_before_start_a", 0)) >= 5
                        and float(item.get("minutes_before_start_b", 0)) >= 5
                        and float(item.get("snapshot_skew_minutes", 999)) <= 15
                    )
                    if valid_pair:
                        verified_odds.append(item)
                        if chosen is None:
                            chosen = item
                except (KeyError, TypeError, ValueError):
                    continue
            odds_json = json.dumps(verified_odds, sort_keys=True, separators=(",", ":"))
            odds_provider = chosen.get("provider") if chosen else None
            odds_market_id = chosen.get("market_id") if chosen else None
            odds_a = float(chosen["odds_a"]) if chosen else None
            odds_b = float(chosen["odds_b"]) if chosen else None
            observed_at = None
            if chosen:
                ta = datetime.fromisoformat(chosen["observed_at_a"].replace("Z", "+00:00"))
                tb = datetime.fromisoformat(chosen["observed_at_b"].replace("Z", "+00:00"))
                observed_at = max(ta, tb)
            prediction_id, inserted = _insert_prediction(cur, (
                row["event_id"], row["model_version"], "ml_v2", row["segment"],
                predicted, scheduled, row["player_a_id"], row["player_b_id"],
                probability_a, probability_b, "1.0.0", json.dumps(snapshot, sort_keys=True),
                row["feature_snapshot_sha256"], row["training_dataset_sha256"],
                odds_json, odds_provider, odds_market_id, odds_a, odds_b, observed_at,
                bool(chosen),
            ))
            counts["v2_snapshots" if inserted else "v2_existing"] += 1
            result = legacy_results.get(row["event_id"])
            if prediction_id and result and _settle(
                cur, prediction_id, result["winner_player_id"], result["score"], result["source_id"]
            ):
                counts["settlements"] += 1

        # Results often arrive after the immutable v2 prediction was inserted.
        # Revisit stored v2 snapshots so they receive the same verified result.
        counts["settlements"] += _settle_existing_v2_predictions(cur, legacy_results)
    connection.commit()
    return counts


def run_monitoring(connection: Any, artifact_dir: str | Path, output_dir: str | Path,
                   max_days: int = 2, run_id: str = "manual") -> dict[str, Any]:
    with connection.cursor() as cur:
        cur.execute("""
            SELECT to_regclass('public.ml_v2_model_registry') IS NOT NULL
               AND to_regclass('public.v_ml_v2_daily_comparison') IS NOT NULL AS ready
        """)
        row = cur.fetchone()
        ready = row["ready"] if isinstance(row, dict) else row[0]
    if not ready:
        return {"status": "monitoring_schema_not_applied", "database_writes": 0}
    connection.commit()  # close the schema-probe transaction before inference's READ ONLY transaction
    report = run_dry_run(connection, artifact_dir, output_dir, max_days=max_days)
    connection.commit()  # end inference's explicit READ ONLY transaction
    output = Path(output_dir)
    counts = persist_monitoring_snapshots(
        connection,
        _load_csv(output / "predictions_dry_run.csv"),
        _load_csv(output / "prematch_odds_snapshots.csv"),
        run_id,
    )
    return {"status": report.get("status"), "inference": report,
            "monitoring": counts, "database_writes": True}


def main() -> None:
    parser = argparse.ArgumentParser(description="Run opt-in prospective ML v1/v2 monitoring.")
    parser.add_argument("--artifact-dir", default=str(ROOT / "training" / "ml_v2" / "models"))
    parser.add_argument("--output-dir", default=str(ROOT / "training" / "ml_v2" / "monitoring"))
    parser.add_argument("--max-days", type=int, default=2)
    args = parser.parse_args()
    if os.environ.get("PREDYKTOR_ENABLE_ML_V2_MONITORING_WRITES") != "true":
        raise RuntimeError("Set PREDYKTOR_ENABLE_ML_V2_MONITORING_WRITES=true to enable monitoring writes.")
    import psycopg
    from psycopg.rows import dict_row

    database_url = os.environ.get("NEON_DATABASE_URL")
    if not database_url:
        raise RuntimeError("NEON_DATABASE_URL is required for ML v2 monitoring.")
    with psycopg.connect(database_url, row_factory=dict_row, connect_timeout=20) as connection:
        report = run_monitoring(connection, args.artifact_dir, args.output_dir,
                                args.max_days, os.environ.get("GITHUB_RUN_ID", "manual"))
        output_dir = Path(args.output_dir)
        output_dir.mkdir(parents=True, exist_ok=True)
        (output_dir / "monitoring_report.json").write_text(
            json.dumps(report, indent=2, ensure_ascii=False, default=str), encoding="utf-8"
        )
        print(json.dumps(report, indent=2, ensure_ascii=False, default=str))


if __name__ == "__main__":
    main()
