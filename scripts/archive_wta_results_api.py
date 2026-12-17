#!/usr/bin/env python3
"""Experimental WTA results archive exporter using the official WTA API."""
from __future__ import annotations

import argparse
import csv
import logging
import re
import sys
import unicodedata
import time
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import requests

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.archive_atp_results_tdi import enrich_archive_rows, fetch_mto_entries, load_neon_odds

LOG = logging.getLogger("predyktor.wta_api_archive")
API_ROOT = "https://api.wtatennis.com/tennis"
SITE_ROOT = "https://www.wtatennis.com"
BASE_FIELDS = [
    "match_date", "tour", "tournament", "city", "country", "surface",
    "source_event_id", "source_event_year", "source_match_id", "source_provider",
    "stats_basic_complete", "stats_advanced_complete", "player_a", "player_b", "winner", "score", "sets_a", "sets_b",
    "result_type", "duration", "winner_odds", "loser_odds",
    "winner_mto", "loser_mto",
]
META_STATS_KEYS = {"eventyear", "eventid", "matchid", "setnum", "settime", "scorea", "scoreb", "scoretb"}
SESSION = requests.Session()
SESSION.headers.update({
    "Accept": "*/*",
    "Origin": SITE_ROOT,
    "Referer": SITE_ROOT + "/",
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/158.0.0.0 Safari/537.36",
    # The WTA website's own API client sends this required account selector.
    # Without it, api.wtatennis.com responds with HTTP 401.
    "account": "wta",
})


def api_get(path: str, params: dict | None = None):
    response = SESSION.get(API_ROOT + path, params=params or {}, timeout=35)
    response.raise_for_status()
    return response.json() if response.content else None


def _as_date(value) -> date | None:
    try:
        return value if isinstance(value, date) else date.fromisoformat(str(value)[:10])
    except (TypeError, ValueError):
        return None


def discover_tournaments(match_day: date, page_size: int = 100) -> list[dict]:
    """Get tournaments active on the requested day, excluding ITF."""
    output, page = [], 0
    while True:
        payload = api_get("/tournaments/", {
            "page": page, "pageSize": page_size, "excludeLevels": "ITF",
            "from": match_day.isoformat(), "to": match_day.isoformat(),
        })
        if not isinstance(payload, dict):
            raise RuntimeError("WTA tournament list returned an invalid response")
        items = payload.get("content") or []
        output.extend(item for item in items if isinstance(item, dict))
        try:
            last_page = int((payload.get("pageInfo") or {}).get("numPages", page))
        except (TypeError, ValueError):
            last_page = page
        if not items or page >= last_page:
            break
        page += 1
        if page > 100:
            raise RuntimeError("WTA tournament pagination exceeded safety limit")

    unique = {}
    for item in output:
        group = item.get("tournamentGroup") or {}
        tournament_id = str(item.get("liveScoringId") or group.get("id") or "")
        year = item.get("year")
        start, end = _as_date(item.get("startDate")), _as_date(item.get("endDate"))
        if tournament_id and year and start and end and start <= match_day <= end:
            unique[(tournament_id, int(year))] = item
    return list(unique.values())


def _surface_code(surface: object, in_outdoor: object) -> str:
    base = {"hard": "H", "clay": "C", "grass": "G", "carpet": "P"}.get(
        str(surface or "").strip().casefold()
    )
    if not base:
        return ""
    return ("I" if str(in_outdoor or "").strip().casefold() == "i" else "") + base


def _integer(value) -> int | None:
    try:
        raw = str(value).strip()
        return int(raw) if raw else None
    except (TypeError, ValueError):
        return None


def _player_name(match: dict, side: str) -> str:
    parts = (
        str(match.get(f"PlayerNameFirst{side}") or "").strip(),
        str(match.get(f"PlayerNameLast{side}") or "").strip(),
    )
    return " ".join(part for part in parts if part)


def is_singles_match(match: dict) -> bool:
    """Reject doubles using the explicit draw type and all partner fields."""
    if str(match.get("DrawMatchType") or "").strip().upper() != "S":
        return False
    partner_fields = (
        "PlayerIDA2", "PlayerIDB2", "PlayerNameFirstA2", "PlayerNameLastA2",
        "PlayerNameFirstB2", "PlayerNameLastB2",
    )
    if any(str(match.get(key) or "").strip() for key in partner_fields):
        return False
    return "/" not in str(match.get("ResultString") or "")


