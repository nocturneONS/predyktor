#!/usr/bin/env python3
"""Experimental WTA results archive exporter using the official WTA API."""
from __future__ import annotations

import argparse
import csv
import logging
import re
import sys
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
    "player_a", "player_b", "winner", "score", "sets_a", "sets_b",
    "result_type", "duration", "winner_odds", "loser_odds",
    "winner_mto", "loser_mto",
]
META_STATS_KEYS = {"eventyear", "eventid", "matchid", "setnum", "settime", "scorea", "scoreb", "scoretb"}
SESSION = requests.Session()
SESSION.headers.update({
    "Accept": "*/*", "Origin": SITE_ROOT, "Referer": SITE_ROOT + "/",
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/158.0.0.0 Safari/537.36",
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


def fetch_match_metrics(tournament_id: str, year: int, match_id: str) -> dict:
    base = f"/tournaments/{tournament_id}/{year}/matches/{match_id}"
    payloads = []
    for endpoint in ("stats", "advanced-stats"):
        try:
            payloads.append(api_get(base + "/" + endpoint))
        except (requests.RequestException, ValueError, TypeError) as exc:
            LOG.warning("WTA %s unavailable for %s/%s/%s: %s",
                        endpoint, tournament_id, year, match_id, exc)
            payloads.append(None)
    return extract_match_metrics(payloads[0], payloads[1])


def fetch_day_matches(match_day: date, *, delay: float = 0.15,
                      include_stats: bool = True, max_tournaments: int = 50) -> tuple[list[dict], dict]:
    tournaments = discover_tournaments(match_day)
    if len(tournaments) > max_tournaments:
        raise RuntimeError(f"Refusing to fetch {len(tournaments)} WTA tournaments (limit {max_tournaments})")
    output, seen = [], set()
    diagnostics = {
        "tournaments": len(tournaments), "raw_matches": 0, "singles_candidates": 0,
        "exported_matches": 0, "doubles_rejected": 0,
        "unfinished_or_unidentified": 0, "stats_matches": 0,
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
            if include_stats and row["_match_id"]:
                row["_metrics"] = fetch_match_metrics(tournament_id, year, row["_match_id"])
                diagnostics["stats_matches"] += 1
                time.sleep(max(0.0, delay))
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


def export_day(match_day: date, output_dir: Path, *, include_stats: bool = True,
               delay: float = 0.05, max_tournaments: int = 50) -> dict:
    rows, diagnostics = fetch_day_matches(
        match_day, delay=delay, include_stats=include_stats, max_tournaments=max_tournaments,
    )
    enrichment = enrich_odds_and_mto(rows, match_day)
    rows.sort(key=lambda r: (r["tournament"], r["player_a"], r["player_b"]))
    metric_names = _metric_names(rows)
    fields = BASE_FIELDS + [f"stat_{name}_{side}" for name in metric_names for side in ("a", "b")]
    output_dir.mkdir(parents=True, exist_ok=True)
    output = output_dir / f"{match_day.isoformat()}.csv"
    temporary = output.with_suffix(".csv.tmp")
    with temporary.open("w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(_csv_row(row, metric_names) for row in rows)
    temporary.replace(output)
    return {
        "date": match_day.isoformat(), "output": str(output), "columns": len(fields),
        **diagnostics, **enrichment,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--date", help="Match date YYYY-MM-DD; default is yesterday in Europe/Warsaw")
    parser.add_argument("--output-dir", default=str(ROOT / "data" / "experimental" / "wta-api"))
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
