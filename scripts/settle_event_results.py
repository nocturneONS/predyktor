"""Populate official final results on canonical tennis_events, independently of predictions."""
from __future__ import annotations

import argparse
import json
import logging
import os
import re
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
    TreeParser, classes, descendants, normalize_name, parse_score_sets, _tournament_tokens,
    settle_predictions,
)

LOG = logging.getLogger("predyktor.event_results")
TDI_ROOT = "https://results.tennisdata.com"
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


def _tdi_name_tokens(value: object) -> set[str]:
    return {token for token in normalize_name(value).split() if len(token) > 1}


def _tdi_alias_value(value: object, aliases: dict[str, str] | None = None) -> str:
    normalized = normalize_name(value)
    return (aliases or {}).get(normalized, str(value or ""))


def _tdi_name_matches(left: object, right: object, aliases: dict[str, str] | None = None) -> bool:
    canonical_right = _tdi_alias_value(right, aliases)
    return bool(_tdi_name_tokens(left) & _tdi_name_tokens(canonical_right))


def _tdi_pair_matches(event: dict, result: dict, player_aliases: dict[str, str] | None = None) -> bool:
    direct = (
        _tdi_name_matches(event["player_a"], result["player_a"], player_aliases)
        and _tdi_name_matches(event["player_b"], result["player_b"], player_aliases)
    )
    reverse = (
        _tdi_name_matches(event["player_a"], result["player_b"], player_aliases)
        and _tdi_name_matches(event["player_b"], result["player_a"], player_aliases)
    )
    return direct or reverse


def _parse_tdi_detail(html: str, detail_url: str, tour: str, expected_date: date | None = None) -> dict | None:
    parser = TreeParser()
    parser.feed(html)
    completed = next(
        (node.text() for node in descendants(parser.root, tag="p")
         if "Completed on" in node.text()),
        "",
    )
    date_match = re.search(r"Completed on\s+(\d{1,2}\s+[A-Za-z]{3}\s+\d{4})", completed)
    if date_match:
        try:
            match_date = datetime.strptime(date_match.group(1), "%d %b %Y").date()
        except ValueError:
            return None
    elif expected_date is not None:
        # Cancelled / walkover pages may not expose "Completed on".
        match_date = expected_date
    else:
        return None

    location = re.search(r"\bat\s+(.+?)\s+in\s+(.+?),\s+([^,]+)$", completed)
    tournament = location.group(1).strip() if location else ""
    city = location.group(2).strip() if location else ""
    tournament_slug = normalize_name(city).replace(" ", "-") if city else None

    player_names = []
    for node in descendants(parser.root, tag="span"):
        cls = classes(node)
        if "w-full" in cls and "truncate" in cls and "text-lg" in " ".join(cls):
            name = node.text().strip()
            if name and name not in player_names:
                player_names.append(name)
        if len(player_names) >= 2:
            break
    if len(player_names) != 2:
        return None

    score_grids = [
        node for node in descendants(parser.root, tag="div")
        if "grid" in classes(node) and "gap-0" in classes(node)
    ]
    page_text = parser.root.text().casefold()
    explicit_cancelled = bool(re.search(r"\b(cancelled|canceled|postponed|not played)\b", page_text))
    explicit_retirement = bool(re.search(r"\b(ret|retired|retirement)\b", page_text))
    if len(score_grids) < 2 and not (explicit_cancelled or explicit_retirement):
        return None
    def base_set_scores(grid):
        values = []
        cells = [child for child in grid.children if getattr(child, "tag", None) == "div"]
        for cell in cells:
            score_span = next(
                (span for span in descendants(cell, tag="span")
                 if "text-center" in classes(span) and "tabular-nums" in classes(span)),
                None,
            )
            if score_span:
                found = re.search(r"\b\d{1,2}\b", score_span.text())
                if found:
                    values.append(int(found.group(0)))
        return values

    score_a = base_set_scores(score_grids[0]) if len(score_grids) >= 1 else []
    score_b = base_set_scores(score_grids[1]) if len(score_grids) >= 2 else []
    score_raw = " ".join(f"{a}-{b}" for a, b in zip(score_a, score_b))
    # Status markers can appear outside paragraph nodes in TDI's detail page.
    # Inspect the complete page text; never infer a retirement from a 1:1 set score.
    status_lower = page_text
    is_cancelled = bool(re.search(r"\b(cancelled|canceled|postponed|not played)\b", status_lower))
    is_retirement = bool(re.search(r"\b(ret|retired|retirement)\b", status_lower))
    set_score = parse_score_sets(score_raw)
    # Next Gen uses first-to-four sets. TDI's score grid may not include the
    # tournament label reliably, so detect its distinctive 4-game set format
    # when standard tennis parsing found no completed score.
    if not set_score and tour == "ATP":
        from src.settlement import parse_next_gen_score_sets
        next_gen_score = parse_next_gen_score_sets(score_raw)
        if next_gen_score:
            set_score = next_gen_score
    if is_cancelled:
        result_type, winner_side = "cancelled", None
    elif is_retirement:
        result_type = "retirement"
        winner_side = None
    else:
        result_type = "regular"
        if not set_score or max(set_score) < 2 or min(set_score) > 1:
            return None
        winner_side = "A" if set_score[0] > set_score[1] else "B"
    source_match_id = detail_url.rstrip("/").rsplit("/", 1)[-1]
    if not re.fullmatch(r"[0-9a-f-]{36}", source_match_id, re.I):
        return None
    return {
        "tour": tour, "match_date": match_date,
        "player_a": player_names[0], "player_b": player_names[1],
        "winner_side": winner_side, "score_raw": score_raw,
        "set_score_a": set_score[0] if set_score else None, "set_score_b": set_score[1] if set_score else None,
        "result_type": result_type, "source": "TDI",
        "source_match_id": f"TDI:{source_match_id}",
        "source_url": detail_url, "source_status": "final",
        "tournament": f"{tournament} {city}".strip(),
        "tournament_slug": tournament_slug,
    }



