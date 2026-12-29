#!/usr/bin/env python3
"""Append verified ATP/Challenger results from TNS when TDI has no unique match.

TDI remains the primary archive source. This exporter is invoked only after the
TDI batches finish and never contacts atptour.com.
"""
from __future__ import annotations

import argparse
import csv
import json
import logging
import sys
import re
import time
from datetime import date, datetime, timedelta
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from scripts.archive_atp_fallback import _events_for_date
from src.results_archive import load_official_results
from src.settlement import (
    find_match_candidates,
    normalize_name,
    parse_next_gen_score_sets,
    parse_score_sets,
)

LOG = logging.getLogger("predyktor.atp_tns_archive")
TNS_API = "https://gettennisscore.com/v2/public/results"
ARCHIVE_DIR = ROOT / "data" / "archives"
CSV_FIELDS = [
    "match_date", "tour", "tournament", "city", "country", "surface",
    "source_match_id", "source_provider", "player_a", "player_b", "winner",
    "score", "sets_a", "sets_b", "result_type", "duration",
    "winner_odds", "loser_odds", "winner_mto", "loser_mto",
]
class TNSNotFoundError(RuntimeError):
    """The TNS archive has no result page for a circuit/date combination."""


FINAL_STATUSES = {"finished", "complete", "completed", "final", "retired", "walkover",
                  "cancelled", "canceled", "abandoned", "not_played"}


def _fetch_json(url: str, *, max_attempts: int = 3, backoff_seconds: float = 1.0) -> dict:
    """Fetch one TNS page, retrying transient transport and server failures only."""
    request = Request(url, headers={
        "User-Agent": "PREDYKTOR-results-archive/1.0 (+https://nocturneons.github.io/predyktor-www/)",
        "Accept": "application/json",
        "Referer": "https://gettennisscore.com/",
    })
    last_error = None
    for attempt in range(1, max_attempts + 1):
        try:
            with urlopen(request, timeout=25) as response:
                status = int(getattr(response, "status", 200))
                if status != 200:
                    if status in {429, 500, 502, 503, 504}:
                        raise RuntimeError(f"Transient TNS HTTP {status}: {url}")
                    raise RuntimeError(f"TNS HTTP {status}: {url}")
                payload = json.loads(response.read().decode("utf-8"))
            if not isinstance(payload, dict):
                raise RuntimeError(f"Unexpected TNS payload type for {url}")
            return payload
        except HTTPError as exc:
            if exc.code == 404:
                raise TNSNotFoundError(f"TNS has no results page for {url}") from exc
            if exc.code not in {429, 500, 502, 503, 504}:
                raise RuntimeError(f"TNS results request failed for {url}: {exc}") from exc
            last_error = exc
            retry_after = exc.headers.get("Retry-After") if exc.headers else None
            try:
                delay = min(30.0, max(0.0, float(retry_after))) if retry_after else backoff_seconds * (2 ** (attempt - 1))
            except (TypeError, ValueError):
                delay = backoff_seconds * (2 ** (attempt - 1))
        except (URLError, TimeoutError, OSError, json.JSONDecodeError) as exc:
            last_error = exc
            delay = backoff_seconds * (2 ** (attempt - 1))
        except RuntimeError as exc:
            if not str(exc).startswith("Transient TNS HTTP "):
                raise
            last_error = exc
            delay = backoff_seconds * (2 ** (attempt - 1))
        if attempt < max_attempts:
            LOG.warning("Transient TNS failure (attempt %d/%d); retrying in %.1fs: %s",
                        attempt, max_attempts, delay, last_error)
            time.sleep(delay)
    raise RuntimeError(
        f"TNS results request failed after {max_attempts} attempts for {url}: {last_error}"
    ) from last_error

def fetch_tns_matches(target: date, circuit: str) -> list[dict]:
    """Read every page for one circuit; page objects contain complete match summaries."""
    matches: list[dict] = []
    page = 1
    while page <= 50:
        url = f"{TNS_API}/{target.isoformat()}/pages/{quote(circuit)}/{page}"
        try:
            payload = _fetch_json(url)
        except TNSNotFoundError as exc:
            # A missing first page means this circuit has no results for the
            # requested date. A missing later page is treated as end-of-pages.
            # In both cases continue safely; export_tns_fallback still queries
            # the other circuit independently.
            LOG.info("TNS page unavailable; treating circuit/date as empty/end: %s", exc)
            break
        page_matches = payload.get("matches")
        if not isinstance(page_matches, list):
            raise RuntimeError(f"TNS response has no matches array: {url}")
        matches.extend(item for item in page_matches if isinstance(item, dict))
        total = int(payload.get("total") or 0)
        page_size = len(page_matches)
        if not page_matches or len(matches) >= total or (page_size < 50 and total <= len(matches)):
            break
        page += 1
    if page > 50:
        raise RuntimeError(f"TNS pagination exceeded safety limit for {target} {circuit}")
    return matches


