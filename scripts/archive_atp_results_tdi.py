#!/usr/bin/env python3
"""Experimental ATP TDI archive exporter; bounded, diagnostic and append-safe."""
from __future__ import annotations

import argparse
import csv
import hashlib
import os
import subprocess
import unicodedata
from html.parser import HTMLParser

import psycopg
from psycopg.rows import dict_row
import json
import logging
import re
import sys
import time
from datetime import date, datetime, timedelta
from pathlib import Path
from urllib.parse import urljoin
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from src.settlement import TreeParser, classes, descendants, fetch_text, parse_score_sets

LOG = logging.getLogger("predyktor.atp_tdi_archive")
TDI_ROOT = "https://results.tennisdata.com"
BASE_FIELDS = [
    "match_date", "tour", "tournament", "city", "country", "surface", "source_match_id", "source_provider", "player_a",
    "player_b", "winner", "score", "sets_a", "sets_b", "result_type",
    "duration", "winner_odds", "loser_odds", "winner_mto", "loser_mto",
]
SUMMARY_METRIC_LABELS = [
    "Total Points Won", "Total Service Points Won", "Total Return Points Won",
    "Service Games Played", "Service Games Won", "Aces", "Double Faults",
    "Break Points Faced", "Break Points Saved", "Return Games Played",
    "Return Games Won", "Break Points Created", "Break Points Won",
    "Total Forced Errors", "Total Unforced Errors", "Total Errors",
    "Total Winners", "Performance Rating (0-10)", "Serve Shot Quality (0-10)",
    "Return Shot Quality (0-10)", "Backhand Shot Quality (0-10)",
    "Forehand Shot Quality (0-10)", "Shots In Attack", "Conversion Score",
    "Steal Score",
]


PERCENT_METRIC_LABELS = {
    "Conversion Score", "Shots In Attack", "Steal Score",
}


def _metric_slug(label: str, unit: str = "") -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", str(label).casefold()).strip("_")
    slug = re.sub(r"_quality_0_10$", "_quality", slug)
    slug = re.sub(r"_rating_0_10$", "_rating", slug)
    if unit == "%":
        slug += "_pct"
    elif unit:
        slug += "_" + re.sub(r"[^a-z0-9]+", "_", str(unit).casefold()).strip("_")
    return slug or "unknown"


def _metric_columns(labels, percent_labels=None) -> list[str]:
    percent_labels = set(percent_labels or ())
    columns = []
    for label in sorted(set(labels)):
        slug = _metric_slug(label, "%" if label in percent_labels else "")
        columns.extend([f"stat_{slug}_a", f"stat_{slug}_b"])
    return columns


FIELDS = BASE_FIELDS + _metric_columns(SUMMARY_METRIC_LABELS, PERCENT_METRIC_LABELS)


def _csv_row(row: dict, labels: list[str], percent_labels=None) -> dict:
    output = {key: row.get(key, "") for key in BASE_FIELDS}
    stats = row.get("_summary_stats") or {}
    percent_labels = set(percent_labels or ())
    for label in labels:
        metric = stats.get(label) or {}
        unit = metric.get("unit") or ("%" if label in percent_labels else "")
        slug = _metric_slug(label, unit)
        output[f"stat_{slug}_a"] = metric.get("player_a", "")
        output[f"stat_{slug}_b"] = metric.get("player_b", "")
    return output
MONTHS = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12,
    "sty": 1, "lut": 2, "kwi": 4, "maj": 5, "cze": 6, "lip": 7,
    "sie": 8, "wrz": 9, "paź": 10, "lis": 11, "gru": 12,
}


def parse_date(text: str) -> date | None:
    m = re.search(r"\b(\d{1,2})/(\d{1,2})/(\d{4})\b", text)
    if m:
        try:
            return date(int(m.group(3)), int(m.group(2)), int(m.group(1)))
        except ValueError:
            pass
    m = re.search(r"\b(\d{1,2})\s+([A-Za-ząćęłńóśźż]{3,})\s+(\d{4})\b", text, re.I)
    if m:
        month = MONTHS.get(m.group(2).casefold()[:3])
        if month:
            try:
                return date(int(m.group(3)), month, int(m.group(1)))
            except ValueError:
                pass
    return None


def _text(parser: TreeParser, tag: str) -> list[str]:
    return [node.text().strip() for node in descendants(parser.root, tag=tag) if node.text().strip()]


def _has_walkover_marker(parser: TreeParser) -> bool:
    """Recognize explicit walkover/forfeit markers rendered beside a player."""
    marker_pattern = re.compile(
        r"\b(?:walk\s*[- ]?over|w\.?o\.?|forfeit(?:ed)?|defaulted)\b",
        re.I,
    )
    for node in parser.root.walk():
        if not isinstance(node, type(parser.root)):
            continue
        attributes = " ".join(
            str(node.attrs.get(key) or "")
            for key in ("aria-label", "title", "data-status", "data-tooltip", "class")
        )
        if marker_pattern.search(attributes):
            return True
    return False


def _emphasized_player_names(parser: TreeParser, players: list[str]) -> list[str]:
    """Return player names rendered as the emphasized winner label."""
    found = []
    for node in descendants(parser.root, tag="span"):
        name = node.text().strip()
        node_classes = classes(node)
        if (name in players and "font-bold" in node_classes
                and "text-muted-foreground" not in node_classes and name not in found):
            found.append(name)
    return found


def extract_tables(parser: TreeParser) -> list[dict]:
    output = []
    for table in descendants(parser.root, tag="table"):
        rows = []
        for tr in descendants(table, tag="tr"):
            cells = [cell.text().strip() for cell in tr.children
                     if getattr(cell, "tag", None) in ("th", "td")]
            if cells:
                rows.append(cells)
        if rows:
            output.append({"rows": rows})
    return output


def _parse_completed_date(parser: TreeParser) -> tuple[date | None, str]:
    paragraphs = _text(parser, "p")
    completed = next((value for value in paragraphs if "Completed on" in value), "")
    date_match = re.search(r"Completed on\s+(\d{1,2}\s+[A-Za-z]{3}\s+\d{4})", completed, re.I)
    if date_match:
        try:
            return datetime.strptime(date_match.group(1), "%d %b %Y").date(), completed
        except ValueError:
            pass
    # Fallback across all visible text and common ISO/US date forms.
    whole = parser.root.text()
    parsed = parse_date(completed or whole)
    if parsed:
        return parsed, completed
    for pattern, fmt in ((r"\b(\d{4}-\d{2}-\d{2})\b", "%Y-%m-%d"),
                         (r"\b(\d{1,2})/(\d{1,2})/(\d{4})\b", "%m/%d/%Y")):
        m = re.search(pattern, whole)
        if m:
            try:
                value = m.group(1) if fmt != "%m/%d/%Y" else m.group(0)
                return datetime.strptime(value, fmt).date(), completed
            except ValueError:
                continue
    return None, completed