def _tdi_event_is_doubles(event: dict) -> bool:
    label = " ".join(str(event.get(key) or "") for key in ("tournament_name","competition_label")).casefold()
    return any(token in label for token in ("debel", "doubles", "double", "m-", "w-")) and (
        "doubles" in label or "debel" in label or "singiel" in label or "singles" in label
    )


def _tdi_candidate_is_doubles(result: dict) -> bool:
    names = (str(result.get("player_a") or ""), str(result.get("player_b") or ""))
    # Official TDI result details may put team members in a single player slot.
    # A parsed singles player is a single surname/initial or a conventional
    # multi-part personal name; team names are marked by explicit separators.
    joined = " ".join(names).casefold()
    return bool(re.search(r"\b(doubles|double|doubles draw)\b|&| / |\+", joined))


def fetch_tdi_results_for_date(
    target_date: date, tour: str, events: list[dict], aliases: dict | None = None
) -> list[dict]:
    aliases = aliases or {}
    player_aliases = aliases.get("player", {})
    html = fetch_text(f"{TDI_ROOT}/en", origin=TDI_ROOT)
    parser = TreeParser()
    parser.feed(html)
    target_dates = {target_date + timedelta(days=offset) for offset in (-1, 0, 1)}
    date_strings = {item.strftime("%d/%m/%Y") for item in target_dates}
    candidate_urls = {}
    for anchor in descendants(parser.root, tag="a"):
        href = anchor.attrs.get("href") or ""
        if not re.fullmatch(r"/en/results/[0-9a-f-]{36}", href, re.I):
            continue
        label = anchor.text()
        date_match = re.search(r"\b(\d{2}/\d{2}/\d{4})\b", label)
        if not date_match or date_match.group(1) not in date_strings:
            continue
        # TDI's listing often abbreviates or reorders player names (for
        # example "J.Kumstat"), so filtering here by full event names can
        # discard the correct match before its detail page is inspected.
        # Collect date-matching details first; exact player-pair matching is
        # performed later against the parsed participant names.
        candidate_urls[TDI_ROOT + href] = []
    if len(candidate_urls) > 180:
        raise RuntimeError(f"TDI returned too many candidate matches for {target_date}: {len(candidate_urls)}")

    results = []
    for detail_url in candidate_urls:
        try:
            detail_html = fetch_text(detail_url, origin=TDI_ROOT)
        except Exception as exc:
            LOG.warning("TDI match detail unavailable %s: %s", detail_url, exc)
            continue
        parsed = _parse_tdi_detail(detail_html, detail_url, tour, expected_date=target_date)
        if parsed:
            results.append(parsed)
    unique = {item["source_match_id"]: item for item in results}
    LOG.info(
        "TDI %s %s: %d event rows, %d candidate details, %d final results",
        tour, target_date, len(events), len(candidate_urls), len(unique),
    )
    return list(unique.values())