def _format_score(match: dict) -> tuple[str, int, int]:
    """Build the score in API participant A/B order; ScoreString is winner-first."""
    sets, sets_a, sets_b = [], 0, 0
    for index in range(1, 6):
        a = _integer(match.get(f"ScoreSet{index}A"))
        b = _integer(match.get(f"ScoreSet{index}B"))
        if a is None or b is None:
            continue
        tb = _integer(match.get(f"ScoreTbSet{index}"))
        suffix = f"({tb})" if tb is not None and max(a, b) == 7 and min(a, b) == 6 else ""
        sets.append(f"{a}-{b}{suffix}")
        sets_a += int(a > b)
        sets_b += int(b > a)
    return " ".join(sets), sets_a, sets_b


def _duration_minutes_seconds(value: object) -> str:
    match = re.fullmatch(r"(?:(\d+):)?(\d{1,2}):(\d{2})", str(value or "").strip())
    if not match:
        return ""
    total_minutes = int(match.group(1) or 0) * 60 + int(match.group(2))
    return f"{total_minutes}.{int(match.group(3)):02d}"


def _result_type(match: dict) -> str:
    text = " ".join(str(match.get(key) or "") for key in
                    ("ResultString", "ScoreString", "Message", "MatchState")).casefold()
    if re.search(r"\b(?:walk[\s-]?over|w\.?\s*o\.?|forfeit|defaulted)\b", text):
        return "walkover"
    if re.search(r"\b(?:ret\.?|retired|retirement)\b", text):
        return "retirement"
    return "regular"


def parse_match(match: dict, tournament: dict, target_day: date) -> dict | None:
    if not is_singles_match(match) or str(match.get("MatchState") or "").upper() != "F":
        return None
    winner_code = str(match.get("Winner") or "").strip()
    if winner_code not in {"2", "3"}:
        return None
    match_day = _as_date(match.get("MatchTimeStamp"))
    if match_day != target_day:
        return None
    score, sets_a, sets_b = _format_score(match)
    result_type = _result_type(match)
    if not score and result_type == "regular":
        return None

    group = tournament.get("tournamentGroup") or {}
    winner = _player_name(match, "A" if winner_code == "2" else "B")
    return {
        "match_date": match_day.isoformat(),
        "tour": str(tournament.get("level") or group.get("level") or "WTA"),
        "tournament": str(tournament.get("title") or group.get("name") or ""),
        "city": str(tournament.get("city") or ""),
        "country": str(tournament.get("country") or ""),
        "surface": _surface_code(tournament.get("surface"), tournament.get("inOutdoor")),
        "source_event_id": str(match.get("EventID") or tournament.get("liveScoringId") or ""),
        "source_event_year": int(match.get("EventYear") or tournament.get("year") or target_day.year),
        "source_match_id": str(match.get("MatchID") or ""),
        "stats_basic_complete": 0, "stats_advanced_complete": 0,
        "player_a": _player_name(match, "A"),
        "player_b": _player_name(match, "B"),
        "winner": winner, "score": score, "sets_a": sets_a, "sets_b": sets_b,
        "result_type": result_type,
        "duration": _duration_minutes_seconds(match.get("MatchTimeTotal")),
        "winner_odds": "", "loser_odds": "", "winner_mto": "", "loser_mto": "",
        "_event_id": str(match.get("EventID") or tournament.get("liveScoringId") or ""),
        "_event_year": int(match.get("EventYear") or tournament.get("year") or target_day.year),
        "_match_id": str(match.get("MatchID") or ""),
        "_metrics": {},
    }


def _snake(value: object) -> str:
    value = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", str(value or ""))
    return re.sub(r"[^a-zA-Z0-9]+", "_", value).strip("_").casefold()


def _flatten_numeric(value, prefix: str = "") -> dict[str, int | float]:
    result = {}
    if isinstance(value, dict):
        for key, child in value.items():
            name = f"{prefix}_{_snake(key)}" if prefix else _snake(key)
            result.update(_flatten_numeric(child, name))
    elif isinstance(value, bool) and prefix:
        result[prefix] = int(value)
    elif isinstance(value, (int, float)) and prefix:
        result[prefix] = value
    return result


