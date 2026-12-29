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


def _same_person(
    left: object, right: object, *, allow_tdi_initials: bool = False
) -> bool:
    """Delegate winner identity checks to the shared source-aware matcher."""
    from src.settlement import _same_player_identity

    return _same_player_identity(
        left, right, allow_tdi_initials=allow_tdi_initials
    )



def _int_or_none(value: object) -> int | None:
    try:
        raw = str(value or "").strip()
        return int(raw) if raw else None
    except (TypeError, ValueError):
        return None


def _tour(value: object, folder: str, tournament: object = "") -> str:
    raw = f"{value or ''} {folder}".casefold()
    if "wta" in raw:
        return "WTA"
    tournament_key = _normalize(tournament)
    challenger_events = {
        "a rete park challenger",
        "bangkok open 4",
        "blumenau open de tenis",
        "la paz 2 open",
    }
    if "challenger" in raw or "challenger" in tournament_key or tournament_key in challenger_events:
        return "CHALLENGER"
    return "ATP"


def _csv_files(root: Path):
    # Annual files are the primary layout. Keep support for the former
    # per-day subdirectories so an explicitly supplied legacy archive root
    # remains readable during migration.
    for pattern, folder in (("atp-*.csv", "atp-tdi"), ("wta-*.csv", "wta-api")):
        yield from ((path, folder) for path in sorted(root.glob(pattern)))
    for folder in ("atp-tdi", "wta-api"):
        directory = root / folder
        if directory.exists():
            yield from ((path, folder) for path in sorted(directory.glob("*.csv")))


def _has_incomplete_final_set(score: object, *, next_gen: bool = False) -> bool:
    """Detect a final score pair that cannot represent a completed set."""
    raw = str(score or "").strip()
    if next_gen:
        raw = re.sub(r"\([^)]*\)", " ", raw)
    pairs = re.findall(r"(?<!\d)(\d{1,2})\s*[-:]\s*(\d{1,2})(?!\d)", raw)
    if not pairs:
        return False
    a, b = map(int, pairs[-1])
    if next_gen:
        completed = ((a == 4 and b <= 3) or (b == 4 and a <= 3)
                     or (a == 5 and b == 4) or (b == 5 and a == 4))
    else:
        completed = ((a >= 6 and a - b >= 2) or (a == 7 and b in (5, 6))
                     or (b >= 6 and b - a >= 2) or (b == 7 and a in (5, 6)))
    return not completed


