"""Read-only official match results and MTO flags from annual ATP/WTA CSV archives.

The CSV archive is the single source of truth for official results. This module
never connects to NeonDB and never makes network requests.
"""
from __future__ import annotations

import csv
import re
import unicodedata
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_ARCHIVE_ROOT = ROOT / "data" / "archives"
WARSAW = ZoneInfo("Europe/Warsaw")


def _normalize(value: object) -> str:
    raw = unicodedata.normalize("NFKD", str(value or ""))
    raw = "".join(ch for ch in raw if not unicodedata.combining(ch)).casefold()
    raw = raw.translate(str.maketrans({"ł": "l", "ø": "o", "đ": "d", "ß": "ss", "æ": "ae", "œ": "oe"}))
    return " ".join(re.sub(r"[^a-z0-9]+", " ", raw).split())


def _same_person(left: object, right: object) -> bool:
    a, b = _normalize(left), _normalize(right)
    if not a or not b:
        return False
    if a == b:
        return True
    at, bt = a.split(), b.split()
    if sorted(at) == sorted(bt):
        return True
    substantive_a = sorted(token for token in at if len(token) > 1)
    substantive_b = sorted(token for token in bt if len(token) > 1)
    if len(substantive_a) >= 2 and substantive_a == substantive_b:
        return True
    # TDI abbreviates first names (e.g. "M.Bouzige"). Match an initial only
    # when the full surname also agrees; never match on a shared first name.
    if len(at) >= 2 and len(bt) >= 2 and at[-1] == bt[-1]:
        if len(at[0]) == 1 and bt[0].startswith(at[0]):
            return True
        if len(bt[0]) == 1 and at[0].startswith(bt[0]):
            return True
    return False


def _int_or_none(value: object) -> int | None:
    try:
        raw = str(value or "").strip()
        return int(raw) if raw else None
    except (TypeError, ValueError):
        return None


def _tour(value: object, folder: str) -> str:
    raw = f"{value or ''} {folder}".casefold()
    if "wta" in raw:
        return "WTA"
    if "challenger" in raw:
        return "CHALLENGER"
    return "ATP"


def _source_provider(value: object, folder: str, tour: str) -> str:
    explicit = str(value or "").strip().upper()
    if explicit:
        return explicit
    if folder == "atp-tour":
        return "ATP_TOUR"
    return "WTA" if tour == "WTA" else "TDI"


def _csv_files(root: Path):
    # Annual ATP/WTA files are the primary layout. Provider-specific daily
    # folders remain supported during migration, including an independently
    # scraped ATP Tour fallback archive. The folder identity is deliberately
    # preserved so ATP Tour rows cannot be mistaken for TDI rows.
    layouts = (
        ("atp-*.csv", "atp-tdi"),
        ("wta-*.csv", "wta-api"),
    )
    for pattern, folder in layouts:
        yield from ((path, folder) for path in sorted(root.glob(pattern)))
    for folder in ("atp-tdi", "wta-api", "atp-tour"):
        directory = root / folder
        if directory.exists():
            yield from ((path, folder) for path in sorted(directory.glob("*.csv")))


def load_official_results(
    archive_root: str | Path | None = None,
    *,
    start_date: date | None = None,
    end_date: date | None = None,
) -> list[dict]:
    """Load normalized final results from CSV, optionally restricting match dates."""
    from src.settlement import parse_next_gen_score_sets, parse_score_sets

    root = Path(archive_root) if archive_root else DEFAULT_ARCHIVE_ROOT
    output: list[dict] = []
    for path, folder in _csv_files(root):
        try:
            with path.open("r", encoding="utf-8-sig", newline="") as handle:
                rows = csv.DictReader(handle)
                for row in rows:
                    try:
                        match_date = date.fromisoformat(str(row.get("match_date") or "")[:10])
                    except ValueError:
                        continue
                    if start_date and match_date < start_date:
                        continue
                    if end_date and match_date > end_date:
                        continue
                    player_a = str(row.get("player_a") or "").strip()
                    player_b = str(row.get("player_b") or "").strip()
                    if not player_a or not player_b:
                        continue

                    tour = _tour(row.get("tour"), folder)
                    result_type = str(row.get("result_type") or "regular").strip().casefold()
                    if result_type in {"ret", "ret.", "retired"}:
                        result_type = "retirement"
                    elif result_type in {"wo", "w.o.", "walk-over"}:
                        result_type = "walkover"
                    winner = str(row.get("winner") or "").strip()
                    winner_a = _same_person(winner, player_a)
                    winner_b = _same_person(winner, player_b)
                    winner_side = "A" if winner_a and not winner_b else "B" if winner_b and not winner_a else None

                    sets_a = _int_or_none(row.get("sets_a"))
                    sets_b = _int_or_none(row.get("sets_b"))
                    score_raw = str(row.get("score") or "").strip()
                    parsed_score = None
                    if sets_a is None or sets_b is None:
                        if "next gen" in str(row.get("tournament") or "").casefold():
                            parsed_score = parse_next_gen_score_sets(score_raw)
                        if not parsed_score:
                            parsed_score = parse_score_sets(score_raw)
                        if parsed_score:
                            sets_a, sets_b = parsed_score

                    if result_type == "regular" and winner_side is None and sets_a is not None and sets_b is not None and sets_a != sets_b:
                        winner_side = "A" if sets_a > sets_b else "B"
                        winner = player_a if winner_side == "A" else player_b

                    if result_type == "regular" and winner_side is None:
                        # Do not publish a result that cannot identify its winner.
                        continue

                    provider = _source_provider(row.get("source_provider"), folder, tour)
                    source_id = str(row.get("source_match_id") or "").strip()
                    if not source_id:
                        source_id = "CSV:" + ":".join((
                            tour, match_date.isoformat(), _normalize(player_a), _normalize(player_b)
                        ))
                    city = str(row.get("city") or "").strip()
                    tournament_slug = re.sub(r"[^a-z0-9]+", "-", _normalize(city)).strip("-") or None
                    source_url = str(row.get("source_url") or "").strip()
                    if not source_url and provider == "TDI":
                        source_url = f"https://results.tennisdata.com/en/results/{source_id}"

                    output.append({
                        "tour": tour,
                        "match_date": match_date,
                        "player_a": player_a,
                        "player_b": player_b,
                        "winner_side": winner_side,
                        "winner_name": winner or None,
                        "score_raw": score_raw,
                        "set_score_a": sets_a,
                        "set_score_b": sets_b,
                        "result_type": result_type,
                        "source": provider,
                        "source_match_id": source_id,
                        "source_url": source_url or None,
                        "source_status": "final" if result_type in {"regular", "walkover", "retirement", "cancelled"} else "unknown",
                        "tournament": str(row.get("tournament") or "").strip(),
                        "tournament_slug": tournament_slug,
                        "city": city,
                    })
        except (OSError, UnicodeError, csv.Error):
            # A corrupt daily file must not make all other dates unavailable.
            continue
    return output