def _tdi_candidates(event: dict, results: list[dict], aliases: dict | None = None) -> list[dict]:
    aliases = aliases or {}
    player_aliases = aliases.get("player", {})
    tournament_aliases = aliases.get("tournament", {})
    name = str(event.get("tournament_name") or event.get("competition_label") or "")
    has_city = bool(_tournament_tokens(name))
    candidates = []
    for result in results:
        # Match the local event date exactly; adjacent date is a different fixture,
        # not a timezone tolerance for TDI's completed-on calendar date.
        if result["match_date"] != event["kickoff_utc"].astimezone(WARSAW).date():
            continue
        if _tdi_event_is_doubles(event) != _tdi_candidate_is_doubles(result):
            continue
        if has_city and not tournament_name_matches(
            name, result.get("tournament") or "", result.get("tournament_slug")
        ):
            # City/tournament aliases are normalized on both sides and may
            # resolve localized labels such as "Kopenhaga" or noisy feed labels.
            source_tournament = normalize_name(result.get("tournament") or "")
            canonical_tournament = tournament_aliases.get(source_tournament)
            if not canonical_tournament or not (
                _tournament_tokens(name) & _tournament_tokens(canonical_tournament)
            ):
                continue
        if _tdi_pair_matches(event, result, player_aliases):
            candidates.append(result)
    return candidates


def _reverse_score_order(score: object) -> str | None:
    raw = str(score or "").strip()
    if not raw:
        return None
    return re.sub(
        r"(?<!\d)(\d{1,2})\s*([-:])\s*(\d{1,2})(?!\d)",
        lambda match: f"{match.group(3)}{match.group(2)}{match.group(1)}",
        raw,
    )