def _completed_set_pair(a: int, b: int, *, next_gen: bool = False) -> bool:
    if next_gen:
        return (a == 4 and b <= 3) or (b == 4 and a <= 3) or (a == 5 and b == 4) or (b == 5 and a == 4)
    return ((a >= 6 and a - b >= 2) or (a == 7 and b in (5, 6))
            or (b >= 6 and b - a >= 2) or (b == 7 and a in (5, 6)))


def _has_incomplete_final_set(score: str, *, next_gen: bool = False) -> bool:
    pairs = re.findall(r"(?<!\d)(\d{1,2})\s*[-:]\s*(\d{1,2})(?!\d)", score or "")
    if len(pairs) < 2:
        return False
    try:
        a, b = map(int, pairs[-1])
    except (TypeError, ValueError):
        return False
    return not _completed_set_pair(a, b, next_gen=next_gen)


def _expected_game_count(score: str) -> int:
    pairs = re.findall(r"(?<!\d)(\d{1,2})\s*[-:]\s*(\d{1,2})(?!\d)", score or "")
    return sum(int(a) + int(b) for a, b in pairs)


def _parse_set_counts(score: str, *, next_gen: bool = False) -> tuple[int, int] | None:
    if not next_gen:
        return parse_score_sets(score)
    pairs = re.findall(r"(?<!\d)(\d{1,2})\s*[-:]\s*(\d{1,2})(?!\d)", score or "")
    if not pairs:
        return None
    sets_a = sets_b = 0
    for raw_a, raw_b in pairs:
        a, b = int(raw_a), int(raw_b)
        if _completed_set_pair(a, b, next_gen=True):
            if a > b:
                sets_a += 1
            else:
                sets_b += 1
    return sets_a, sets_b

def _classify_tour(tournament: str) -> str:
    key = re.sub(r"[^a-z0-9]+", " ", str(tournament or "").casefold()).strip()
    known_events = {
        "next gen atp finals": "ATP",
        "bangkok open 3": "Challenger",
        "corcovado tennis open": "Challenger",
        "empire trnava open 2": "Challenger",
        "kjobenhavn open": "Challenger",
        "la paz open": "Challenger",
        "monastir open 3": "Challenger",
    }
    return known_events.get(key, "Unknown")


def _name_tokens(value: str) -> set[str]:
    # Generic words such as "Player" must not make unrelated doubles rows
    # look like a participant match.
    ignored = {"player", "team", "unknown"}
    return {
        token for token in re.findall(r"[a-z0-9]+", str(value or "").casefold())
        if len(token) >= 3 and token not in ignored
    }


def _point_table_matches_players(table: dict, players: list[str]) -> bool:
    rows = table.get("rows") or []
    if len(rows) < 2:
        return False
    headers = [re.sub(r"[^a-z]", "", str(value).casefold()) for value in rows[0]]
    try:
        winner_index = headers.index("winner")
    except ValueError:
        return False
    participant_tokens = set().union(*(_name_tokens(name) for name in players))
    labels = [str(row[winner_index]).strip() for row in rows[1:]
              if len(row) > winner_index and str(row[winner_index]).strip()]
    if not labels:
        return False
    matched = sum(bool(_name_tokens(label) & participant_tokens) for label in labels)
    return matched >= max(1, int(len(labels) * 0.8 + 0.999))


def _clock_seconds(value: str) -> int | None:
    raw = str(value or "").strip()
    for fmt in ("%I:%M:%S %p", "%I:%M %p", "%H:%M:%S", "%H:%M"):
        try:
            parsed = datetime.strptime(raw, fmt)
            return parsed.hour * 3600 + parsed.minute * 60 + parsed.second
        except ValueError:
            continue
    return None


def _duration_from_point_tables(point_tables: list[dict]) -> tuple[str, int | None]:
    times = []
    for table in point_tables:
        rows = table.get("rows") or []
        if not rows:
            continue
        headers = [re.sub(r"[^a-z]", "", str(value).casefold()) for value in rows[0]]
        try:
            time_index = headers.index("time")
        except ValueError:
            continue
        for row in rows[1:]:
            if len(row) > time_index:
                seconds = _clock_seconds(row[time_index])
                if seconds is not None:
                    times.append(seconds)
    if len(times) < 2:
        return "", None
    elapsed = times[-1] - times[0]
    if elapsed < 0:
        elapsed += 24 * 60 * 60
    return f"{elapsed // 60}.{elapsed % 60:02d}", elapsed



# TDI Summary values are embedded in Next.js Flight payloads in the initial
# HTML document (no separate Summary request is required).
SUMMARY_LABEL_ALIASES = {
    "returnGamesWon": "Return Games Won",
    "Break Points": "Break Points Created",
    "Forced Errors": "Total Forced Errors",
    "Unforced Errors": "Total Unforced Errors",
    "totalErrors": "Total Errors",
    "Winners": "Total Winners",
    "Performance Rating": "Performance Rating (0-10)",
    "Shot Quality Serve": "Serve Shot Quality (0-10)",
    "Shot Quality Return": "Return Shot Quality (0-10)",
    "Shot Quality Backhand": "Backhand Shot Quality (0-10)",
    "Shot Quality Forehand": "Forehand Shot Quality (0-10)",
}


def _next_flight_text(html: str) -> str:
    """Decode all Next.js Flight text chunks from the initial HTML response."""
    chunks = []
    pattern = re.compile(r'self\.__next_f\.push\(\[1,("(?:\\.|[^"\\])*")\]\)')
    for match in pattern.finditer(html):
        try:
            chunks.append(json.loads(match.group(1)))
        except (json.JSONDecodeError, TypeError):
            continue
    return "\n".join(chunks)


def _balanced_json_value(text: str, start: int) -> str | None:
    """Return one balanced JSON array/object beginning at start."""
    if start >= len(text) or text[start] not in "[{":
        return None
    depth = 0
    in_string = False
    escaped = False
    for index in range(start, len(text)):
        char = text[index]
        if in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
        else:
            if char == '"':
                in_string = True
            elif char in "[{":
                depth += 1
            elif char in "]}":
                depth -= 1
                if depth == 0:
                    return text[start:index + 1]
    return None


def _summary_numeric_pairs(value) -> list[tuple[int | float, str]]:
    """Find the two displayed numeric values in a Summary metric component."""
    found = []
    if isinstance(value, dict):
        for child in value.values():
            found.extend(_summary_numeric_pairs(child))
    elif isinstance(value, list):
        if (len(value) == 2 and isinstance(value[0], (int, float))
                and not isinstance(value[0], bool) and isinstance(value[1], str)):
            found.append((value[0], value[1]))
        else:
            for child in value:
                found.extend(_summary_numeric_pairs(child))
    return found


