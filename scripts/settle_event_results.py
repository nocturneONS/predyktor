"""Populate official final results on canonical tennis_events, independently of predictions."""
from __future__ import annotations

import argparse
import json
import logging
import os
import sys
from pathlib import Path
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from src.settlement import (
    ATP_ROOT, fetch_text, fetch_wta_results, find_match_candidates,
    parse_atp_archive_cards, parse_atp_current_event_cards,
    parse_atp_results_page, _oriented_result, tournament_name_matches,
)

LOG = logging.getLogger("predyktor.event_results")
WARSAW = ZoneInfo("Europe/Warsaw")


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--date", dest="match_date", help="Local Europe/Warsaw match date; defaults to yesterday.")
    return parser.parse_args()


def event_tour(row: dict) -> str | None:
    label = f"{row.get('competition_label') or ''} {row.get('tournament_name') or ''}".casefold()
    if "challenger" in label:
        return "CHALLENGER"
    if "wta" in label:
        return "WTA"
    if "atp" in label:
        return "ATP"
    return None


def fetch_atp_results_for_date(target_date: date, tour: str, events: list[dict]) -> list[dict]:
    """Fetch official ATP event pages for the full date, then match by city/date/players."""
    year = target_date.year
    tournament_type = "ch" if tour == "CHALLENGER" else "atpgs"
    archive_url = f"{ATP_ROOT}/en/scores/results-archive?{urlencode({'tournamentType': tournament_type, 'year': year})}"
    archive_html = fetch_text(archive_url)
    cards = parse_atp_archive_cards(archive_html, year)
    try:
        current_html = fetch_text(f"{ATP_ROOT}/en/scores/current")
        cards.extend(parse_atp_current_event_cards(current_html, year))
    except Exception as exc:
        LOG.warning("ATP current scores hub unavailable: %s", exc)

    unique_cards = {card["url"]: card for card in cards}
    selected = []
    for card in unique_cards.values():
        start, end = card.get("date_start"), card.get("date_end")
        if start and end and start - timedelta(days=1) <= target_date <= end + timedelta(days=1):
            selected.append(card)
    if not selected:
        selected = [
            card for card in unique_cards.values()
            if any(
                tournament_name_matches(
                    str(event.get("tournament_name") or event.get("competition_label") or ""),
                    str(card.get("text") or ""),
                    card.get("slug"),
                )
                for event in events
            )
        ]
    if len(selected) > 40:
        raise RuntimeError(f"Too many official ATP event pages for {target_date}: {len(selected)}")

    results = []
    for card in selected:
        page_html = fetch_text(card["url"])
        results.extend(parse_atp_results_page(page_html, tour, card["event_id"], year, card["url"]))
    unique_results = {item["source_match_id"]: item for item in results}
    date_counts = {}
    for item in unique_results.values():
        key = item["match_date"].isoformat()
        date_counts[key] = date_counts.get(key, 0) + 1
    LOG.info("ATP %s %s: fetched %d pages, parsed %d results; dates=%s", tour, target_date, len(selected), len(unique_results), date_counts)
    # Keep the whole set from the selected event pages. find_match_candidates
    # applies the strict +/-1 day boundary for each canonical event.
    return list(unique_results.values())


def result_payload(result: dict, oriented: dict, fetched_at: str) -> dict:
    return {
        "source": result.get("source"),
        "source_match_id": result.get("source_match_id"),
        "source_url": result.get("source_url"),
        "source_status": result.get("source_status"),
        "tournament": result.get("tournament"),
        "tournament_slug": result.get("tournament_slug"),
        "match_date": result["match_date"].isoformat(),
        "player_a": oriented["player_a"],
        "player_b": oriented["player_b"],
        "winner_side": oriented.get("winner_side"),
        "winner_name": oriented.get("winner_name"),
        "score_raw": oriented.get("score_raw"),
        "set_score_a": oriented.get("set_score_a"),
        "set_score_b": oriented.get("set_score_b"),
        "result_type": oriented.get("result_type"),
        "fetched_at": fetched_at,
    }