def load_mto_alerts(
    archive_root: str | Path | None = None,
    *,
    today: date | None = None,
    lookback_days: int = 7,
) -> dict[str, int]:
    """Return latest MTO age per player using winner_mto/loser_mto CSV columns."""
    root = Path(archive_root) if archive_root else DEFAULT_ARCHIVE_ROOT
    current = today or datetime.now(WARSAW).date()
    cutoff = current - timedelta(days=lookback_days)
    alerts: dict[str, tuple[date, str]] = {}
    for path, _folder in _csv_files(root):
        try:
            with path.open("r", encoding="utf-8-sig", newline="") as handle:
                for row in csv.DictReader(handle):
                    try:
                        match_date = date.fromisoformat(str(row.get("match_date") or "")[:10])
                    except ValueError:
                        continue
                    if match_date < cutoff or match_date > current:
                        continue
                    player_a = str(row.get("player_a") or "").strip()
                    player_b = str(row.get("player_b") or "").strip()
                    winner = str(row.get("winner") or "").strip()
                    if _same_person(winner, player_a) and not _same_person(winner, player_b):
                        winner_name, loser_name = player_a, player_b
                    elif _same_person(winner, player_b) and not _same_person(winner, player_a):
                        winner_name, loser_name = player_b, player_a
                    else:
                        continue
                    for name, flag in (
                        (winner_name, row.get("winner_mto")),
                        (loser_name, row.get("loser_mto")),
                    ):
                        if str(flag or "").strip().casefold() not in {"1", "true", "yes", "y"}:
                            continue
                        key = _normalize(name)
                        previous = alerts.get(key)
                        if key and (previous is None or match_date > previous[0]):
                            alerts[key] = (match_date, name)
        except (OSError, UnicodeError, csv.Error):
            continue
    return {name: (current - match_date).days for match_date, name in alerts.values()}


def mark_finished_events_from_archive(conn, official_results: list[dict]) -> dict[str, int]:
    """Mark canonical fixtures finished without copying their official scores into Neon."""
    if not official_results:
        return {"checked": 0, "marked_finished": 0, "ambiguous": 0}

    from src.settlement import find_match_candidates

    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT e.id,e.scheduled_at AS kickoff_utc,e.tournament_name,
                   e.tournament_name AS tourney_name,e.competition_label,e.status,
                   pa.display_name AS player_a,pb.display_name AS player_b
            FROM public.tennis_events e
            JOIN public.tennis_players pa ON pa.id=e.player_a_id
            JOIN public.tennis_players pb ON pb.id=e.player_b_id
            WHERE e.scheduled_at >= now() - interval '30 days'
              AND e.scheduled_at <= now()
              AND lower(COALESCE(e.status,'')) NOT IN ('finished','completed','cancelled')
            ORDER BY e.scheduled_at
            """
        )
        events = cur.fetchall()

    by_tour = {
        tour: [
            row for row in official_results
            if row.get("tour") == tour
            and row.get("source_status") == "final"
            and row.get("result_type") in {"regular", "walkover", "retirement", "cancelled"}
        ]
        for tour in ("ATP", "CHALLENGER", "WTA")
    }
    checked = marked = ambiguous = 0
    for event in events:
        label = f"{event.get('competition_label') or ''} {event.get('tournament_name') or ''}".casefold()
        tour = "WTA" if "wta" in label else "CHALLENGER" if "challenger" in label else "ATP" if "atp" in label else None
        if not tour:
            continue
        checked += 1
        candidates = find_match_candidates(event, by_tour[tour])
        if len(candidates) > 1:
            ambiguous += 1
            continue
        if len(candidates) != 1:
            continue
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE public.tennis_events
                SET status='finished',updated_at=now()
                WHERE id=%s AND lower(COALESCE(status,'')) NOT IN ('finished','completed','cancelled')
                """,
                (event["id"],),
            )
            marked += max(0, cur.rowcount)
    if hasattr(conn, "commit"):
        conn.commit()
    return {"checked": checked, "marked_finished": marked, "ambiguous": ambiguous}