def extract_match_metrics(stats_payload, advanced_payload) -> dict:
    """Flatten match-total WTA statistics into independent A/B metrics."""
    metrics = {}
    aggregate = None
    if isinstance(stats_payload, list):
        aggregate = next((item for item in stats_payload
                          if isinstance(item, dict) and _integer(item.get("setnum")) == 0), None)
        if aggregate is None:
            aggregate = next((item for item in stats_payload if isinstance(item, dict)), None)
    if isinstance(aggregate, dict):
        for raw_key, value in aggregate.items():
            key = str(raw_key).casefold()
            if key in META_STATS_KEYS or not isinstance(value, (int, float)):
                continue
            if key.endswith("a") and len(key) > 1:
                metrics.setdefault(_snake(key[:-1]), {})["a"] = value
            elif key.endswith("b") and len(key) > 1:
                metrics.setdefault(_snake(key[:-1]), {})["b"] = value

    if isinstance(advanced_payload, dict):
        for api_side, csv_side in (("teamA", "a"), ("teamB", "b")):
            match_total = (advanced_payload.get(api_side) or {}).get("matchTotal") or {}
            for key, value in _flatten_numeric(match_total).items():
                metrics.setdefault("advanced_" + key, {})[csv_side] = value
    return metrics


def fetch_match_metrics(
    tournament_id: str, year: int, match_id: str, *,
    need_basic: bool = True, need_advanced: bool = True,
) -> tuple[dict, bool, bool]:
    """Fetch only missing WTA stat endpoints; empty endpoints remain retryable."""
    base = f"/tournaments/{tournament_id}/{year}/matches/{match_id}"
    stats_payload = advanced_payload = None
    if need_basic:
        try:
            stats_payload = api_get(base + "/stats")
        except (requests.RequestException, ValueError, TypeError) as exc:
            LOG.warning("WTA stats unavailable for %s/%s/%s: %s", tournament_id, year, match_id, exc)
    if need_advanced:
        try:
            advanced_payload = api_get(base + "/advanced-stats")
        except (requests.RequestException, ValueError, TypeError) as exc:
            LOG.warning("WTA advanced-stats unavailable for %s/%s/%s: %s",
                        tournament_id, year, match_id, exc)
    metrics = extract_match_metrics(stats_payload, advanced_payload)
    basic_complete = any(not key.startswith("advanced_") for key in metrics)
    advanced_complete = any(key.startswith("advanced_") for key in metrics)
    return metrics, basic_complete, advanced_complete


def _normal_identity_text(value: object) -> str:
    raw = unicodedata.normalize("NFKD", str(value or ""))
    raw = "".join(ch for ch in raw if not unicodedata.combining(ch)).casefold()
    return " ".join(re.findall(r"[a-z0-9]+", raw))


def _wta_match_key(row: dict) -> tuple:
    players = tuple(sorted((_normal_identity_text(row.get("player_a")),
                            _normal_identity_text(row.get("player_b")))))
    return (
        str(row.get("match_date") or ""),
        _normal_identity_text(row.get("tournament")),
        players,
    )


def _wta_source_key(row: dict) -> tuple:
    event_id = str(row.get("source_event_id") or row.get("_event_id") or "")
    event_year = str(row.get("source_event_year") or row.get("_event_year") or "")
    match_id = str(row.get("source_match_id") or row.get("_match_id") or "")
    return (event_id, event_year, match_id) if event_id and event_year and match_id else ()


def _metrics_from_csv_row(row: dict) -> dict:
    metrics = {}
    for key, value in row.items():
        match = re.fullmatch(r"stat_(.+)_([ab])", str(key))
        if match and str(value or "").strip() != "":
            metrics.setdefault(match.group(1), {})[match.group(2)] = value
    return metrics


def _stats_completion_from_csv(row: dict) -> tuple[bool, bool]:
    metrics = _metrics_from_csv_row(row)
    basic_inferred = any(not key.startswith("advanced_") for key in metrics)
    advanced_inferred = any(key.startswith("advanced_") for key in metrics)
    basic_flag = str(row.get("stats_basic_complete") or "").strip()
    advanced_flag = str(row.get("stats_advanced_complete") or "").strip()
    basic = basic_flag in {"1", "true", "True"} if basic_flag else basic_inferred
    advanced = advanced_flag in {"1", "true", "True"} if advanced_flag else advanced_inferred
    return basic, advanced


def read_existing_wta_archive(path: Path) -> list[dict]:
    if not path.exists():
        return []
    with path.open("r", newline="", encoding="utf-8-sig") as handle:
        return list(csv.DictReader(handle))


def _find_existing_wta_row(row: dict, existing_rows: list[dict]) -> dict | None:
    source_key = _wta_source_key(row)
    if source_key:
        exact = [old for old in existing_rows if _wta_source_key(old) == source_key]
        if len(exact) == 1:
            return exact[0]
    key = _wta_match_key(row)
    exact = [old for old in existing_rows if _wta_match_key(old) == key]
    if len(exact) == 1:
        return exact[0]
    # Legacy CSVs have no WTA source IDs and tournament titles can vary slightly.
    pair = (key[0], key[2])
    fallback = [old for old in existing_rows
                if _wta_match_key(old)[0] == pair[0] and _wta_match_key(old)[2] == pair[1]]
    return fallback[0] if len(fallback) == 1 else None