def _match_result(match: dict, expected_circuit: str, target: date) -> dict | None:
    if str(match.get("circuit") or "").casefold() != expected_circuit.casefold():
        return None
    if str(match.get("date") or "") != target.isoformat():
        return None
    status = str(match.get("status") or "").strip().casefold().replace(" ", "_")
    if status not in FINAL_STATUSES:
        return None

    home, away = match.get("home"), match.get("away")
    if not isinstance(home, dict) or not isinstance(away, dict):
        return None
    player_a = str(home.get("name") or "").strip()
    player_b = str(away.get("name") or "").strip()
    if not player_a or not player_b or normalize_name(player_a) == normalize_name(player_b):
        return None

    outcome = str(match.get("outcome") or "normal").strip().casefold().replace("-", "_")
    if outcome in {"cancelled", "canceled", "abandoned", "not_played", "postponed"} or status in {
        "cancelled", "canceled", "abandoned", "not_played"
    }:
        result_type, winner_side = "cancelled", None
    elif outcome in {"retirement", "retired", "ret"}:
        result_type = "retirement"
        winner_side = {"home": "A", "away": "B"}.get(str(match.get("winner") or "").casefold())
    elif outcome in {"walkover", "walk_over", "wo"} or status == "walkover":
        result_type = "walkover"
        winner_side = {"home": "A", "away": "B"}.get(str(match.get("winner") or "").casefold())
    else:
        result_type = "regular"
        winner_side = {"home": "A", "away": "B"}.get(str(match.get("winner") or "").casefold())

    if result_type != "cancelled" and winner_side is None:
        return None

    sets = match.get("sets") if isinstance(match.get("sets"), list) else []
    score_parts = []
    for item in sets:
        if not isinstance(item, dict):
            continue
        h, a = item.get("home"), item.get("away")
        if not isinstance(h, (int, float)) or not isinstance(a, (int, float)):
            continue
        part = f"{int(h)}-{int(a)}"
        htb, atb = item.get("homeTB"), item.get("awayTB")
        if isinstance(htb, (int, float)) and isinstance(atb, (int, float)):
            part += f"({int(htb)}-{int(atb)})"
        score_parts.append(part)
    score_raw = " ".join(score_parts)

    tournament = str(match.get("tournament") or "").strip()
    is_next_gen = "next gen" in tournament.casefold()
    score_for_sets = re.sub(r"\([^)]*\)", "", score_raw)
    set_score = parse_next_gen_score_sets(score_for_sets) if is_next_gen else parse_score_sets(score_for_sets)
    if result_type == "regular" and not set_score:
        return None

    match_id = str(match.get("id") or "").strip()
    if not match_id:
        return None
    tour = "Challenger" if expected_circuit.casefold() == "challenger" else "ATP"
    return {
        "match_date": target,
        "tour": tour,
        "tournament": tournament,
        "city": "",
        "country": "",
        "surface": str(match.get("surface") or ""),
        "source_match_id": f"TNS:{match_id}",
        "source_provider": "TNS",
        "player_a": player_a,
        "player_b": player_b,
        "winner": player_a if winner_side == "A" else player_b if winner_side == "B" else "",
        "score": score_raw,
        "sets_a": set_score[0] if set_score else "",
        "sets_b": set_score[1] if set_score else "",
        "result_type": result_type,
        "duration": "",
        "winner_odds": "",
        "loser_odds": "",
        "winner_mto": "",
        "loser_mto": "",
    }



def _same_player_pair_loose(left_a: object, left_b: object, right_a: object, right_b: object) -> bool:
    """Compare provider player labels while respecting first-name initials and name order.

    This mirrors the safe identity fallback used by settlement.py, but TNS does
    not carry the ATP event slug. We therefore require the exact target date,
    a unique fixture pair and the event's competition grouping before accepting.
    """
    def tokens(value: object) -> list[str]:
        return normalize_name(value).split()

    def one_player(a: object, b: object) -> bool:
        aa, bb = tokens(a), tokens(b)
        if not aa or not bb:
            return False
        if sorted(aa) == sorted(bb):
            return True

        # Treat one-token or initial+surname variants as abbreviated labels.
        short, full = (aa, bb) if len(aa) <= len(bb) else (bb, aa)
        substantive_short = [t for t in short if len(t) > 1]
        initials = [t for t in short if len(t) == 1]
        if len(substantive_short) != 1:
            return False
        surname = substantive_short[0]
        if surname not in full:
            return False
        remaining = list(full)
        remaining.remove(surname)
        cursor = 0
        for initial in initials:
            match_index = next((i for i in range(cursor, len(remaining))
                                if remaining[i].startswith(initial)), None)
            if match_index is None:
                return False
            cursor = match_index + 1
        return True

    return (
        one_player(left_a, right_a) and one_player(left_b, right_b)
    ) or (
        one_player(left_a, right_b) and one_player(left_b, right_a)
    )