def _oriented_tdi_result(event: dict, result: dict, aliases: dict | None = None) -> dict:
    player_aliases = (aliases or {}).get("player", {})
    direct = (
        _tdi_name_matches(event["player_a"], result["player_a"], player_aliases)
        and _tdi_name_matches(event["player_b"], result["player_b"], player_aliases)
    )
    reverse = (
        _tdi_name_matches(event["player_a"], result["player_b"], player_aliases)
        and _tdi_name_matches(event["player_b"], result["player_a"], player_aliases)
    )
    winner_side = result.get("winner_side")
    # Only orient a winner when exactly one participant ordering matches.
    # Ambiguous token overlaps must never silently award the other player.
    if direct == reverse:
        winner_side = None
    elif reverse:
        if winner_side in ("A", "B"):
            winner_side = "B" if winner_side == "A" else "A"
        # Scores are oriented to the canonical event participants too, not
        # just the winner flag. Keep the original order in source_player_*.
        result = {
            **result,
            "score_raw": _reverse_score_order(result.get("score_raw")),
            "set_score_a": result.get("set_score_b"),
            "set_score_b": result.get("set_score_a"),
        }
    winner_name = event["player_a"] if winner_side == "A" else event["player_b"] if winner_side == "B" else None
    return {
        **result,
        "source_player_a": result.get("player_a"),
        "source_player_b": result.get("player_b"),
        "player_a": event["player_a"],
        "player_b": event["player_b"],
        "winner_side": winner_side,
        "winner_name": winner_name,
    }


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
        "source_player_a": oriented.get("source_player_a"),
        "source_player_b": oriented.get("source_player_b"),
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

        with conn.cursor() as cur:
            cur.execute(
                """SELECT alias_type,alias_normalized,canonical_value
                   FROM provider_result_aliases WHERE provider='TDI'"""
            )
            alias_rows = cur.fetchall()
        provider_aliases = {"player": {}, "tournament": {}, "city": {}}
        for alias in alias_rows:
            provider_aliases.setdefault(alias["alias_type"], {})[alias["alias_normalized"]] = alias["canonical_value"]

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
                official[tour] = fetch_tdi_results_for_date(target_date, tour, rows, provider_aliases)
            except Exception as exc:
                LOG.warning("TDI source unavailable for %s: %s", tour, exc)
                source_errors[tour] = str(exc)
            # TDI may have partial coverage. Always query ATP once for the date,
            # then merge both feeds; per-event matching below chooses only a unique fixture.
            try:
                atp_rows = fetch_atp_results_for_date(target_date, tour, rows)
                existing_ids = {item.get("source_match_id") for item in official.get(tour, [])}
                official[tour] = official.get(tour, []) + [
                    item for item in atp_rows if item.get("source_match_id") not in existing_ids
                ]
                source_errors.pop(tour, None)
            except Exception as fallback_exc:
                if not official.get(tour):
                    source_errors[tour] = str(fallback_exc)
                LOG.warning("%s ATP complementary fallback unavailable: %s", tour, fallback_exc)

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
                    review = {
                        "status": "pending", "reason": "source_unavailable",
                        "source_errors": {tour: source_errors[tour]},
                        "candidates": [], "updated_at": fetched_at,
                    }
                    with conn.cursor() as cur:
                        cur.execute(
                            """UPDATE tennis_events SET metadata=jsonb_set(
                                 COALESCE(metadata,'{}'::jsonb),'{result_review}',%s::jsonb,true
                               ),updated_at=now() WHERE id=%s
                               AND COALESCE(metadata->'result'->>'source_match_id','')=''""",
                            (json.dumps(review, ensure_ascii=False), event["id"]),
                        )
                    continue
                tdi_results = [item for item in results if item.get("source") == "TDI"]
                atp_results = [item for item in results if item.get("source") != "TDI"]
                tdi_candidates = _tdi_candidates(event, tdi_results, provider_aliases)
                # Prefer a unique TDI match, but if TDI has no candidate for
                # this specific event, use the ATP archive fallback. Do not
                # run ATP rows through TDI-specific tournament/date matching.
                candidates = tdi_candidates if tdi_candidates else find_match_candidates(lookup, atp_results)
                if len(candidates) != 1:
                    metrics["unresolved"] += 1
                    metrics["ambiguous" if candidates else "no_result"] += 1
                    review_candidates = []
                    for candidate in candidates[:12]:
                        oriented_candidate = _oriented_tdi_result(event, candidate, provider_aliases) if candidate.get("source") == "TDI" else _oriented_result(lookup, candidate)
                        if oriented_candidate.get("winner_side") and oriented_candidate.get("result_type") in ("regular", "walkover", "retirement"):
                            review_candidates.append(result_payload(candidate, oriented_candidate, fetched_at))
                    review = {
                        "status": "pending",
                        "reason": "multiple_candidates" if candidates else "no_candidate",
                        "source": (results[0].get("source") if results else tour),
                        "candidates": review_candidates,
                        "updated_at": fetched_at,
                    }
                    with conn.cursor() as cur:
                        cur.execute(
                            """UPDATE tennis_events SET metadata=jsonb_set(
                                 COALESCE(metadata,'{}'::jsonb),'{result_review}',%s::jsonb,true
                               ),updated_at=now() WHERE id=%s
                               AND COALESCE(metadata->'result'->>'source_match_id','')=''""",
                            (json.dumps(review, ensure_ascii=False), event["id"]),
                        )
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
                oriented = _oriented_tdi_result(event, result) if result.get('source') == 'TDI' else _oriented_result(lookup, result)
                result_type = oriented.get("result_type")
                if result_type not in ("regular", "walkover", "retirement", "cancelled"):
                    metrics["unresolved"] += 1
                    continue
                if result_type == "regular" and not oriented.get("winner_side"):
                    metrics["unresolved"] += 1
                    continue
                payload = result_payload(result, oriented, fetched_at)
                new_metadata = {**metadata, "result": payload}
                new_metadata.pop("result_review", None)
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

        # The event-result ingestion and prediction ledger settlement are two
        # distinct stages. Run the latter after canonical event results have
        # been refreshed so yesterday's predictions are reconciled in the same
        # workflow rather than waiting for the twice-daily model pipeline.
        prediction_settlement = settle_predictions(conn, lookback_days=14)
        metrics["prediction_settlement"] = prediction_settlement
        LOG.info("Prediction settlement after canonical result refresh: %s", json.dumps(prediction_settlement, ensure_ascii=False))

    print(json.dumps(metrics, ensure_ascii=False, indent=2))
    return 0 if not source_errors else 2


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    raise SystemExit(main())