def _duration_from_flight_points(html: str) -> str:
    """Calculate match duration from every point in TDI full PBP Flight payload.

    The server-rendered HTML table may show only one expanded game. The
    Next.js Flight payload contains a separate details array for each game,
    with a timestamp on every point. Combine arrays and deduplicate point IDs.
    """
    flight = _next_flight_text(html)
    timestamps = {}
    for match in re.finditer(r'"details"\s*:\s*\[', flight):
        array_start = flight.find("[", match.start())
        array_text = _balanced_json_value(flight, array_start)
        if not array_text:
            continue
        try:
            points = json.loads(array_text)
        except (json.JSONDecodeError, TypeError):
            continue
        if not isinstance(points, list):
            continue
        for point in points:
            if not isinstance(point, dict):
                continue
            raw_time = point.get("time")
            if not raw_time:
                continue
            try:
                timestamp = datetime.fromisoformat(str(raw_time).replace("Z", "+00:00"))
            except ValueError:
                continue
            point_id = str(point.get("id") or f"{raw_time}:{point.get('pointSequence')}:{point.get('setNumber')}:{point.get('gameNumber')}")
            timestamps[point_id] = timestamp

    if len(timestamps) < 2:
        return ""
    ordered = sorted(timestamps.values())
    # TDI keeps timestamps on both sides of suspended matches. Do not count
    # a gap longer than 15 minutes as playing time (rain, overnight pause,
    # medical interruption, etc.); ordinary points/changeovers remain counted.
    max_contiguous_gap = 15 * 60
    active_seconds = 0
    for earlier, later in zip(ordered, ordered[1:]):
        gap = int((later - earlier).total_seconds())
        if 0 <= gap <= max_contiguous_gap:
            active_seconds += gap
    if active_seconds <= 0:
        return ""
    return f"{active_seconds // 60}.{active_seconds % 60:02d}"

def extract_summary_stats(html: str) -> dict:
    """Extract every available All-tab metric, preserving values and units.

    The first occurrence of each metric in the Flight payload is the All
    aggregate; later occurrences are per-set breakdowns and are intentionally
    not substituted for the match total.
    """
    flight = _next_flight_text(html)
    result = {}
    seen_raw_labels = set()
    pattern = re.compile(r'\["\$","section","([^"]+)",')
    for match in pattern.finditer(flight):
        raw_label = match.group(1)
        if raw_label in seen_raw_labels:
            continue
        node_text = _balanced_json_value(flight, match.start())
        if not node_text:
            continue
        try:
            node = json.loads(node_text)
        except (json.JSONDecodeError, TypeError):
            continue
        values = _summary_numeric_pairs(node)
        if len(values) != 2:
            continue
        seen_raw_labels.add(raw_label)
        label = SUMMARY_LABEL_ALIASES.get(raw_label, raw_label)
        left, right = values
        result[label] = {
            "player_a": left[0],
            "player_b": right[0],
            "unit": left[1] if left[1] == right[1] else None,
        }
    return result




BOOKMAKER_PRIORITY = ("sts", "efortuna", "superbet", "lvbet", "betfan", "betclic")
BOOKMAKER_MARKET_IDS = {
    "sts": {"259"},
    "efortuna": {"ufo:mtyp:0x-01"},  # exclude conditional 1:2-set refund market
    "superbet": {"521"},
    "lvbet": {"4162"},
    "betfan": {"6"},
    "betclic": {"match_winner"},
}
OPEN_ODDS_STATUSES = {"", "1", "100", "active", "available", "open", "prematch", "true"}
MTO_SOURCE_URL = "https://thetennistrader.com/tennis-medical-timeouts.html"


def _normalized_tokens(value: object) -> list[str]:
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).casefold()
    return re.findall(r"[a-z0-9]+", text)


def _abbreviation_matches(abbreviated: list[str], full: list[str]) -> bool:
    initials = [token for token in abbreviated if len(token) == 1]
    surname = [token for token in abbreviated if len(token) > 1]
    if not initials or not surname:
        return False
    for start in range(len(full) - len(surname) + 1):
        if full[start:start + len(surname)] != surname:
            continue
        remaining = full[:start] + full[start + len(surname):]
        # TDI often keeps only the first given-name initial, while Neon has
        # two or more given names (e.g. J.Gomez -> Juan Sebastian Gomez).
        # Match initials as an ordered subsequence, not a same-length list.
        cursor = 0
        for initial in initials:
            found = next(
                (index for index in range(cursor, len(remaining))
                 if remaining[index].startswith(initial)),
                None,
            )
            if found is None:
                break
            cursor = found + 1
        else:
            return True
    return False


def player_names_match(left: object, right: object) -> bool:
    """Match full names and abbreviated first names/surnames in either name order."""
    left_tokens = _normalized_tokens(left)
    right_tokens = _normalized_tokens(right)
    if not left_tokens or not right_tokens:
        return False
    if sorted(left_tokens) == sorted(right_tokens):
        return True
    return (
        _abbreviation_matches(left_tokens, right_tokens)
        or _abbreviation_matches(right_tokens, left_tokens)
    )


def _player_matches_record(source_name: object, canonical_name: object, aliases) -> bool:
    candidates = [canonical_name]
    if isinstance(aliases, (list, tuple, set)):
        candidates.extend(aliases)
    elif aliases:
        candidates.append(aliases)
    return any(player_names_match(source_name, candidate) for candidate in candidates if candidate)


def _tournament_match_score(left: object, right: object) -> int:
    ignored = {"atp", "wta", "challenger", "open", "tennis", "tour", "the"}
    a = set(_normalized_tokens(left)) - ignored
    b = set(_normalized_tokens(right)) - ignored
    return len(a & b)