def _parse_retirement_set_counts(score: object, *, next_gen: bool = False) -> tuple[int, int] | None:
    """Count only completed sets in a retirement score, including tied set counts."""
    raw = str(score or "").strip()
    if next_gen:
        # Ignore tiebreak annotations such as 4-3(7-5).
        raw = re.sub(r"\([^)]*\)", " ", raw)
    pairs = re.findall(r"(?<!\d)(\d{1,2})\s*[-:]\s*(\d{1,2})(?!\d)", raw)
    if not pairs:
        return None

    sets_a = sets_b = 0
    for raw_a, raw_b in pairs:
        a, b = int(raw_a), int(raw_b)
        if next_gen:
            completed = (
                (a == 4 and b <= 3) or (b == 4 and a <= 3)
                or (a == 5 and b == 4) or (b == 5 and a == 4)
            )
        else:
            completed = (
                (a >= 6 and a - b >= 2) or (a == 7 and b in (5, 6))
                or (b >= 6 and b - a >= 2) or (b == 7 and a in (5, 6))
            )
        if completed:
            if a > b:
                sets_a += 1
            elif b > a:
                sets_b += 1
    return sets_a, sets_b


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

                    tour = _tour(row.get("tour"), folder, row.get("tournament"))
                    result_type = str(row.get("result_type") or "regular").strip().casefold()
                    if result_type in {"ret", "ret.", "retired"}:
                        result_type = "retirement"
                    elif result_type in {"wo", "w.o.", "walk-over"}:
                        result_type = "walkover"
                    provider = str(row.get("source_provider") or "").strip().upper()
                    if not provider:
                        provider = "WTA" if tour == "WTA" else "TDI"
                    allow_tdi_initials = provider == "TDI"
                    winner = str(row.get("winner") or "").strip()
                    winner_a = _same_person(
                        winner, player_a, allow_tdi_initials=allow_tdi_initials
                    )
                    winner_b = _same_person(
                        winner, player_b, allow_tdi_initials=allow_tdi_initials
                    )
                    winner_side = "A" if winner_a and not winner_b else "B" if winner_b and not winner_a else None

                    sets_a = _int_or_none(row.get("sets_a"))
                    sets_b = _int_or_none(row.get("sets_b"))
                    score_raw = str(row.get("score") or "").strip()
                    parsed_score = None
                    is_next_gen = "next gen" in str(row.get("tournament") or "").casefold()
                    if result_type == "retirement":
                        # CSV totals may include the unfinished retirement set.
                        # Recompute from raw score and preserve 1:1 / 2:2 ties.
                        parsed_score = _parse_retirement_set_counts(
                            score_raw, next_gen=is_next_gen
                        )
                        sets_a, sets_b = parsed_score if parsed_score is not None else (None, None)
                    elif sets_a is None or sets_b is None:
                        if is_next_gen:
                            parsed_score = parse_next_gen_score_sets(score_raw)
                        if not parsed_score:
                            parsed_score = parse_score_sets(score_raw)
                        if parsed_score:
                            sets_a, sets_b = parsed_score

                    # Reject a partial final set even if stale winner/set columns exist.
                    if result_type == "regular" and _has_incomplete_final_set(
                        score_raw, next_gen=is_next_gen
                    ):
                        continue

                    if result_type == "regular" and winner_side is None and sets_a is not None and sets_b is not None and sets_a != sets_b:
                        winner_side = "A" if sets_a > sets_b else "B"
                        winner = player_a if winner_side == "A" else player_b

                    if result_type == "regular" and winner_side is None:
                        # Do not publish a result that cannot identify its winner.
                        continue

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
    for path, folder in _csv_files(root):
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
                    allow_tdi_initials = (
                        str(row.get("source_provider") or "").strip().upper() == "TDI"
                        or "tdi" in folder.casefold()
                    )
                    if (
                        _same_person(winner, player_a, allow_tdi_initials=allow_tdi_initials)
                        and not _same_person(winner, player_b, allow_tdi_initials=allow_tdi_initials)
                    ):
                        winner_name, loser_name = player_a, player_b
                    elif (
                        _same_person(winner, player_b, allow_tdi_initials=allow_tdi_initials)
                        and not _same_person(winner, player_a, allow_tdi_initials=allow_tdi_initials)
                    ):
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


def _archive_event_result_payload(event: dict, result: dict) -> dict | None:
    """Orient one uniquely matched official archive result to canonical event A/B."""
    import json
    from src.settlement import (
        _oriented_result, completed_score, parse_next_gen_score_sets,
    )

    oriented = _oriented_result(event, result)
    if not oriented.get("_orientation_valid"):
        return None
    result_type = str(oriented.get("result_type") or "").casefold()
    source_match_id = str(oriented.get("source_match_id") or "").strip()
    if not source_match_id:
        return None
    if result_type not in {"regular", "walkover", "retirement", "cancelled"}:
        return None
    if result_type == "regular":
        if oriented.get("winner_side") not in {"A", "B"}:
            return None
        # Do not mark an event resolved/finished from a source row that only
        # contains one completed set. Prediction settlement already enforces
        # best_of; event reconciliation must apply the same completion rule.
        best_of = int(event.get("best_of") or 3)
        tournament = str(oriented.get("tournament") or event.get("tourney_name") or "").casefold()
        next_gen = "next gen" in tournament
        score = (oriented.get("set_score_a"), oriented.get("set_score_b"))
        if next_gen:
            parsed = parse_next_gen_score_sets(oriented.get("score_raw"))
            if parsed:
                score = parsed
        if not completed_score(
            score if score[0] is not None and score[1] is not None else None,
            best_of,
            next_gen=next_gen,
        ):
            return None
    match_date = oriented.get("match_date")
    return {
        "source": oriented.get("source"),
        "source_match_id": source_match_id,
        "source_url": oriented.get("source_url"),
        "source_status": oriented.get("source_status"),
        "tournament": oriented.get("tournament"),
        "match_date": match_date.isoformat() if hasattr(match_date, "isoformat") else str(match_date or ""),
        "player_a": event.get("player_a"),
        "player_b": event.get("player_b"),
        "source_player_a": result.get("player_a"),
        "source_player_b": result.get("player_b"),
        "winner_side": oriented.get("winner_side"),
        "winner_name": oriented.get("winner_name"),
        "score_raw": oriented.get("score_raw"),
        "set_score_a": oriented.get("set_score_a"),
        "set_score_b": oriented.get("set_score_b"),
        "result_type": result_type,
        "fetched_at": datetime.now().astimezone().isoformat(),
    }