def _tns_candidates_for_event(event: dict, rows: list[dict]) -> list[dict]:
    """Return unique TNS result for a DB fixture without relying on strict name equality.

    Events are already date-scoped by _events_for_date. Compare both player
    identities independently; never pick between multiple TNS candidates.
    """
    event_day = event.get("kickoff_utc")
    if isinstance(event_day, datetime):
        event_day = event_day.date()
    elif isinstance(event_day, str):
        try:
            event_day = date.fromisoformat(event_day[:10])
        except ValueError:
            return []
    if not isinstance(event_day, date):
        return []
    candidates = [
        row for row in rows
        if isinstance(row.get("match_date"), date)
        and abs((row["match_date"] - event_day).days) <= 1
        and _same_player_pair_loose(
            event.get("player_a"), event.get("player_b"),
            row.get("player_a"), row.get("player_b")
        )
    ]
    return candidates


def export_tns_fallback(target: date, output_dir: Path = ARCHIVE_DIR) -> dict:
    events = _events_for_date(target)
    atp_events = []
    for event in events:
        label = f"{event.get('competition_label') or ''} {event.get('tournament_name') or ''}".casefold()
        if "challenger" in label or "atp" in label:
            atp_events.append(event)

    # Read the annual archive after TDI has finished. A unique TDI match always wins.
    existing = load_official_results(
        output_dir, start_date=target - timedelta(days=1), end_date=target + timedelta(days=1)
    )
    tdi_results = [row for row in existing if row.get("source") == "TDI"]
    tns_matches = []
    empty_circuits = []
    # Provider pages may place a completed/cancelled fixture on the
    # calendar day adjacent to the bookmaker kickoff. Fetch the surrounding
    # dates, then retain only unique exact two-player pairs for DB events.
    tns_dates = tuple(
        day for day in (target - timedelta(days=1), target, target + timedelta(days=1))
        if day.year == target.year
    )
    for circuit in ("atp", "challenger"):
        circuit_count = 0
        for tns_date in tns_dates:
            circuit_matches = fetch_tns_matches(tns_date, circuit)
            circuit_count += len(circuit_matches)
            tns_matches.extend(circuit_matches)
        if circuit_count == 0:
            empty_circuits.append(circuit)
    parsed = []
    for match in tns_matches:
        circuit = str(match.get("circuit") or "")
        if circuit.casefold() not in {"atp", "challenger"}:
            continue
        row = _match_result(match, circuit, target)
        if row:
            parsed.append(row)

    added = []
    diagnostics = {
        "date": target.isoformat(), "events": len(atp_events),
        "tns_matches": len(tns_matches), "tns_final_singles": len(parsed),
        "tns_empty_circuits": empty_circuits,
        "tdi_matches_preferred": 0, "tns_matches_added": 0,
        "unmatched_or_ambiguous": 0,
    }
    for event in atp_events:
        tdi_candidates = find_match_candidates(event, tdi_results)
        if len(tdi_candidates) == 1:
            diagnostics["tdi_matches_preferred"] += 1
            continue
        # TNS uses full name orderings that often differ from the bookmaker/event
        # feed (e.g. "Pavel Lagutin" vs "Lagutin Pavel"). The common settlement
        # matcher is deliberately strict for tournament-slug-scoped sources;
        # TNS is matched against the already date-scoped fixture pair here.
        candidates = _tns_candidates_for_event(event, parsed)
        if len(candidates) != 1:
            diagnostics["unmatched_or_ambiguous"] += 1
            continue
        added.append(candidates[0])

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
            (str(row.get("match_date") or ""), normalize_name(row.get("player_a")),
             normalize_name(row.get("player_b")))
            for row in old_rows
        }
        for row in added:
            pair = (row["match_date"].isoformat(), normalize_name(row["player_a"]), normalize_name(row["player_b"]))
            reverse_pair = (pair[0], pair[2], pair[1])
            if row["source_match_id"] in existing_ids or pair in existing_pairs or reverse_pair in existing_pairs:
                continue
            old_rows.append(row)
            existing_ids.add(row["source_match_id"])
            existing_pairs.add(pair)
            diagnostics["tns_matches_added"] += 1
        temporary = output.with_suffix(".csv.tmp")
        with temporary.open("w", encoding="utf-8-sig", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=fields, extrasaction="ignore")
            writer.writeheader()
            writer.writerows(old_rows)
        temporary.replace(output)

    diagnostics["output"] = str(output_dir / f"atp-{target.year}.csv")
    return diagnostics


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--date", required=True, help="Match date YYYY-MM-DD")
    parser.add_argument("--output-dir", default=str(ARCHIVE_DIR))
    args = parser.parse_args()
    result = export_tns_fallback(date.fromisoformat(args.date), Path(args.output_dir))
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    raise SystemExit(main())