def _resolve_neon_event(row: dict, db_rows: list[dict]) -> dict | None:
    try:
        match_day = date.fromisoformat(str(row["match_date"]))
    except (KeyError, TypeError, ValueError):
        return None
    events = {}
    for item in db_rows:
        event_id = str(item.get("event_id") or "")
        if not event_id or event_id in events:
            continue
        event_day = item.get("event_date")
        if isinstance(event_day, datetime):
            event_day = event_day.date()
        elif isinstance(event_day, str):
            try:
                event_day = date.fromisoformat(event_day[:10])
            except ValueError:
                continue
        if not isinstance(event_day, date) or abs((event_day - match_day).days) > 1:
            continue
        same_order = (
            _player_matches_record(row.get("player_a"), item.get("player_a"), item.get("player_a_aliases"))
            and _player_matches_record(row.get("player_b"), item.get("player_b"), item.get("player_b_aliases"))
        )
        reverse_order = (
            _player_matches_record(row.get("player_a"), item.get("player_b"), item.get("player_b_aliases"))
            and _player_matches_record(row.get("player_b"), item.get("player_a"), item.get("player_a_aliases"))
        )
        if same_order != reverse_order:
            events[event_id] = {
                "event_id": event_id,
                "tdi_player_a_side": "A" if same_order else "B",
                "event_date": event_day,
                "player_a": item.get("player_a"),
                "player_b": item.get("player_b"),
                "player_a_aliases": item.get("player_a_aliases") or [],
                "player_b_aliases": item.get("player_b_aliases") or [],
                "tournament_name": item.get("tournament_name"),
                "rows": [candidate for candidate in db_rows if str(candidate.get("event_id")) == event_id],
                "tournament_score": _tournament_match_score(
                    row.get("tournament"), item.get("tournament_name")
                ),
            }
    candidates = list(events.values())
    if not candidates:
        return None
    if len(candidates) == 1:
        return candidates[0]
    best_score = max(item["tournament_score"] for item in candidates)
    best = [item for item in candidates if item["tournament_score"] == best_score]
    if best_score > 0:
        return best[0] if len(best) == 1 else None

    # Some feeds create separate event IDs for the same match. When all
    # candidates have the same date and exact canonical player pair, combine
    # their bookmaker rows instead of treating the match as ambiguous.
    def pair_signature(candidate):
        players = [
            tuple(sorted(_normalized_tokens(candidate.get("player_a")))),
            tuple(sorted(_normalized_tokens(candidate.get("player_b")))),
        ]
        return tuple(sorted(players))

    signatures = {pair_signature(candidate) for candidate in candidates}
    event_days = {candidate["event_date"] for candidate in candidates}
    if len(signatures) == 1 and len(event_days) == 1:
        merged = dict(candidates[0])
        merged["rows"] = [
            source_row
            for candidate in candidates
            for source_row in candidate["rows"]
        ]
        merged["merged_event_ids"] = [candidate["event_id"] for candidate in candidates]
        return merged
    return None


def _is_main_winner_market(provider: str, market_id: object, approved_kind: object) -> bool:
    return (
        str(approved_kind or "") == "match_winner"
        and str(market_id or "").strip().casefold() in BOOKMAKER_MARKET_IDS.get(provider, set())
    )


def _outcome_side(
    outcome: dict,
    player_a: str,
    player_b: str,
    player_a_aliases=None,
    player_b_aliases=None,
) -> str | None:
    payload = outcome.get("outcome_payload") or {}
    metadata = payload.get("metadata") or {}
    labels = [
        outcome.get("outcome_name"),
        payload.get("longName"),
        payload.get("participantName"),
        payload.get("name"),
        payload.get("label"),
        payload.get("outcomeName"),
        metadata.get("info"),
    ]
    sides = set()
    for raw_label in labels:
        label = re.sub(r"\s+(?:wygra|wins?)$", "", str(raw_label or "").strip(), flags=re.I)
        if not label or label in {"1", "2"}:
            continue
        is_a = _player_matches_record(label, player_a, player_a_aliases)
        is_b = _player_matches_record(label, player_b, player_b_aliases)
        if is_a and not is_b:
            sides.add("A")
        elif is_b and not is_a:
            sides.add("B")
    return next(iter(sides)) if len(sides) == 1 else None


def _select_first_bookmaker_pair(event: dict) -> dict | None:
    for provider in BOOKMAKER_PRIORITY:
        markets = {}
        for item in event.get("rows") or []:
            if item.get("provider") != provider:
                continue
            if not _is_main_winner_market(
                provider, item.get("market_type_id"), item.get("approved_market_kind")
            ):
                continue
            markets.setdefault(str(item.get("market_id")), []).append(item)
        valid = []
        for market_rows in markets.values():
            if len(market_rows) != 2:
                continue
            mapped = {}
            for outcome in market_rows:
                if outcome.get("approved_selection") is not True:
                    mapped = {}
                    break
                status = str(outcome.get("display_status") or "").strip().casefold()
                if status not in OPEN_ODDS_STATUSES:
                    mapped = {}
                    break
                try:
                    price = float(outcome.get("first_odds"))
                except (TypeError, ValueError):
                    mapped = {}
                    break
                if price <= 1:
                    mapped = {}
                    break
                side = _outcome_side(
                    outcome,
                    str(event.get("player_a") or ""),
                    str(event.get("player_b") or ""),
                    event.get("player_a_aliases"),
                    event.get("player_b_aliases"),
                )
                if side not in ("A", "B") or side in mapped:
                    mapped = {}
                    break
                mapped[side] = price
            if set(mapped) == {"A", "B"}:
                valid.append(mapped)
        # Multiple eligible main markets for one bookmaker are ambiguous: try the next one.
        if len(valid) == 1:
            return {"bookmaker": provider, "odds_a": valid[0]["A"], "odds_b": valid[0]["B"]}
    return None


def _surface_code(surface: object, indoor: object = False) -> str:
    """Encode calendar surface as compact archive code (e.g. IH, C, G)."""
    base = {
        "hard": "H",
        "clay": "C",
        "grass": "G",
    }.get(str(surface or "").strip().casefold())
    if not base:
        return ""
    return ("I" if indoor is True or str(indoor).strip().casefold() in {"true", "1", "t", "yes"} else "") + base


def _calendar_date(value) -> date | None:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value)[:10])
    except (TypeError, ValueError):
        return None


def _resolve_calendar_surface(row: dict, calendar_rows: list[dict]) -> str:
    """Resolve a 2027 TDI match to the Neon tournament calendar conservatively.

    Calendar entries are weekly anchors. A candidate must be in the same tour,
    cover the match date (up to 13 days after the anchor), and match the event
    name or its city+country. Ambiguous matches remain blank.
    """
    match_day = _calendar_date(row.get("match_date"))
    if not match_day or match_day.year != 2027:
        return ""

    row_tour = str(row.get("tour") or "").strip().casefold()
    candidates = []
    for item in calendar_rows:
        try:
            if int(item.get("season") or 0) != 2027:
                continue
        except (TypeError, ValueError):
            continue
        if str(item.get("tour") or "").strip().casefold() != row_tour:
            continue
        anchor_day = _calendar_date(item.get("calendar_date"))
        if not anchor_day or not (anchor_day <= match_day <= anchor_day + timedelta(days=13)):
            continue

        name_score = _tournament_match_score(row.get("tournament"), item.get("tournament_name"))
        row_city = set(_normalized_tokens(row.get("city"))) - {"city"}
        calendar_city = set(_normalized_tokens(item.get("city"))) - {"city"}
        city_score = len(row_city & calendar_city)
        row_country = set(_normalized_tokens(row.get("country")))
        calendar_country = set(_normalized_tokens(item.get("country")))
        country_match = bool(row_country & calendar_country)

        if name_score <= 0 and not (city_score > 0 and country_match):
            continue
        score = name_score * 5 + city_score * 3 + int(country_match)
        surface = _surface_code(item.get("surface"), item.get("indoor"))
        if surface:
            candidates.append((score, surface))

    if not candidates:
        return ""
    best_score = max(score for score, _ in candidates)
    best_surfaces = {surface for score, surface in candidates if score == best_score}
    return next(iter(best_surfaces)) if len(best_surfaces) == 1 else ""


