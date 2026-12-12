#!/usr/bin/env python3
"""Append ATP Tour (atptour.com) fallback results only when a specific TDI result is absent.

The fallback never runs for a match already resolved by TDI. It reads Neon
fixtures in a read-only transaction and appends uniquely matched ATP results
to the same CSV archive used by the settlement pipeline.
"""
from __future__ import annotations

import argparse
import csv
import json
import logging
import os
import sys
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import psycopg
from psycopg.rows import dict_row

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from scripts.settle_event_results import _tdi_candidates, fetch_atp_results_for_date
from src.results_archive import load_official_results
from src.settlement import _oriented_result, find_match_candidates, normalize_name

LOG = logging.getLogger("predyktor.atp_fallback")
WARSAW = ZoneInfo("Europe/Warsaw")
ARCHIVE_DIR = ROOT / "data" / "archives"
CSV_FIELDS = [
    "match_date", "tour", "tournament", "city", "country", "surface",
    "source_match_id", "source_provider",
    "player_a", "player_b", "winner", "score", "sets_a", "sets_b",
    "result_type", "duration", "winner_odds", "loser_odds",
    "winner_mto", "loser_mto",
]


def _database_url() -> str:
    dsn = os.environ.get("NEON_DATABASE_URL") or os.environ.get("DATABASE_URL")
    if not dsn:
        raise RuntimeError("Missing NEON_DATABASE_URL")
    return dsn


def _events_for_date(target: date) -> list[dict]:
    dsn = _database_url()
    start = datetime.combine(target, datetime.min.time(), WARSAW).astimezone(timezone.utc)
    end = datetime.combine(target + timedelta(days=1), datetime.min.time(), WARSAW).astimezone(timezone.utc)
    sql = """
        SELECT e.id::text AS event_id, e.scheduled_at AS kickoff_utc,
               e.tournament_name, e.tournament_name AS tourney_name, e.competition_label,
               pa.display_name AS player_a, pb.display_name AS player_b
        FROM public.tennis_events e
        JOIN public.tennis_players pa ON pa.id=e.player_a_id
        JOIN public.tennis_players pb ON pb.id=e.player_b_id
        WHERE e.scheduled_at >= %s AND e.scheduled_at < %s
          AND (
            upper(COALESCE(e.competition_label,'') || ' ' || COALESCE(e.tournament_name,'')) LIKE '%%ATP%%'
            OR upper(COALESCE(e.competition_label,'') || ' ' || COALESCE(e.tournament_name,'')) LIKE '%%CHALLENGER%%'
          )
        ORDER BY e.scheduled_at
    """
    with psycopg.connect(dsn, row_factory=dict_row, connect_timeout=30) as conn:
        conn.execute("SET TRANSACTION READ ONLY")
        with conn.cursor() as cur:
            cur.execute(sql, (start, end))
            return list(cur.fetchall())



def _tdi_aliases() -> dict:
    """Build TDI matching aliases from explicit TDI crosswalks and verified player aliases.

    The dedicated provider_result_aliases table may be empty. Confirmed
    tennis_player_aliases already contains bookmaker spellings such as
    "Demin Y." -> "Demin Yaroslav", which are directly useful for TDI's
    abbreviated/surname-first labels. Conflicting aliases are excluded.
    """
    sql = """
        SELECT alias_type, alias_normalized, canonical_value
        FROM public.provider_result_aliases
        WHERE provider='TDI'
        UNION ALL
        SELECT 'player' AS alias_type, a.normalized_alias AS alias_normalized,
               p.display_name AS canonical_value
        FROM public.tennis_player_aliases a
        JOIN public.tennis_players p ON p.id=a.player_id
        WHERE a.status='confirmed'
          AND a.alias_type='display_name'
          AND COALESCE(a.confidence,0) >= 0.90
          AND p.merged_into_player_id IS NULL
    """
    collected = {"player": defaultdict(set), "tournament": defaultdict(set), "city": defaultdict(set)}
    with psycopg.connect(_database_url(), row_factory=dict_row, connect_timeout=30) as conn:
        conn.execute("SET TRANSACTION READ ONLY")
        with conn.cursor() as cur:
            cur.execute(sql)
            for row in cur.fetchall():
                alias_type = str(row.get("alias_type") or "").strip()
                alias = normalize_name(row.get("alias_normalized"))
                canonical = str(row.get("canonical_value") or "").strip()
                if alias and canonical and alias_type in collected:
                    collected[alias_type][alias].add(canonical)
    # Never choose arbitrarily when one observed alias belongs to multiple players.
    return {
        alias_type: {
            alias: next(iter(values))
            for alias, values in entries.items()
            if len(values) == 1
        }
        for alias_type, entries in collected.items()
    }