def fetch_day_matches(
    match_day: date, *, delay: float = 0.15, include_stats: bool = True,
    max_tournaments: int = 50, existing_rows: list[dict] | None = None,
) -> tuple[list[dict], dict]:
    tournaments = discover_tournaments(match_day)
    if len(tournaments) > max_tournaments:
        raise RuntimeError(f"Refusing to fetch {len(tournaments)} WTA tournaments (limit {max_tournaments})")
    existing_rows = existing_rows or []
    output, seen = [], set()
    diagnostics = {
        "tournaments": len(tournaments), "raw_matches": 0, "singles_candidates": 0,
        "exported_matches": 0, "doubles_rejected": 0,
        "unfinished_or_unidentified": 0, "stats_matches": 0,
        "stats_endpoint_calls": 0, "skipped_complete_csv_matches": 0,
        "empty_or_incomplete_csv_matches_rechecked": 0,
    }
    for tournament in tournaments:
        group = tournament.get("tournamentGroup") or {}
        tournament_id = str(tournament.get("liveScoringId") or group.get("id"))
        year = int(tournament.get("year") or match_day.year)
        payload = api_get(f"/tournaments/{tournament_id}/{year}/matches", {
            "from": match_day.isoformat(), "to": match_day.isoformat(),
        })
        if not isinstance(payload, dict):
            LOG.warning("WTA matches endpoint returned invalid payload for %s/%s", tournament_id, year)
            continue
        api_tournament = payload.get("tournament") or tournament
        matches = payload.get("matches") or []
        diagnostics["raw_matches"] += len(matches)
        for match in matches:
            if not isinstance(match, dict):
                continue
            if str(match.get("DrawMatchType") or "").strip().upper() != "S":
                diagnostics["doubles_rejected"] += 1
                continue
            diagnostics["singles_candidates"] += 1
            row = parse_match(match, api_tournament, match_day)
            if row is None:
                diagnostics["unfinished_or_unidentified"] += 1
                continue
            identity = (row["_event_id"], row["_event_year"], row["_match_id"])
            if identity in seen:
                continue
            seen.add(identity)
            old = _find_existing_wta_row(row, existing_rows)
            if old:
                row["_metrics"] = _metrics_from_csv_row(old)
                row["stats_basic_complete"], row["stats_advanced_complete"] = _stats_completion_from_csv(old)
            else:
                row["_metrics"] = {}
                row["stats_basic_complete"] = 0
                row["stats_advanced_complete"] = 0

            need_basic = not bool(row["stats_basic_complete"])
            need_advanced = not bool(row["stats_advanced_complete"])
            if include_stats and row["_match_id"] and (need_basic or need_advanced):
                if old:
                    diagnostics["empty_or_incomplete_csv_matches_rechecked"] += 1
                new_metrics, basic_ok, advanced_ok = fetch_match_metrics(
                    tournament_id, year, row["_match_id"],
                    need_basic=need_basic, need_advanced=need_advanced,
                )
                for metric_name, pair in new_metrics.items():
                    row["_metrics"].setdefault(metric_name, {}).update(pair)
                row["stats_basic_complete"] = int(bool(row["stats_basic_complete"]) or basic_ok)
                row["stats_advanced_complete"] = int(bool(row["stats_advanced_complete"]) or advanced_ok)
                diagnostics["stats_matches"] += 1
                diagnostics["stats_endpoint_calls"] += int(need_basic) + int(need_advanced)
                time.sleep(max(0.0, delay))
            elif old and not need_basic and not need_advanced:
                diagnostics["skipped_complete_csv_matches"] += 1
            output.append(row)
    diagnostics["exported_matches"] = len(output)
    return output, diagnostics

def _metric_names(rows: list[dict]) -> list[str]:
    return sorted({name for row in rows for name in (row.get("_metrics") or {})})


def _csv_row(row: dict, metric_names: list[str]) -> dict:
    result = {key: row.get(key, "") for key in BASE_FIELDS}
    for name in metric_names:
        pair = (row.get("_metrics") or {}).get(name, {})
        result[f"stat_{name}_a"] = pair.get("a", "")
        result[f"stat_{name}_b"] = pair.get("b", "")
    return result