def main() -> int:
    args = parse_args()
    target_date = date.fromisoformat(args.match_date) if args.match_date else datetime.now(WARSAW).date() - timedelta(days=1)
    start = datetime.combine(target_date, datetime.min.time(), WARSAW).astimezone(timezone.utc)
    end = datetime.combine(target_date + timedelta(days=1), datetime.min.time(), WARSAW).astimezone(timezone.utc)
    database_url = os.environ["NEON_DATABASE_URL"]

    with psycopg.connect(database_url, row_factory=dict_row, connect_timeout=30) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """SELECT e.id, e.scheduled_at AS kickoff_utc, e.tournament_name,
                          e.competition_label, e.status, e.metadata,
                          pa.display_name AS player_a, pb.display_name AS player_b
                   FROM tennis_events e
                   JOIN tennis_players pa ON pa.id=e.player_a_id
                   JOIN tennis_players pb ON pb.id=e.player_b_id
                   WHERE e.scheduled_at >= %s AND e.scheduled_at < %s
                   ORDER BY e.scheduled_at""",
                (start, end),
            )
            events = cur.fetchall()

        grouped = defaultdict(list)
        for event in events:
            tour = event_tour(event)
            if tour:
                grouped[tour].append(event)

        official: dict[str, list[dict]] = {}
        source_errors: dict[str, str] = {}
        if grouped.get("WTA"):
            try:
                official["WTA"] = fetch_wta_results(target_date, target_date)
            except Exception as exc:
                source_errors["WTA"] = str(exc)
                LOG.exception("WTA source unavailable")
        for tour in ("ATP", "CHALLENGER"):
            rows = grouped.get(tour, [])
            if not rows:
                continue
            try:
                official[tour] = fetch_atp_results_for_date(target_date, tour, rows)
            except Exception as exc:
                source_errors[tour] = str(exc)
                LOG.exception("%s source unavailable", tour)

        metrics = {
            "date": target_date.isoformat(),
            "events_in_db": len(events),
            "supported_events": sum(len(rows) for rows in grouped.values()),
            "official_results": {tour: len(rows) for tour, rows in official.items()},
            "source_errors": source_errors,
            "matched": 0,
            "unresolved": 0,
            "already_had_result": 0,
            "ambiguous": 0,
            "no_result": 0,
        }
        fetched_at = datetime.now(timezone.utc).isoformat()
        for tour, rows in grouped.items():
            results = official.get(tour, [])
            for event in rows:
                metadata = event.get("metadata") or {}
                existing = metadata.get("result") if isinstance(metadata, dict) else None
                if existing and existing.get("source_match_id"):
                    metrics["already_had_result"] += 1
                    continue
                lookup = {
                    "tour": tour,
                    "tourney_name": event.get("tournament_name") or event.get("competition_label") or "",
                    "kickoff_utc": event["kickoff_utc"],
                    "player_a": event["player_a"],
                    "player_b": event["player_b"],
                }
                if tour in source_errors:
                    metrics["unresolved"] += 1
                    continue
                candidates = find_match_candidates(lookup, results)
                if len(candidates) != 1:
                    metrics["unresolved"] += 1
                    metrics["ambiguous" if candidates else "no_result"] += 1
                    if not candidates and metrics["no_result"] <= 8:
                        same_day = [
                            item for item in results
                            if abs((item["match_date"] - event["kickoff_utc"].date()).days) <= 1
                        ][:4]
                        LOG.warning(
                            "No unique result for %s / %s - %s; nearby official sample=%s",
                            event.get("tournament_name"), event.get("player_a"), event.get("player_b"),
                            [(item.get("tournament_slug"), item.get("player_a"), item.get("player_b"), item.get("match_date")) for item in same_day],
                        )
                    continue
                result = candidates[0]
                oriented = _oriented_result(lookup, result)
                result_type = oriented.get("result_type")
                if result_type not in ("regular", "walkover", "retirement") or not oriented.get("winner_side"):
                    metrics["unresolved"] += 1
                    continue
                payload = result_payload(result, oriented, fetched_at)
                new_metadata = {**metadata, "result": payload}
                with conn.cursor() as cur:
                    cur.execute(
                        """UPDATE tennis_events
                           SET status='finished', metadata=%s, updated_at=now()
                           WHERE id=%s
                             AND COALESCE(metadata->'result'->>'source_match_id','') = ''""",
                        (Jsonb(new_metadata), event["id"]),
                    )
                    if cur.rowcount == 1:
                        metrics["matched"] += 1
                    else:
                        metrics["already_had_result"] += 1
        conn.commit()

    print(json.dumps(metrics, ensure_ascii=False, indent=2))
    return 0 if not source_errors else 2


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    raise SystemExit(main())