def mark_finished_events_from_archive(conn, official_results: list[dict]) -> dict[str, int]:
    """Attach unique official CSV results to canonical events, including already-finished fixtures.

    Some bookmaker feeds mark an event finished before the official result archive
    has been reconciled. Such rows must remain eligible until metadata.result is
    populated; filtering only on event status permanently stranded them without
    a score and left them in the Admin result-review queue.
    """
    if not official_results:
        return {"checked": 0, "marked_finished": 0, "results_attached": 0, "ambiguous": 0}

    from datetime import timezone
    from src.settlement import find_match_candidates

    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT e.id,e.scheduled_at AS kickoff_utc,e.tournament_name,
                   e.tournament_name AS tourney_name,e.competition_label,e.status,e.metadata,
                   pa.display_name AS player_a,pb.display_name AS player_b,
                   COALESCE(
                     (SELECT MAX(p.best_of) FROM public.predictions p
                      WHERE p.provider_match_id=e.id::text),
                     CASE WHEN lower(COALESCE(e.tournament_name,'')) LIKE '%next gen%' THEN 5 ELSE 3 END
                   ) AS best_of
            FROM public.tennis_events e
            JOIN public.tennis_players pa ON pa.id=e.player_a_id
            JOIN public.tennis_players pb ON pb.id=e.player_b_id
            WHERE e.scheduled_at >= now() - interval '30 days'
              AND e.scheduled_at <= now()
              AND COALESCE(e.metadata->'result','null'::jsonb) = 'null'::jsonb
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
    checked = marked = attached = ambiguous = 0
    for event in events:
        label = f"{event.get('competition_label') or ''} {event.get('tournament_name') or ''}".casefold()
        tour = "WTA" if "wta" in label else "CHALLENGER" if "challenger" in label else "ATP" if "atp" in label else None
        if not tour:
            continue
        checked += 1
        kickoff = event.get("kickoff_utc")
        if isinstance(kickoff, datetime):
            if kickoff.tzinfo is None:
                kickoff = kickoff.replace(tzinfo=timezone.utc)
            event_for_match = {**event, "kickoff_utc": kickoff.astimezone(WARSAW)}
        else:
            event_for_match = event
        candidates = find_match_candidates(event_for_match, by_tour[tour])
        if len(candidates) > 1:
            ambiguous += 1
            continue
        if len(candidates) != 1:
            continue

        payload = _archive_event_result_payload(event_for_match, candidates[0])
        if not payload:
            continue
        result_type = str(payload.get("result_type") or "").casefold()
        if result_type not in {"regular", "walkover", "retirement", "cancelled"}:
            continue
        import json
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE public.tennis_events
                SET status=CASE WHEN %s = 'cancelled' THEN 'cancelled' ELSE 'finished' END,
                    metadata=jsonb_set(
                      jsonb_set(COALESCE(metadata,'{}'::jsonb),'{result}',%s::jsonb,true),
                      '{result_review}',
                      COALESCE(metadata->'result_review','{}'::jsonb) ||
                        jsonb_build_object(
                          'status','resolved',
                          'decision_note','resolved_from_official_archive',
                          'resolved_at',now(),
                          'source','annual_official_results_archive'
                        ),
                      true
                    ),
                    updated_at=now()
                WHERE id=%s
                  AND COALESCE(metadata->'result','null'::jsonb) = 'null'::jsonb
                """,
                (result_type, json.dumps(payload, ensure_ascii=False), event["id"]),
            )
            if cur.rowcount:
                attached += 1
                if str(event.get("status") or "").casefold() not in {"finished","completed","cancelled"}:
                    marked += 1
    if hasattr(conn, "commit"):
        conn.commit()
    return {
        "checked": checked,
        "marked_finished": marked,
        "results_attached": attached,
        "ambiguous": ambiguous,
    }