def enrich_odds_and_mto(rows: list[dict], match_day: date) -> dict:
    """Reuse tested, read-only Neon odds/MTO matching without touching WTA surface."""
    stats = {"neon_odds_rows": 0, "odds_pairs": 0, "mto_rows_checked": 0, "mto_flagged_players": 0}
    try:
        db_rows = load_neon_odds(match_day)
        stats["neon_odds_rows"] = len(db_rows)
    except Exception as exc:
        LOG.warning("Neon odds lookup unavailable; WTA odds stay blank: %s", exc)
        db_rows = None
    try:
        mto_entries = fetch_mto_entries()
    except Exception as exc:
        LOG.warning("MTO source unavailable; WTA MTO columns stay blank: %s", exc)
        mto_entries = None
    if db_rows is None and mto_entries is None:
        return stats
    shadow_rows = [dict(row) for row in rows]
    try:
        enrichment = enrich_archive_rows(shadow_rows, db_rows or [], mto_entries)
    except Exception as exc:
        LOG.warning("WTA Neon/MTO enrichment failed; continuing without it: %s", exc)
        return stats
    for original, enriched in zip(rows, shadow_rows):
        for key in ("winner_odds", "loser_odds", "winner_mto", "loser_mto"):
            original[key] = enriched.get(key, "")
    for key in ("odds_pairs", "mto_rows_checked", "mto_flagged_players"):
        stats[key] = enrichment.get(key, 0)
    return stats


def annual_archive_path(output_dir: Path, match_day: date) -> Path:
    """Return the single WTA results CSV for the match calendar year."""
    return Path(output_dir) / f"wta-{match_day.year}.csv"


def export_day(match_day: date, output_dir: Path, *, include_stats: bool = True,
               delay: float = 0.15, max_tournaments: int = 50) -> dict:
    output_dir.mkdir(parents=True, exist_ok=True)
    output = annual_archive_path(output_dir, match_day)
    existing_rows = read_existing_wta_archive(output)
    rows, diagnostics = fetch_day_matches(
        match_day, delay=delay, include_stats=include_stats,
        max_tournaments=max_tournaments, existing_rows=existing_rows,
    )
    enrichment = enrich_odds_and_mto(rows, match_day) if rows else {
        "neon_odds_rows": 0, "odds_pairs": 0, "mto_rows_checked": 0, "mto_flagged_players": 0,
    }
    metric_names = sorted(
        {name for row in rows for name in (row.get("_metrics") or {})}
        | {match.group(1) for old in existing_rows for key in old
           if (match := re.fullmatch(r"stat_(.+)_([ab])", str(key)))}
    )
    fields = BASE_FIELDS + [f"stat_{name}_{side}" for name in metric_names for side in ("a", "b")]
    fields += list(dict.fromkeys(key for old in existing_rows for key in old if key not in fields))

    merged_rows = list(existing_rows)
    seen_existing = set()
    for row in rows:
        fresh = _csv_row(row, metric_names)
        old = _find_existing_wta_row(row, existing_rows)
        if old is not None:
            merged = dict(old)
            for key, value in fresh.items():
                if value is not None and str(value).strip() != "":
                    merged[key] = value
            old_index = next((i for i, item in enumerate(merged_rows) if item is old), None)
            if old_index is not None:
                merged_rows[old_index] = merged
                seen_existing.add(old_index)
            else:
                merged_rows.append(merged)
        else:
            merged_rows.append(fresh)

    merged_rows.sort(key=lambda r: (
        str(r.get("match_date") or ""), str(r.get("tournament") or ""),
        str(r.get("player_a") or ""), str(r.get("player_b") or "")
    ))
    temporary = output.with_suffix(".csv.tmp")
    with temporary.open("w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(merged_rows)
    temporary.replace(output)
    return {
        "date": match_day.isoformat(), "output": str(output), "columns": len(fields),
        "existing_csv_rows": len(existing_rows),
        "final_csv_rows": len(merged_rows),
        **diagnostics, **enrichment,
    }

def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--date", help="Match date YYYY-MM-DD; default is yesterday in Europe/Warsaw")
    parser.add_argument("--output-dir", default=str(ROOT / "data" / "archives"))
    parser.add_argument("--delay", type=float, default=0.15)
    parser.add_argument("--max-tournaments", type=int, default=50)
    parser.add_argument("--no-stats", action="store_true", help="Skip per-match stats endpoints")
    args = parser.parse_args()
    target = date.fromisoformat(args.date) if args.date else (
        datetime.now(ZoneInfo("Europe/Warsaw")).date() - timedelta(days=1)
    )
    result = export_day(
        target, Path(args.output_dir), include_stats=not args.no_stats,
        delay=args.delay, max_tournaments=args.max_tournaments,
    )
    import json
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    raise SystemExit(main())