def load_neon_tournament_calendar() -> list[dict]:
    """Read only the 2027 tournament calendar from production Neon."""
    dsn = os.environ.get("NEON_DATABASE_URL") or os.environ.get("DATABASE_URL")
    if not dsn:
        raise RuntimeError("Missing NEON_DATABASE_URL GitHub Actions secret")
    sql = """
        SELECT season, tour, tournament_name, city, country,
               surface, indoor, calendar_date
        FROM public.tennis_tournament_calendar
        WHERE season = 2027 AND surface IS NOT NULL
        ORDER BY calendar_date, tour, tournament_name
    """
    with psycopg.connect(dsn, row_factory=dict_row, connect_timeout=30) as conn:
        conn.execute("SET TRANSACTION READ ONLY")
        with conn.cursor() as cur:
            cur.execute(sql)
            return list(cur.fetchall())


def load_neon_odds(match_day: date) -> list[dict]:
    """Read opening odds from production Neon without allowing any database writes."""
    dsn = os.environ.get("NEON_DATABASE_URL") or os.environ.get("DATABASE_URL")
    if not dsn:
        raise RuntimeError("Missing NEON_DATABASE_URL GitHub Actions secret")
    sql = """
        SELECT
            e.id::text AS event_id,
            e.scheduled_at::date AS event_date,
            e.tournament_name,
            pa.display_name AS player_a,
            pb.display_name AS player_b,
            COALESCE((
                SELECT array_agg(DISTINCT a.alias)
                FROM public.tennis_player_aliases a
                WHERE a.player_id = pa.id AND a.status = 'confirmed'
            ), ARRAY[]::text[]) AS player_a_aliases,
            COALESCE((
                SELECT array_agg(DISTINCT a.alias)
                FROM public.tennis_player_aliases a
                WHERE a.player_id = pb.id AND a.status = 'confirmed'
            ), ARRAY[]::text[]) AS player_b_aliases,
            pi.provider,
            m.id::text AS market_id,
            m.market_type_id,
            m.approved_market_kind,
            o.outcome_name,
            o.approved_selection,
            o.display_status,
            o.raw_payload AS outcome_payload,
            h.odds AS first_odds
        FROM public.tennis_events e
        JOIN public.tennis_players pa ON pa.id = e.player_a_id
        JOIN public.tennis_players pb ON pb.id = e.player_b_id
        JOIN public.tennis_event_provider_ids pi ON pi.event_id = e.id
        JOIN public.tennis_event_markets m
          ON m.event_provider_id = pi.id AND m.approved_market_kind = 'match_winner'
        JOIN public.tennis_event_outcomes o ON o.market_id = m.id
        LEFT JOIN public.tennis_event_odds_history h ON h.outcome_id = o.id
        WHERE pi.provider = ANY(%s)
          AND e.scheduled_at >= (%s::date - INTERVAL '1 day')
          AND e.scheduled_at < (%s::date + INTERVAL '2 days')
        ORDER BY e.scheduled_at, e.id, pi.provider, m.id, o.id
    """
    with psycopg.connect(dsn, row_factory=dict_row, connect_timeout=30) as conn:
        conn.execute("SET TRANSACTION READ ONLY")
        with conn.cursor() as cur:
            cur.execute(sql, (list(BOOKMAKER_PRIORITY), match_day, match_day))
            return list(cur.fetchall())


class _MtoPageParser(HTMLParser):
    """Parse The Tennis Trader's .flagrow entries into player/date pairs."""
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.rows = []
        self.depth = 0
        self.player_depth = 0
        self.meta_depth = 0
        self.player_parts = []
        self.meta_parts = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        classes = set((attrs.get("class") or "").split())
        if tag == "div" and self.depth == 0 and "flagrow" in classes:
            self.depth = 1
            self.player_depth = 0
            self.meta_depth = 0
            self.player_parts = []
            self.meta_parts = []
            return
        if self.depth:
            if tag == "div":
                self.depth += 1
                if "meta" in classes:
                    self.meta_depth = self.depth
            elif tag == "b":
                self.player_depth = self.depth

    def handle_data(self, data):
        if self.depth:
            if self.player_depth:
                self.player_parts.append(data)
            if self.meta_depth:
                self.meta_parts.append(data)

    def handle_endtag(self, tag):
        if not self.depth:
            return
        if tag == "b":
            self.player_depth = 0
        elif tag == "div":
            if self.depth == self.meta_depth:
                self.meta_depth = 0
            self.depth -= 1
            if self.depth == 0:
                player = " ".join("".join(self.player_parts).split())
                meta = " ".join("".join(self.meta_parts).split())
                if player and meta:
                    self.rows.append((player, meta))


def _parse_mto_date(value: str) -> date | None:
    raw = str(value or "").strip()
    try:
        return date.fromisoformat(raw[:10])
    except ValueError:
        pass
    for fmt in ("%d/%m/%Y", "%d.%m.%Y", "%d-%m-%Y", "%d-%b-%Y", "%d %b %Y"):
        try:
            return datetime.strptime(raw, fmt).date()
        except ValueError:
            continue
    return None