def _csv_row(event: dict, result: dict, tour: str) -> dict:
    oriented = _oriented_result(event, result)
    return {
        "match_date": result["match_date"].isoformat(),
        "tour": "Challenger" if tour == "CHALLENGER" else "ATP",
        "tournament": event.get("tournament_name") or result.get("tournament") or "",
        "city": result.get("tournament_slug") or "",
        "country": "",
        "surface": "",
        "source_match_id": result.get("source_match_id") or "",
        "source_provider": "ATP",
        "player_a": event["player_a"],
        "player_b": event["player_b"],
        "winner": oriented.get("winner_name") or "",
        "score": oriented.get("score_raw") or "",
        "sets_a": oriented.get("set_score_a") if oriented.get("set_score_a") is not None else "",
        "sets_b": oriented.get("set_score_b") if oriented.get("set_score_b") is not None else "",
        "result_type": oriented.get("result_type") or "",
        "duration": "",
        "winner_odds": "",
        "loser_odds": "",
        "winner_mto": "",
        "loser_mto": "",
    }


def export_fallback(target: date, output_dir: Path = ARCHIVE_DIR) -> dict:
    events = _events_for_date(target)
    grouped: dict[str, list[dict]] = defaultdict(list)
    for event in events:
        label = f"{event.get('competition_label') or ''} {event.get('tournament_name') or ''}".casefold()
        tour = "CHALLENGER" if "challenger" in label else "ATP" if "atp" in label else None
        if tour:
            grouped[tour].append(event)

    existing = load_official_results(output_dir, start_date=target - timedelta(days=1), end_date=target + timedelta(days=1))
    aliases = _tdi_aliases()
    added: list[dict] = []
    diagnostics = {"events": len(events), "tdi_matches_found": 0, "fallback_events": 0, "fallback_rows_added": 0, "atp_pages_fetched": {}}

    for tour, tour_events in grouped.items():
        tour_results = [row for row in existing if row.get("tour") == tour]
        tdi_results = [row for row in tour_results if row.get("source") == "TDI"]
        fallback_results = [row for row in tour_results if row.get("source") != "TDI"]
        missing = []
        for event in tour_events:
            candidates = _tdi_candidates(event, tdi_results, aliases)
            if len(candidates) == 1:
                diagnostics["tdi_matches_found"] += 1
                continue
            # A previous ATP Tour fallback is already a resolved result. Do not
            # re-query ATP Tour on every subsequent pipeline run for the same event.
            existing_fallback = find_match_candidates(event, fallback_results)
            if len(existing_fallback) == 1:
                diagnostics["existing_fallback_matches"] = diagnostics.get("existing_fallback_matches", 0) + 1
                continue
            missing.append(event)
        if not missing:
            continue

        diagnostics["fallback_events"] += len(missing)
        # This is the only point that contacts ATP Tour (atptour.com), and it is reached only
        # when one or more specific events have no unique TDI CSV match.
        atp_results = fetch_atp_results_for_date(target, tour, missing)
        diagnostics["atp_pages_fetched"][tour] = len(atp_results)
        for event in missing:
            candidates = find_match_candidates(event, atp_results)
            if len(candidates) != 1:
                continue
            added.append(_csv_row(event, candidates[0], tour))

    if added:
        output_dir.mkdir(parents=True, exist_ok=True)
        output = output_dir / f"atp-{target.year}.csv"
        old_rows: list[dict] = []
        fields = list(CSV_FIELDS)
        if output.exists():
            with output.open("r", encoding="utf-8-sig", newline="") as handle:
                reader = csv.DictReader(handle)
                old_rows = list(reader)
                fields = list(dict.fromkeys((reader.fieldnames or []) + CSV_FIELDS))
        existing_ids = {str(row.get("source_match_id") or "") for row in old_rows}
        existing_pairs = {
            (str(row.get("match_date") or ""), str(row.get("player_a") or "").casefold(), str(row.get("player_b") or "").casefold())
            for row in old_rows
        }
        for row in added:
            pair = (row["match_date"], row["player_a"].casefold(), row["player_b"].casefold())
            if row["source_match_id"] in existing_ids or pair in existing_pairs:
                continue
            old_rows.append(row)
            existing_ids.add(row["source_match_id"])
            existing_pairs.add(pair)
            diagnostics["fallback_rows_added"] += 1
        temporary = output.with_suffix(".csv.tmp")
        with temporary.open("w", encoding="utf-8-sig", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=fields, extrasaction="ignore")
            writer.writeheader()
            writer.writerows(old_rows)
        temporary.replace(output)

    diagnostics["date"] = target.isoformat()
    diagnostics["output"] = str(output_dir / f"atp-{target.year}.csv")
    return diagnostics


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--date", help="Match date YYYY-MM-DD; default is yesterday in Europe/Warsaw")
    parser.add_argument("--output-dir", default=str(ARCHIVE_DIR))
    args = parser.parse_args()
    target = date.fromisoformat(args.date) if args.date else datetime.now(WARSAW).date() - timedelta(days=1)
    result = export_fallback(target, Path(args.output_dir))
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    raise SystemExit(main())
