#!/usr/bin/env python3
"""Experimental ATP TDI archive exporter; bounded, diagnostic and append-safe."""
from __future__ import annotations

import argparse
import csv
import hashlib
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
    "match_date", "tour", "tournament", "city", "country", "player_a",
    "player_b", "winner", "score", "sets_a", "sets_b", "result_type",
    "duration",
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
    elapsed = int((ordered[-1] - ordered[0]).total_seconds())
    if elapsed < 0:
        return ""
    return f"{elapsed // 60}.{elapsed % 60:02d}"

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

    # Temporary structural diagnostic for the confirmed La Paz walkover.
    # This reveals the real icon/marker markup without assuming its CSS class.
    if "a1f901e5-70d4-4dc9-a212-9d9c1d3d4617" in url:
        contexts = []
        for node in parser.root.walk():
            if node.tag == "span" and node.text().strip() in players:
                chain = []
                current = node
                for _ in range(5):
                    if current is None:
                        break
                    direct = []
                    for child in current.children:
                        if not isinstance(child, str):
                            direct.append({
                                "tag": child.tag,
                                "attrs": child.attrs,
                                "text": child.text()[:100],
                            })
                    chain.append({
                        "tag": current.tag,
                        "attrs": current.attrs,
                        "text": current.text()[:160],
                        "children": direct,
                    })
                    current = current.parent
                contexts.append(chain)
        snippets = []
        for match in list(re.finditer(r"De\\s+Dios", html, re.I))[:4]:
            snippets.append(html[max(0, match.start()-450):match.end()+450])
        LOG.warning("JARRY_DE_DIOS_MARKUP_CONTEXT=%s", json.dumps(contexts, ensure_ascii=False))
        LOG.warning("JARRY_DE_DIOS_HTML_SNIPPETS=%s", json.dumps(snippets, ensure_ascii=False))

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


def discover_urls(target: date, include_adjacent: bool = True) -> list[str]:
    html = fetch_text(f"{TDI_ROOT}/en", origin=TDI_ROOT)
    parser = TreeParser()
    parser.feed(html)
    targets = {target}
    if include_adjacent:
        targets.update({target - timedelta(days=1), target + timedelta(days=1)})
    urls = set()
    for anchor in descendants(parser.root, tag="a"):
        href = anchor.attrs.get("href") or ""
        if not re.fullmatch(r"/en/results/[0-9a-f-]{36}", href, re.I):
            continue
        label = anchor.text()
        date_match = re.search(r"\b(\d{2}/\d{2}/\d{4})\b", label)
        if date_match:
            try:
                row_date = datetime.strptime(date_match.group(1), "%d/%m/%Y").date()
            except ValueError:
                continue
            if row_date in targets:
                urls.add(urljoin(TDI_ROOT, href))
    return sorted(urls)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--date", help="Match date YYYY-MM-DD; default is yesterday in Europe/Warsaw")
    ap.add_argument("--output-dir", default=str(ROOT / "data" / "experimental" / "atp-tdi"))
    ap.add_argument("--delay", type=float, default=0.1)
    ap.add_argument("--max-matches", type=int, default=200)
    ap.add_argument("--include-adjacent", action="store_true")
    args = ap.parse_args()
    target = date.fromisoformat(args.date) if args.date else (
        datetime.now(ZoneInfo("Europe/Warsaw")).date() - timedelta(days=1)
    )
    urls = discover_urls(target, include_adjacent=args.include_adjacent)
    LOG.info("TDI discovery: %d candidate match links for %s", len(urls), target)
    if len(urls) > args.max_matches:
        raise RuntimeError(f"Refusing to fetch {len(urls)} matches (limit {args.max_matches})")
    rows, failures, skipped = [], 0, {}
    fetched_at = datetime.now().astimezone().isoformat()
    for index, url in enumerate(urls, start=1):
        try:
            detail_html = fetch_text(url, origin=TDI_ROOT)
            row, reason = parse_detail_diagnostic(detail_html, url, fetched_at)
            if row and row["match_date"] == target.isoformat():
                rows.append(row)
            else:
                key = "out_of_target_date" if row else reason
                skipped[key] = skipped.get(key, 0) + 1
                LOG.warning("Skipped %s (%d/%d): %s", key, index, len(urls), url)
        except Exception as exc:
            failures += 1
            LOG.exception("TDI detail failed (%d/%d): %s", index, len(urls), url)
        if index % 10 == 0:
            LOG.info("TDI progress: %d/%d fetched; %d parsed; %d skipped; %d failures",
                     index, len(urls), len(rows), sum(skipped.values()), failures)
        time.sleep(max(0.0, args.delay))

    rows.sort(key=lambda r: (r["tournament"], r["player_a"], r["player_b"]))
    metric_labels = sorted(set(SUMMARY_METRIC_LABELS).union(*(
        set((row.get("_summary_stats") or {}).keys()) for row in rows
    ))) if rows else list(SUMMARY_METRIC_LABELS)
    percent_labels = {
        label for row in rows for label, metric in (row.get("_summary_stats") or {}).items()
        if (metric or {}).get("unit") == "%"
    } | PERCENT_METRIC_LABELS
    csv_fields = BASE_FIELDS + _metric_columns(metric_labels, percent_labels)
    outdir = Path(args.output_dir)
    outdir.mkdir(parents=True, exist_ok=True)
    output = outdir / f"{target.isoformat()}.csv"
    temporary = output.with_suffix(".csv.tmp")
    with temporary.open("w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.DictWriter(handle, fieldnames=csv_fields, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(_csv_row(row, metric_labels, percent_labels) for row in rows)
    temporary.replace(output)
    print(json.dumps({
        "date": target.isoformat(), "candidate_urls": len(urls),
        "exported_matches": len(rows), "skipped": skipped, "failures": failures,
        "stats_tables": sum(bool(r.get("_summary_stats")) for r in rows),
        "point_by_point_matches": sum(r["point_by_point_json"] != "[]" for r in rows),
        "output": str(output),
    }, ensure_ascii=False, indent=2))
    return 3 if urls and not rows else 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    raise SystemExit(main())