def fetch_mto_entries() -> list[tuple[str, date]]:
    """Download the full MTO log once; only a successful parse allows zero flags."""
    result = subprocess.run(
        [
            "curl", "--location", "--fail", "--silent", "--show-error",
            "--compressed", "--max-time", "35",
            "--retry", "2", "--retry-all-errors", "--retry-delay", "2",
            "--user-agent", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36",
            "--header", "Accept: text/html,application/xhtml+xml",
            MTO_SOURCE_URL,
        ],
        check=True, capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    html = result.stdout
    if len(html) < 1000:
        raise RuntimeError(f"MTO source returned suspiciously short HTML ({len(html)} chars)")
    parser = _MtoPageParser()
    parser.feed(html)
    if not parser.rows:
        raise RuntimeError("MTO source returned no .flagrow entries")
    entries = []
    for player, meta in parser.rows:
        match = re.match(r"\s*(\d{4}-\d{2}-\d{2})\b", meta)
        if not match:
            continue
        event_day = _parse_mto_date(match.group(1))
        if event_day:
            entries.append((player, event_day))
    if not entries:
        raise RuntimeError("MTO source contained no dated player entries")
    return entries


def _has_mto(player: str, match_day: date, entries: list[tuple[str, date]]) -> bool:
    return any(
        event_day == match_day and player_names_match(source_name, player)
        for source_name, event_day in entries
    )


def _winner_side(row: dict) -> str | None:
    winner = row.get("winner")
    is_a = player_names_match(winner, row.get("player_a"))
    is_b = player_names_match(winner, row.get("player_b"))
    if is_a and not is_b:
        return "A"
    if is_b and not is_a:
        return "B"
    return None


def enrich_archive_rows(
    rows: list[dict],
    db_rows: list[dict],
    mto_entries: list[tuple[str, date]] | None,
    calendar_rows: list[dict] | None = None,
) -> dict[str, int]:
    stats = {
        "neon_event_matches": 0, "odds_pairs": 0,
        "mto_rows_checked": 0, "mto_flagged_players": 0,
        "surface_matches": 0,
    }
    # The existing production MTO integration treats the source as a rolling
    # seven-day log. Older backfills must stay blank rather than being marked 0.
    mto_coverage_start = datetime.now(ZoneInfo("Europe/Warsaw")).date() - timedelta(days=7)
    for row in rows:
        row["surface"] = _resolve_calendar_surface(row, calendar_rows or [])
        if row["surface"]:
            stats["surface_matches"] += 1
        event = _resolve_neon_event(row, db_rows)
        if event:
            stats["neon_event_matches"] += 1
            odds = _select_first_bookmaker_pair(event)
            side = _winner_side(row)
            if odds and side:
                # The TDI A/B order can be reversed relative to Neon canonical A/B.
                canonical_winner_side = (
                    side if event["tdi_player_a_side"] == "A"
                    else ("B" if side == "A" else "A")
                )
                row["winner_odds"] = odds["odds_a"] if canonical_winner_side == "A" else odds["odds_b"]
                row["loser_odds"] = odds["odds_b"] if canonical_winner_side == "A" else odds["odds_a"]
                stats["odds_pairs"] += 1
        side = _winner_side(row)
        match_day = date.fromisoformat(row["match_date"])
        if mto_entries is not None and side and match_day >= mto_coverage_start:
            winner = row["player_a"] if side == "A" else row["player_b"]
            loser = row["player_b"] if side == "A" else row["player_a"]
            winner_mto = _has_mto(winner, match_day, mto_entries)
            loser_mto = _has_mto(loser, match_day, mto_entries)
            row["winner_mto"] = int(winner_mto)
            row["loser_mto"] = int(loser_mto)
            stats["mto_rows_checked"] += 1
            stats["mto_flagged_players"] += int(winner_mto) + int(loser_mto)
    return stats


def parse_detail_diagnostic(html: str, url: str, fetched_at: str) -> tuple[dict | None, str]:
    parser = TreeParser()
    parser.feed(html)
    page_text = parser.root.text()
    match_date, completed = _parse_completed_date(parser)
    if not match_date:
        return None, "missing_or_unrecognized_date"

    title = next((n.text().strip() for n in descendants(parser.root, tag="h1")
                  if n.text().strip()), "")
    location = re.search(
        r"\bat\s+(?:\d{1,2}:\d{2}\s+)?(?:at\s+)?(.+?)\s+in\s+(.+?),\s*([^,]+)",
        completed, re.I,
    )
    tournament = location.group(1).strip() if location else ""
    city = location.group(2).strip() if location else ""
    country = location.group(3).strip() if location else ""

    players = []
    selectors = (
        lambda c: "w-full" in c and "truncate" in c and "text-lg" in c,
        lambda c: "truncate" in c and "text-lg" in c,
        lambda c: "truncate" in c,
    )
    for predicate in selectors:
        players = []
        for node in descendants(parser.root, tag="span"):
            if predicate(classes(node)):
                name = node.text().strip()
                if name and name not in players:
                    players.append(name)
            if len(players) == 2:
                break
        if len(players) == 2:
            break
    if len(players) != 2:
        fallback = re.search(r"([A-Z][\w.' -]{1,50}?)\s+(?:vs\.?|v\.?)\s+([A-Z][\w.' -]{1,50}?)(?:\s*\||\s+\d{4}#|$)", title, re.I)
        if fallback:
            players = [fallback.group(1).strip(), fallback.group(2).strip()]
    if len(players) != 2:
        return None, "players_not_found"

    # TDI singles entries use individual player names. Doubles entries expose
    # team names separated by "/" and/or a match code beginning with MD.
    player_labels = [
        node.text().strip() for node in descendants(parser.root, tag="span")
        if "truncate" in classes(node) and "text-lg" in classes(node)
    ]
    match_code_match = re.search(r"\b\d{4}#\d+#([A-Z]{2}\d+)\b", title, re.I)
    if ("/" in title or any("/" in name for name in player_labels)
            or (match_code_match and match_code_match.group(1).upper().startswith("MD"))):
        return None, "doubles_match"

    score_grids = [
        node for node in descendants(parser.root, tag="div")
        if "grid" in classes(node) and "gap-0" in classes(node)
    ]

    def grid_scores(grid):
        values = []
        cells = [child for child in grid.children if getattr(child, "tag", None) == "div"]
        for cell in cells:
            score_span = next(
                (span for span in descendants(cell, tag="span")
                 if "text-center" in classes(span) and "tabular-nums" in classes(span)),
                None
            ) or next((span for span in descendants(cell, tag="span")
                       if "tabular-nums" in classes(span)), None)
            if score_span:
                found = re.search(r"\b\d{1,2}\b", score_span.text())
                if found:
                    values.append(int(found.group(0)))
        return values

    left = grid_scores(score_grids[0]) if score_grids else []
    right = grid_scores(score_grids[1]) if len(score_grids) > 1 else []

    # TDI's desktop result header uses a 7-column responsive grid instead of
    # the mobile "grid gap-0" score rows. The two score columns are positions
    # 1 and 5 (zero-based); each contains one number per completed set.
    if not left or not right:
        for layout in descendants(parser.root, tag="div"):
            if not any(
                token.startswith("grid-cols-[2fr_1fr_1em_1fr_1em_1fr_2fr]")
                for token in classes(layout)
            ):
                continue
            cells = [
                child for child in layout.children
                if getattr(child, "tag", None) == "div"
            ]
            if len(cells) < 7:
                continue
            def score_values(cell):
                return [
                    int(value) for value in re.findall(r"(?<!\d)\d{1,2}(?!\d)", cell.text())
                ]
            desktop_left, desktop_right = score_values(cells[1]), score_values(cells[5])
            if desktop_left and desktop_right:
                left, right = desktop_left, desktop_right
                break

    score = " ".join(f"{a}-{b}" for a, b in zip(left, right))
    next_gen = "next gen" in (tournament + " " + title).casefold()
    set_score = _parse_set_counts(score, next_gen=next_gen)
    # Use visible result text only; the full HTML also contains Next.js
    # translation dictionaries and must not trigger status classification.
    status_text = " ".join(_text(parser, "p")).casefold()
    emphasized_players = _emphasized_player_names(parser, players)
    score_pairs = re.findall(r"(?<!\d)(\d{1,2})\s*[-:]\s*(\d{1,2})(?!\d)", score or "")
    zero_score = bool(score_pairs) and all(int(a) == 0 and int(b) == 0 for a, b in score_pairs)
    if re.search(r"\b(cancelled|canceled|postponed|not played)\b", status_text):
        result_type = "cancelled"
    elif (re.search(r"\b(w\.?o\.?|walkover|walk-over|forfeit|defaulted)\b", status_text)
          or _has_walkover_marker(parser)
          or (zero_score and len(emphasized_players) == 1)):
        result_type = "walkover"
    elif (re.search(r"\b(ret|retired|retirement)\b", status_text)
          or _has_incomplete_final_set(score, next_gen=next_gen)):
        result_type = "retirement"
    else:
        result_type = "regular"
    if result_type == "walkover" and set_score is None:
        set_score = (0, 0)
    winner = None
    if set_score and set_score[0] != set_score[1]:
        winner = players[0] if set_score[0] > set_score[1] else players[1]
    elif result_type == "walkover":
        # TDI marks the awarded player as the emphasized (bold) name even
        # when the score is 0-0 and therefore contains no completed sets.
        if len(emphasized_players) == 1:
            winner = emphasized_players[0]

    tables = extract_tables(parser)
    candidate_point_tables, stats_tables = [], []
    for table in tables:
        header = " ".join(table["rows"][0]).casefold()
        if ("time" in re.sub(r"[^a-z]", "", header)
                and "winner" in re.sub(r"[^a-z]", "", header)) or any(
                    term in header for term in ("last shot", "rally length", "outcome", "serve")
                ):
            candidate_point_tables.append(table)
        else:
            stats_tables.append(table)
    # TDI can expose doubles point tables on a singles match page. Keep only
    # tables whose Winner values identify the two players in this match.
    point_tables = [
        table for table in candidate_point_tables
        if _point_table_matches_players(table, players)
    ]
    # The visible HTML table can contain only the currently expanded game.
    # Full match point timestamps live in the Next.js Flight details arrays.
    duration = _duration_from_flight_points(html)
    return {
        "match_date": match_date.isoformat(), "tour": _classify_tour(tournament),
        "source_match_id": (re.search(r"/results/([0-9a-f-]{36})", url, re.I).group(1)
                            if re.search(r"/results/([0-9a-f-]{36})", url, re.I) else ""),
        "tournament": tournament or title, "city": city, "country": country,
        "player_a": players[0], "player_b": players[1], "winner": winner,
        "score": score, "sets_a": set_score[0] if set_score else "",
        "sets_b": set_score[1] if set_score else "", "result_type": result_type,
        "duration": duration,
        "_summary_stats": extract_summary_stats(html),
        "point_by_point_json": json.dumps(point_tables, ensure_ascii=False, separators=(",", ":")),
        "source_tables_json": json.dumps(tables, ensure_ascii=False, separators=(",", ":")),
        "raw_page_sha256": hashlib.sha256(html.encode("utf-8")).hexdigest(),
    }, "parsed"


def parse_detail(html: str, url: str, fetched_at: str) -> dict | None:
    return parse_detail_diagnostic(html, url, fetched_at)[0]


def discover_match_links(target: date, include_adjacent: bool = True) -> list[dict]:
    """Discover TDI links together with their visible labels for legacy CSV matching."""
    html = fetch_text(f"{TDI_ROOT}/en", origin=TDI_ROOT)
    parser = TreeParser()
    parser.feed(html)
    targets = {target}
    if include_adjacent:
        targets.update({target - timedelta(days=1), target + timedelta(days=1)})
    links = {}
    for anchor in descendants(parser.root, tag="a"):
        href = anchor.attrs.get("href") or ""
        match = re.fullmatch(r"/en/results/([0-9a-f-]{36})", href, re.I)
        if not match:
            continue
        label = " ".join(anchor.text().split())
        date_match = re.search(r"\b(\d{2}/\d{2}/\d{4})\b", label)
        if not date_match:
            continue
        try:
            row_date = datetime.strptime(date_match.group(1), "%d/%m/%Y").date()
        except ValueError:
            continue
        if row_date in targets:
            links[urljoin(TDI_ROOT, href)] = {
                "url": urljoin(TDI_ROOT, href),
                "label": label,
                "source_match_id": match.group(1),
                "listing_date": row_date.isoformat(),
            }
    return [links[url] for url in sorted(links)]


def discover_urls(target: date, include_adjacent: bool = True) -> list[str]:
    """Backward-compatible URL-only discovery helper."""
    return [item["url"] for item in discover_match_links(target, include_adjacent)]


def read_existing_archive(path: Path) -> list[dict]:
    if not path.exists():
        return []
    with path.open("r", newline="", encoding="utf-8-sig") as handle:
        return list(csv.DictReader(handle))


def _archive_row_has_stats(row: dict) -> bool:
    return any(
        str(value or "").strip() != ""
        for key, value in row.items()
        if key.startswith("stat_")
    )


def _player_appears_in_tdi_label(player_name: object, label: str) -> bool:
    tokens = _normalized_tokens(player_name)
    if len(tokens) < 2:
        return False
    initial = tokens[0][0]
    surname = tokens[-1]
    # TDI's listing uses forms such as J.Gomez, D.De Jonge and
    # B.van de Zandschulp, sometimes with a seed/score attached.
    pattern = (
        rf"(?<![a-z]){re.escape(initial)}\.\s*"
        rf"(?:[a-z][a-z.'-]*\s+){{0,3}}{re.escape(surname)}(?![a-z])"
    )
    return re.search(pattern, str(label or "").casefold()) is not None


def _find_existing_tdi_row(link: dict, existing_rows: list[dict], target: date) -> dict | None:
    source_id = str(link.get("source_match_id") or "")
    if source_id:
        exact = [row for row in existing_rows
                 if str(row.get("source_match_id") or "") == source_id]
        if len(exact) == 1:
            return exact[0]
    label = str(link.get("label") or "")
    listing_day = str(link.get("listing_date") or target.isoformat())
    candidates = []
    for row in existing_rows:
        if str(row.get("match_date") or "") != listing_day:
            continue
        if not _player_appears_in_tdi_label(row.get("player_a"), label):
            continue
        if not _player_appears_in_tdi_label(row.get("player_b"), label):
            continue
        if _tournament_match_score(row.get("tournament"), label) <= 0:
            continue
        candidates.append(row)
    return candidates[0] if len(candidates) == 1 else None


def _merge_csv_row(old: dict | None, fresh: dict) -> dict:
    merged = dict(old or {})
    for key, value in fresh.items():
        if value is not None and str(value).strip() != "":
            merged[key] = value
        elif key not in merged:
            merged[key] = value
    return merged


def annual_archive_path(output_dir: Path, match_day: date) -> Path:
    """Return the single ATP results CSV for the match calendar year."""
    return Path(output_dir) / f"atp-{match_day.year}.csv"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--date", help="Match date YYYY-MM-DD; default is yesterday in Europe/Warsaw")
    ap.add_argument("--output-dir", default=str(ROOT / "data" / "archives"))
    ap.add_argument("--delay", type=float, default=0.1)
    ap.add_argument("--max-matches", type=int, default=200)
    ap.add_argument("--include-adjacent", action="store_true")
    args = ap.parse_args()
    target = date.fromisoformat(args.date) if args.date else (
        datetime.now(ZoneInfo("Europe/Warsaw")).date() - timedelta(days=1)
    )
    outdir = Path(args.output_dir)
    output = annual_archive_path(outdir, target)
    existing_rows = read_existing_archive(output)
    # All dates for this year live in one CSV, so the annual file is the only
    # lookup source needed for idempotent matching and stats enrichment.
    lookup_rows = list(existing_rows)
    allowed_dates = {target}
    if args.include_adjacent:
        allowed_dates.update({target - timedelta(days=1), target + timedelta(days=1)})
    links = discover_match_links(target, include_adjacent=args.include_adjacent)
    LOG.info("TDI discovery: %d candidate match links for %s", len(links), target)
    if len(links) > args.max_matches:
        raise RuntimeError(f"Refusing to fetch {len(links)} matches (limit {args.max_matches})")

    rows, failures, skipped = [], 0, {}
    complete_skips = 0
    empty_rechecks = 0
    matched_existing = {}
    fetched_at = datetime.now().astimezone().isoformat()
    for index, link in enumerate(links, start=1):
        url = link["url"]
        listing_day = date.fromisoformat(link.get("listing_date") or target.isoformat())
        old = _find_existing_tdi_row(link, lookup_rows, listing_day)
        if old is not None:
            old["source_match_id"] = link["source_match_id"]
            matched_existing[url] = old if any(old is item for item in existing_rows) else None
            if _archive_row_has_stats(old):
                complete_skips += 1
                continue
            empty_rechecks += 1
        try:
            detail_html = fetch_text(url, origin=TDI_ROOT)
            row, reason = parse_detail_diagnostic(detail_html, url, fetched_at)
            if row and date.fromisoformat(row["match_date"]) in allowed_dates:
                row["source_match_id"] = link["source_match_id"]
                row["source_provider"] = "TDI"
                rows.append(row)
            else:
                key = "out_of_allowed_dates" if row else reason
                skipped[key] = skipped.get(key, 0) + 1
                LOG.warning("Skipped %s (%d/%d): %s", key, index, len(links), url)
        except Exception:
            failures += 1
            LOG.exception("TDI detail failed (%d/%d): %s", index, len(links), url)
        if index % 10 == 0:
            LOG.info("TDI progress: %d/%d; parsed=%d; complete_csv_skips=%d; empty_rechecks=%d; failures=%d",
                     index, len(links), len(rows), complete_skips, empty_rechecks, failures)
        time.sleep(max(0.0, args.delay))

    enrichment_stats = {}
    if rows:
        try:
            mto_entries = fetch_mto_entries()
            LOG.info("MTO source parsed: %d dated player entries", len(mto_entries))
        except Exception as exc:
            LOG.warning("MTO source unavailable; MTO columns will remain blank: %s", exc)
            mto_entries = None
        calendar_rows = []
        if any(date.fromisoformat(row["match_date"]).year == 2027 for row in rows):
            try:
                calendar_rows = load_neon_tournament_calendar()
            except Exception as exc:
                LOG.warning("Neon tournament calendar unavailable; surface stays blank: %s", exc)
        enrichment_totals = {
            "neon_event_matches": 0, "odds_pairs": 0,
            "mto_rows_checked": 0, "mto_flagged_players": 0,
            "surface_matches": 0,
        }
        for match_day in sorted({date.fromisoformat(row["match_date"]) for row in rows}):
            day_rows = [row for row in rows if date.fromisoformat(row["match_date"]) == match_day]
            enrichment_rows = load_neon_odds(match_day)
            LOG.info("Neon production odds lookup returned %d outcome rows for %s", len(enrichment_rows), match_day)
            day_stats = enrich_archive_rows(day_rows, enrichment_rows, mto_entries, calendar_rows)
            for key, value in day_stats.items():
                enrichment_totals[key] = enrichment_totals.get(key, 0) + value
        enrichment_stats = enrichment_totals
        LOG.info("Archive enrichment: %s", json.dumps(enrichment_stats, ensure_ascii=False))

    metric_labels = sorted(set(SUMMARY_METRIC_LABELS).union(*(
        set((row.get("_summary_stats") or {}).keys()) for row in rows
    ))) if rows else list(SUMMARY_METRIC_LABELS)
    percent_labels = {
        label for row in rows for label, metric in (row.get("_summary_stats") or {}).items()
        if (metric or {}).get("unit") == "%"
    } | PERCENT_METRIC_LABELS
    csv_fields = BASE_FIELDS + _metric_columns(metric_labels, percent_labels)
    extra_existing_fields = [
        key for row in existing_rows for key in row
        if key not in csv_fields
    ]
    csv_fields += list(dict.fromkeys(extra_existing_fields))

    merged_rows = list(existing_rows)
    for row in rows:
        fresh = _csv_row(row, metric_labels, percent_labels)
        old = matched_existing.get(
            urljoin(TDI_ROOT, f"/en/results/{row.get('source_match_id')}")
        )
        if old is None:
            old = next((candidate for candidate in merged_rows
                        if row.get("source_match_id")
                        and str(candidate.get("source_match_id") or "") == row["source_match_id"]), None)
        merged = _merge_csv_row(old, fresh)
        if old is not None:
            old.clear()
            old.update(merged)
        else:
            merged_rows.append(merged)

    merged_rows.sort(key=lambda r: (
        str(r.get("match_date") or ""), str(r.get("tournament") or ""),
        str(r.get("player_a") or ""), str(r.get("player_b") or "")
    ))
    outdir.mkdir(parents=True, exist_ok=True)
    temporary = output.with_suffix(".csv.tmp")
    with temporary.open("w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.DictWriter(handle, fieldnames=csv_fields, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(merged_rows)
    temporary.replace(output)
    print(json.dumps({
        "date": target.isoformat(), "candidate_urls": len(links),
        "exported_matches": len(merged_rows), "new_or_refetched_matches": len(rows),
        "skipped_complete_csv_matches": complete_skips,
        "empty_or_incomplete_csv_matches_rechecked": empty_rechecks,
        "existing_csv_rows_preserved": len(existing_rows),
        "skipped": skipped, "failures": failures,
        "stats_tables": sum(_archive_row_has_stats(r) for r in merged_rows),
        "enrichment": enrichment_stats,
        "output": str(output),
    }, ensure_ascii=False, indent=2))
    return 3 if links and not rows and complete_skips == 0 else 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    raise SystemExit(main())


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    raise SystemExit(main())