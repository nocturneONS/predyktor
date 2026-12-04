"""BETFAN prematch odds integration for PREDYKTOR.

MoviOdds remains the fixture/results and model-market source. BETFAN is queried
only for already-selected pending predictions and only for three strategy markets.
"""
from __future__ import annotations

import csv
import json
import logging
import re
import time
from concurrent.futures import ThreadPoolExecutor
import unicodedata
from pathlib import Path
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from zoneinfo import ZoneInfo
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from psycopg.types.json import Jsonb

from src.player_registry import (
    register_event_players,
    sync_existing_betfan_catalog_players,
    sync_prediction_players,
)

LOG = logging.getLogger("predyktor.betfan")
BASE = "https://betfan.pl"
CATEGORIES = {"ATP": 396, "WTA": 399, "WTA_125": 1238, "CHALLENGER": 210}
USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130 Safari/537.36"


def normalize_name(value: object) -> str:
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).casefold()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", text).split())


def _request_json(path: str, *, timeout: float = 12.0, retries: int = 1) -> dict:
    """Bound each BETFAN request; catalog refresh must not hang on one slow event."""
    request = Request(BASE + path, headers={
        "Accept": "application/json",
        "Accept-Encoding": "gzip",
        "User-Agent": USER_AGENT,
        "Referer": "https://betfan.pl/",
    })
    import gzip
    for attempt in range(retries + 1):
        try:
            with urlopen(request, timeout=timeout) as response:
                body = response.read()
                if response.headers.get("Content-Encoding", "").lower() == "gzip":
                    body = gzip.decompress(body)
            payload = json.loads(body.decode("utf-8"))
            if not isinstance(payload, dict) or payload.get("isError"):
                raise RuntimeError(f"BETFAN returned an invalid response for {path}")
            return payload
        except HTTPError as exc:
            detail = exc.read(500).decode("utf-8", "replace")
            raise RuntimeError(f"BETFAN HTTP {exc.code} for {path}: {detail}") from exc
        except (URLError, TimeoutError, OSError) as exc:
            if attempt >= retries:
                raise RuntimeError(f"BETFAN request timed out/failed for {path}: {exc}") from exc
            time.sleep(1.0)
    raise RuntimeError(f"BETFAN request failed: {path}")

def _events_from_payload(payload: dict) -> list[dict]:
    """Find event records at any depth in BETFAN's category API envelope.

    The API wraps the category response in a `data` object whose internal
    shape is not stable across category types. Looking only for a few guessed
    wrapper keys silently returned an empty fixture list. An event record is
    identified by its public eventId, the same ID used in the category URL.
    """
    found: dict[str, dict] = {}
    visited: set[int] = set()

    def walk(value) -> None:
        if isinstance(value, dict):
            marker = id(value)
            if marker in visited:
                return
            visited.add(marker)
            event_id = value.get("eventId")
            if event_id is not None:
                # Do not mistake a nested event summary for an unrelated object.
                found[str(event_id)] = value
                return
            for child in value.values():
                walk(child)
        elif isinstance(value, list):
            marker = id(value)
            if marker in visited:
                return
            visited.add(marker)
            for child in value:
                walk(child)

    walk(payload.get("data"))
    if not found:
        walk(payload)
    return list(found.values())


def _participants(event: dict) -> list[str]:
    rows = event.get("participants") or []
    names = []
    for item in rows:
        if isinstance(item, str):
            name = item.strip()
        elif isinstance(item, dict):
            name = str(
                item.get("participantName") or item.get("name")
                or item.get("competitorName") or item.get("title") or ""
            ).strip()
        else:
            name = ""
        if name:
            names.append(name)
    if len(names) >= 2:
        return names[:2]
    event_name = str(event.get("eventName") or event.get("name") or "")
    parts = re.split(r"\s+(?:-|–|—|vs\.?|v\.?|:|/)\s+", event_name, maxsplit=1, flags=re.I)
    return [x.strip() for x in parts] if len(parts) == 2 else []


def _initial_surname_key(value: str) -> tuple[str, str] | None:
    parts = normalize_name(value).split()
    if len(parts) < 2:
        return None
    first, surname = parts[0], parts[-1]
    if len(first) == 1:
        return first, surname
    return None


def _build_alias_index(cur, predictions: list[dict]) -> tuple[dict[str, set[str]], dict[str, str]]:
    by_alias: dict[str, set[str]] = {}
    canonical: dict[str, str] = {}
    # Build the canonical universe from the committed ATP/WTA/Challenger/Qualifying
    # archives, not just players who happened to appear in recent predictions.
    root = Path(__file__).resolve().parents[1]
    for folder in ("ATP", "Challanger", "Qualify", "WTA"):
        directory = root / "archiwum" / folder
        if not directory.exists():
            continue
        for path in sorted(directory.glob("*.csv")):
            try:
                with path.open(encoding="utf-8-sig", newline="") as handle:
                    for record in csv.DictReader(handle):
                        for id_key, name_key in (("winner_id", "winner_name"), ("loser_id", "loser_name")):
                            player_id = str(record.get(id_key) or "").strip()
                            name = str(record.get(name_key) or "").strip()
                            alias = normalize_name(name)
                            if player_id and alias:
                                by_alias.setdefault(alias, set()).add(player_id)
                                canonical.setdefault(player_id, name)
            except (OSError, UnicodeError, csv.Error) as exc:
                LOG.warning("Skipping player alias archive %s: %s", path, exc)
    cur.execute(
        """SELECT player_a_id AS player_id, player_a AS canonical_name FROM predictions
           WHERE player_a_id IS NOT NULL
           UNION
           SELECT player_b_id AS player_id, player_b AS canonical_name FROM predictions
           WHERE player_b_id IS NOT NULL"""
    )
    for row in cur.fetchall():
        player_id = str(row["player_id"] or "").strip()
        name = str(row["canonical_name"] or "").strip()
        alias = normalize_name(name)
        if player_id and alias:
            by_alias.setdefault(alias, set()).add(player_id)
            canonical.setdefault(player_id, name)
    cur.execute("SELECT alias_norm, player_id, canonical_name FROM betfan_player_aliases WHERE status='confirmed'")
    for row in cur.fetchall():
        by_alias.setdefault(row["alias_norm"], set()).add(str(row["player_id"]))
        canonical.setdefault(str(row["player_id"]), row["canonical_name"])
    return by_alias, canonical


def _resolve_player(cur, name: str, alias_index: dict[str, set[str]],
                    canonical: dict[str, str], context: dict) -> str | None:
    key = normalize_name(name)
    if not key:
        return None
    exact = alias_index.get(key, set())
    if len(exact) == 1:
        return next(iter(exact))
    if len(exact) > 1:
        _queue_alias_review(cur, name, sorted(exact), context)
        return None

    wanted = _initial_surname_key(name)
    if wanted:
        candidates = []
        for player_id, canonical_name in canonical.items():
            parts = normalize_name(canonical_name).split()
            if len(parts) >= 2 and (parts[0][:1], parts[-1]) == wanted:
                candidates.append(player_id)
        candidates = sorted(set(candidates))
        if len(candidates) == 1:
            player_id = candidates[0]
            cur.execute(
                """INSERT INTO betfan_player_aliases(alias_norm, alias_display, player_id,
                       canonical_name, source, status, confidence)
                   VALUES (%s,%s,%s,%s,'unique_initial_surname','confirmed',0.98)
                   ON CONFLICT(alias_norm) DO UPDATE SET updated_at=now()
                     WHERE betfan_player_aliases.player_id=EXCLUDED.player_id
                       AND betfan_player_aliases.status='confirmed'
                   RETURNING player_id""",
                (key, name, player_id, canonical[player_id]),
            )
            if cur.fetchone():
                alias_index.setdefault(key, set()).add(player_id)
                return player_id
            return None
        if candidates:
            _queue_alias_review(cur, name, candidates, context)
    return None


def _queue_alias_review(cur, alias: str, candidates: list[str], context: dict) -> None:
    cur.execute(
        """INSERT INTO betfan_alias_review(alias_display, alias_norm, candidate_player_ids,
               source_context, status)
           VALUES (%s,%s,%s,%s,'pending')
           ON CONFLICT(alias_norm, source_context) DO UPDATE
             SET candidate_player_ids=EXCLUDED.candidate_player_ids, updated_at=now()
           WHERE betfan_alias_review.status='pending'""",
        (alias, normalize_name(alias), Jsonb(candidates), Jsonb(context)),
    )


def _event_start(event: dict) -> datetime | None:
    """Parse BETFAN eventStart in epoch seconds, milliseconds, or ISO format."""
    raw = event.get("eventStart") or event.get("startDate") or event.get("startTime")
    if raw is None:
        return None
    try:
        if isinstance(raw, (int, float)) or str(raw).strip().replace(".", "", 1).isdigit():
            stamp = float(raw)
            if abs(stamp) > 10_000_000_000:
                stamp /= 1000
            return datetime.fromtimestamp(stamp, tz=timezone.utc)
        parsed = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
        return parsed.replace(tzinfo=timezone.utc) if parsed.tzinfo is None else parsed.astimezone(timezone.utc)
    except (TypeError, ValueError, OSError, OverflowError):
        return None


def _event_field(event: dict, *keys: str) -> str | None:
    for key in keys:
        value = event.get(key)
        if isinstance(value, dict):
            value = value.get("name") or value.get("label") or value.get("title")
        if value is not None and str(value).strip():
            return str(value).strip()
    return None


def _match_event(cur, prediction: dict, events: list[dict],
                 alias_index: dict[str, set[str]], canonical: dict[str, str]) -> dict | None:
    target_ids = {str(prediction.get("player_a_id") or ""), str(prediction.get("player_b_id") or "")}
    if "" in target_ids:
        return None
    kickoff = prediction["kickoff_utc"]
    if isinstance(kickoff, str):
        kickoff = datetime.fromisoformat(kickoff.replace("Z", "+00:00"))
    matches = []
    for event in events:
        names = _participants(event)
        if len(names) != 2:
            continue
        ids = []
        for name in names:
            ids.append(_resolve_player(cur, name, alias_index, canonical, {
                "event_id": event.get("eventId"), "event_name": event.get("eventName"),
                "category_id": event.get("parentId") or event.get("categoryId"),
            }))
        if None in ids or set(ids) != target_ids:
            continue
        start = _event_start(event)
        if start and abs((start - kickoff).total_seconds()) > 48 * 3600:
            continue
        matches.append((abs((start - kickoff).total_seconds()) if start else 10**12, event, names, ids))
    if not matches:
        return None
    matches.sort(key=lambda x: x[0])
    if len(matches) > 1 and matches[0][0] == matches[1][0]:
        return None
    _, event, names, ids = matches[0]
    return {"event": event, "names": names, "ids": ids}


def _find_game(event: dict, *, name: str, game_type: int, argument=None) -> dict | None:
    wanted = normalize_name(name)
    found = []
    for game in event.get("games") or []:
        try:
            actual_type = int(game.get("gameType", -999999))
        except (TypeError, ValueError):
            continue
        if normalize_name(game.get("gameName")) != wanted or actual_type != game_type:
            continue
        if argument is not None:
            try:
                if float(game.get("argument")) != float(argument):
                    continue
            except (TypeError, ValueError):
                continue
        found.append(game)
    return found[0] if len(found) == 1 else None


def _outcome_by_name(game: dict, expected: str) -> dict | None:
    key = normalize_name(expected)
    found = [o for o in game.get("outcomes") or [] if normalize_name(o.get("outcomeName")) == key]
    return found[0] if len(found) == 1 else None


def _select_markets(event: dict, participant_names: list[str], participant_player_ids: list[str], prediction: dict) -> dict:
    result = {}
    event_side_to_prediction = {}
    for idx, player_id in enumerate(participant_player_ids):
        if str(player_id) == str(prediction.get("player_a_id")):
            event_side_to_prediction[idx] = "A"
        elif str(player_id) == str(prediction.get("player_b_id")):
            event_side_to_prediction[idx] = "B"

    winner = _find_game(event, name="Zwycięzca", game_type=6)
    if winner:
        # Keep both match-winner prices for the public odds column.
        for event_index, side in event_side_to_prediction.items():
            outcome = _outcome_by_name(winner, participant_names[event_index])
            if outcome:
                result["winner_" + side.lower()] = (winner, outcome, "match_winner", side)
        favorite_side = prediction.get("model_favorite_side")
        event_index = next((idx for idx, side in event_side_to_prediction.items() if side == favorite_side), None)
        desired_name = participant_names[event_index] if event_index is not None else None
        outcome = _outcome_by_name(winner, desired_name) if desired_name else None
        if outcome:
            result["hera"] = (winner, outcome, "match_winner", favorite_side)

    total_sets = _find_game(event, name="Liczba setów", game_type=174, argument=2.5)
    if total_sets:
        outcome = _outcome_by_name(total_sets, "Powyżej 2.5")
        if outcome:
            result["hades"] = (total_sets, outcome, "sets_over_2_5", "over_2_5")

    if int(prediction.get("best_of") or 3) == 3:
        exact = _find_game(event, name="Dokładny wynik", game_type=42)
        if exact:
            favorite_side = prediction.get("model_favorite_side")
            event_index = next((idx for idx, side in event_side_to_prediction.items() if side == favorite_side), None)
            selection = "2:0" if event_index == 0 else "0:2" if event_index == 1 else None
            outcome = _outcome_by_name(exact, selection) if selection else None
            if outcome:
                result["zeus"] = (exact, outcome, "exact_score_2_0", selection)
    return result


def _persist_quote(cur, prediction: dict, event_id: int, strategy: str,
                   market_key: str, game: dict, outcome: dict) -> bool:
    odds = float(outcome.get("outcomeOdds") or 0)
    if odds <= 1 or str(outcome.get("status")) not in ("100", "100.0"):
        return False
    now = datetime.now(timezone.utc)
    cur.execute(
        """INSERT INTO betfan_market_outcomes(prediction_id,strategy,market_key,event_id,
               game_id,outcome_id,selection_key,updated_at)
           VALUES (%s,%s,%s,%s,%s,%s,%s,now())
           ON CONFLICT(prediction_id,strategy) DO UPDATE SET
             market_key=EXCLUDED.market_key,event_id=EXCLUDED.event_id,game_id=EXCLUDED.game_id,
             outcome_id=EXCLUDED.outcome_id,selection_key=EXCLUDED.selection_key,updated_at=now()""",
        (prediction["id"], strategy, market_key, event_id, game["gameId"],
         outcome["outcomeId"], str(outcome.get("outcomeName") or "")),
    )
    cur.execute(
        """SELECT odds FROM betfan_odds_current WHERE prediction_id=%s AND strategy=%s""",
        (prediction["id"], strategy),
    )
    previous = cur.fetchone()
    changed = previous is None or float(previous["odds"]) != odds
    cur.execute(
        """INSERT INTO betfan_odds_current(prediction_id,strategy,event_id,game_id,outcome_id,
               odds,observed_at,last_seen_at)
           VALUES (%s,%s,%s,%s,%s,%s,%s,%s)
           ON CONFLICT(prediction_id,strategy) DO UPDATE SET
             event_id=EXCLUDED.event_id,game_id=EXCLUDED.game_id,outcome_id=EXCLUDED.outcome_id,
             odds=EXCLUDED.odds,observed_at=EXCLUDED.observed_at,last_seen_at=EXCLUDED.last_seen_at""",
        (prediction["id"], strategy, event_id, game["gameId"], outcome["outcomeId"], odds, now, now),
    )
    if changed:
        cur.execute(
            """INSERT INTO betfan_odds_history(prediction_id,strategy,event_id,game_id,outcome_id,
                   odds,observed_at) VALUES (%s,%s,%s,%s,%s,%s,%s)""",
            (prediction["id"], strategy, event_id, game["gameId"], outcome["outcomeId"], odds, now),
        )
    return changed


def sync_selected_predictions(conn, *, only_unmapped: bool = False) -> dict:
    """Discover selected fixtures, map exact BETFAN markets and append quote changes."""
    with conn.cursor() as cur:
        query = """SELECT p.* FROM predictions p
                   WHERE p.status='pending' AND p.kickoff_utc > now()"""
        if only_unmapped:
            query += """ AND NOT EXISTS (
                SELECT 1 FROM betfan_events e WHERE e.prediction_id=p.id
            )"""
        query += " ORDER BY p.kickoff_utc"
        cur.execute(query)
        predictions = cur.fetchall()
        if not predictions:
            return {"selected": 0, "matched": 0, "quotes_changed": 0, "unmatched": 0}
        alias_index, canonical = _build_alias_index(cur, predictions)
        category_events = {}
        def categories_for(row: dict) -> list[int]:
            tour = str(row.get("tour") or "").upper()
            # BETFAN separates WTA-125 from the main WTA category, but upstream
            # prediction labels often say only "WTA <city>". Query both rather
            # than guessing the circuit from a tournament display name.
            if tour == "WTA":
                return [CATEGORIES["WTA"], CATEGORIES["WTA_125"]]
            category_id = CATEGORIES.get(tour)
            return [category_id] if category_id else []

        requested_categories = sorted({
            category_id for row in predictions for category_id in categories_for(row)
        })
        all_events = []
        for category_id in requested_categories:
            payload = _request_json(f"/api/v1/market/categories/{category_id}/events")
            events = _events_from_payload(payload)
            data = payload.get("data")
            data_keys = sorted(data.keys()) if isinstance(data, dict) else []
            LOG.info(
                "BETFAN category %s: code=%r isError=%r parsed_events=%d top_keys=%s data_type=%s data_keys=%s data_preview=%r sample_event=%r",
                category_id, payload.get("code"), payload.get("isError"), len(events),
                sorted(payload.keys()), type(data).__name__, data_keys,
                str(data)[:1200] if not events else None,
                {k: events[0].get(k) for k in ("eventId", "eventName", "name", "participants", "eventStart", "parentId", "categoryId") if k in events[0]} if events else None,
            )
            for event_row in events:
                tagged = dict(event_row)
                tagged["_predyktor_category_id"] = category_id
                all_events.append(tagged)

        matched = changed = unmatched = 0
        for prediction in predictions:
            category_ids = categories_for(prediction)
            if not category_ids:
                unmatched += 1
                LOG.warning("BETFAN prediction %s has unsupported tour=%r",
                            prediction.get("id"), prediction.get("tour"))
                continue
            match = _match_event(cur, prediction, all_events,
                                 alias_index, canonical)
            if not match:
                unmatched += 1
                LOG.info(
                    "BETFAN no fixture match prediction_id=%s tour=%s league=%s players=%s vs %s categories=%s parsed_events=%d",
                    prediction.get("id"), prediction.get("tour"), prediction.get("league"),
                    prediction.get("player_a"), prediction.get("player_b"), category_ids,
                    len(all_events),
                )
                continue
            event_id = int(match["event"]["eventId"])
            category_id = int(match["event"].get("_predyktor_category_id") or category_ids[0])
            details = _request_json(f"/api/v1/market/events/{event_id}")
            event = ((details.get("data") or {}).get("event") or {})
            if not event:
                unmatched += 1
                continue
            detail_names = _participants(event)
            register_event_players(cur, event, provider="betfan")
            detail_ids = [
                _resolve_player(cur, name, alias_index, canonical, {
                    "event_id": event_id, "event_name": event.get("eventName"),
                    "category_id": event.get("parentId") or event.get("categoryId"),
                })
                for name in detail_names
            ]
            if len(detail_names) != 2 or None in detail_ids or set(detail_ids) != set(match["ids"]):
                detail_names, detail_ids = match["names"], match["ids"]
            markets = _select_markets(event, detail_names, detail_ids, prediction)
            if not markets:
                cur.execute("DELETE FROM betfan_market_outcomes WHERE prediction_id=%s", (prediction["id"],))
                cur.execute("DELETE FROM betfan_odds_current WHERE prediction_id=%s", (prediction["id"],))
                cur.execute(
                    "UPDATE predictions SET betfan_odds='{}'::jsonb,betfan_event_id=%s,betfan_updated_at=now() WHERE id=%s",
                    (event_id, prediction["id"]),
                )
                unmatched += 1
                continue
            cur.execute(
                """INSERT INTO betfan_events(prediction_id,event_id,category_id,event_name,
                       event_start,matched_at) VALUES (%s,%s,%s,%s,%s,now())
                   ON CONFLICT(prediction_id) DO UPDATE SET event_id=EXCLUDED.event_id,
                       category_id=EXCLUDED.category_id,event_name=EXCLUDED.event_name,
                       event_start=EXCLUDED.event_start,matched_at=now()""",
                (prediction["id"], event_id, category_id, event.get("eventName"),
                 _event_start(event)),
            )
            odds_payload = {}
            for strategy, (game, outcome, market_key, selection) in markets.items():
                if str(outcome.get("status")) not in ("100", "100.0") or float(outcome.get("outcomeOdds") or 0) <= 1:
                    continue
                was_changed = _persist_quote(cur, prediction, event_id, strategy,
                                             market_key, game, outcome)
                changed += int(was_changed)
                odds_payload[strategy] = {
                    "odds": float(outcome["outcomeOdds"]),
                    "event_id": event_id,
                    "game_id": int(game["gameId"]),
                    "outcome_id": int(outcome["outcomeId"]),
                    "market": market_key,
                    "selection": str(outcome.get("outcomeName") or selection),
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                }
            # Remove unavailable/suspended selections so stale prices are never reused.
            for strategy in ("hades", "zeus", "hera", "winner_a", "winner_b"):
                if strategy not in odds_payload:
                    cur.execute(
                        "DELETE FROM betfan_market_outcomes WHERE prediction_id=%s AND strategy=%s",
                        (prediction["id"], strategy),
                    )
                    cur.execute(
                        "DELETE FROM betfan_odds_current WHERE prediction_id=%s AND strategy=%s",
                        (prediction["id"], strategy),
                    )
            cur.execute(
                """UPDATE predictions SET betfan_odds=%s,betfan_event_id=%s,
                       betfan_updated_at=now(),updated_at=now() WHERE id=%s""",
                (Jsonb(odds_payload), event_id, prediction["id"]),
            )
            matched += 1
        conn.commit()
    return {"selected": len(predictions), "matched": matched,
            "quotes_changed": changed, "unmatched": unmatched}



def _is_doubles_event(event: dict) -> bool:
    names = _participants(event)
    event_name = str(event.get("eventName") or event.get("name") or "")
    return any("/" in name for name in names) or "/" in event_name


def _event_is_live(event: dict | None) -> bool:
    """Return True only for explicit BETFAN live/in-play indicators."""
    if not isinstance(event, dict):
        return False
    if event.get("isLive") is True or str(event.get("isLive")).strip().lower() in ("1", "true", "yes"):
        return True
    live_tokens = ("live", "inplay", "in play", "started", "trwa", "na zywo", "na żywo")
    for key in ("status", "eventStatus", "event_status", "state", "eventState", "event_state"):
        value = event.get(key)
        if isinstance(value, str):
            normalized = value.strip().casefold().replace("_", " ").replace("-", " ")
            if any(token in normalized for token in live_tokens):
                return True
    return False


def _catalog_event_date(event: dict):
    start = _event_start(event)
    return start.astimezone(ZoneInfo("Europe/Warsaw")).date() if start else None


def _normalize_catalog_current_odds(raw_odds) -> Decimal | None:
    """Return a DB-precision current price only when it remains strictly > 1.

    The Neon column stores four decimal places. A raw value such as 1.00004
    passes a float comparison (> 1) but rounds to 1.0000 in PostgreSQL and
    violates the table CHECK constraint. Normalize before deciding to insert.
    """
    if raw_odds is None:
        return None
    try:
        odds = Decimal(str(raw_odds)).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP)
    except (InvalidOperation, TypeError, ValueError):
        return None
    return odds if odds > Decimal("1.0000") else None


def sync_daily_catalog(conn) -> dict:
    """Persist all singles fixtures first, then best-effort refresh every exposed market."""
    today = datetime.now(ZoneInfo("Europe/Warsaw")).date()
    target_dates = {today, today.fromordinal(today.toordinal() + 1)}
    stats = {"categories": 0, "category_failures": 0, "listed_events": 0, "date_events": 0,
             "doubles_skipped": 0, "events_saved": 0, "markets_saved": 0,
             "outcomes_saved": 0, "odds_changed": 0, "details_failed": 0}
    summaries: list[tuple[int, int, dict, list[str], datetime | None, object]] = []
    started_or_live_event_ids: list[int] = []

    # Phase 1: retain the event roster even when event details are slow or unavailable.
    with conn.cursor() as cur:
        sync_prediction_players(cur)
        sync_existing_betfan_catalog_players(cur)
        for category_name, category_id in CATEGORIES.items():
            LOG.info(
                "BETFAN category fetch start category=%s id=%s timeout=15s retries=1",
                category_name, category_id,
            )
            try:
                payload = _request_json(
                    f"/api/v1/market/categories/{category_id}/events",
                    timeout=15, retries=1,
                )
                events = _events_from_payload(payload)
                stats["categories"] += 1
                stats["listed_events"] += len(events)
                LOG.info("BETFAN catalog category=%s id=%s listed_events=%d",
                         category_name, category_id, len(events))
            except Exception as exc:
                stats["category_failures"] += 1
                LOG.error("BETFAN category fetch failed category=%s id=%s error=%s",
                          category_name, category_id, exc)
                continue

            for listed in events:
                if _is_doubles_event(listed):
                    stats["doubles_skipped"] += 1
                    continue
                names = _participants(listed)
                event_id = int(listed["eventId"])
                event_start = _event_start(listed)
                event_date = (event_start.astimezone(ZoneInfo("Europe/Warsaw")).date()
                              if event_start else None)
                if event_date and event_date not in target_dates:
                    continue
                # Keep the fixture roster, but never request/store markets once
                # scheduled start has passed or BETFAN explicitly marks it live.
                if (event_start and event_start <= datetime.now(timezone.utc)) or _event_is_live(listed):
                    stats.setdefault("started_or_live_skipped", 0)
                    stats["started_or_live_skipped"] += 1
                    started_or_live_event_ids.append(event_id)
                    continue
                if len(names) == 2 and any("/" in name for name in names):
                    stats["doubles_skipped"] += 1
                    continue
                summaries.append((event_id, category_id, dict(listed), names,
                                  event_start, event_date))
                if len(names) == 2:
                    location = _event_field(listed, "categoryName", "category_name")
                    tournament = _event_field(
                        listed, "tournamentName", "tournament", "leagueName",
                        "league", "competitionName", "parentName",
                    )
                    provisional_date = event_date or today
                    label = listed.get("eventName") or " - ".join(names)
                    cur.execute(
                        """INSERT INTO betfan_catalog_events
                           (event_id,category_id,event_name,event_start,event_date,participants,
                            team1,team2,tournament_name,location,raw_payload,first_seen_at,last_seen_at)
                           VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,now(),now())
                           ON CONFLICT(event_id) DO UPDATE SET category_id=EXCLUDED.category_id,
                           event_name=COALESCE(EXCLUDED.event_name,betfan_catalog_events.event_name),
                           event_start=COALESCE(EXCLUDED.event_start,betfan_catalog_events.event_start),
                           event_date=EXCLUDED.event_date,participants=EXCLUDED.participants,
                           team1=COALESCE(EXCLUDED.team1,betfan_catalog_events.team1),
                           team2=COALESCE(EXCLUDED.team2,betfan_catalog_events.team2),
                           tournament_name=COALESCE(EXCLUDED.tournament_name,betfan_catalog_events.tournament_name),
                           location=COALESCE(EXCLUDED.location,betfan_catalog_events.location),
                           raw_payload=EXCLUDED.raw_payload,last_seen_at=now()""",
                        (event_id,category_id,label,event_start,provisional_date,Jsonb(names),
                         names[0],names[1],tournament,location,Jsonb(listed)),
                    )
                    stats["events_saved"] += 1
        for offset in range(0, len(started_or_live_event_ids), 50):
            cur.executemany(
                "DELETE FROM betfan_catalog_odds_current WHERE event_id=%s",
                [(event_id,) for event_id in started_or_live_event_ids[offset:offset + 50]],
            )
        conn.commit()

    # Phase 2: fetch details concurrently. Serial requests made Challenger wait
    # minutes; bounded concurrency keeps one slow event from blocking the category.
    def fetch_detail(item):
        event_id, category_id, listed, summary_names, summary_start, summary_date = item
        LOG.info("BETFAN detail start event_id=%s category_id=%s", event_id, category_id)
        try:
            payload = _request_json(f"/api/v1/market/events/{event_id}", timeout=8, retries=0)
            return item, payload, None
        except Exception as exc:
            return item, None, exc

    with ThreadPoolExecutor(max_workers=8) as executor:
        detail_results = list(executor.map(fetch_detail, summaries))

    pending_event_commits = 0
    for item, details, fetch_error in detail_results:
        event_id, category_id, listed, summary_names, summary_start, summary_date = item
        event_db_started = time.perf_counter()
        with conn.cursor() as tx_cur:
            tx_cur.execute("SAVEPOINT betfan_event")
        try:
            if fetch_error:
                raise fetch_error
            event = ((details.get("data") or {}).get("event") or {})
            if not event:
                raise RuntimeError("event detail response has no data.event")
            names = _participants(event) or summary_names
            if _is_doubles_event(event) or _is_doubles_event(listed) or len(names) != 2:
                stats["doubles_skipped"] += 1
                with conn.cursor() as tx_cur:
                    tx_cur.execute("RELEASE SAVEPOINT betfan_event")
                continue
            if any("/" in name for name in names):
                stats["doubles_skipped"] += 1
                with conn.cursor() as tx_cur:
                    tx_cur.execute("RELEASE SAVEPOINT betfan_event")
                continue
            event_start = _event_start(event) or summary_start
            event_date = (event_start.astimezone(ZoneInfo("Europe/Warsaw")).date()
                          if event_start else summary_date)
            if event_date and event_date not in target_dates:
                with conn.cursor() as tx_cur:
                    tx_cur.execute("RELEASE SAVEPOINT betfan_event")
                continue
            if ((event_start and event_start <= datetime.now(timezone.utc))
                    or _event_is_live(event) or _event_is_live(listed)):
                stats.setdefault("started_or_live_skipped", 0)
                stats["started_or_live_skipped"] += 1
                LOG.info("BETFAN catalog skip started/live event_id=%s start=%s isLive=%s",
                         event_id, event_start, event.get("isLive", listed.get("isLive")))
                # Remove current prices so a fixture that crossed kickoff cannot
                # leak stale pre-match prices into any public/current-price view.
                with conn.cursor() as cur:
                    cur.execute("DELETE FROM betfan_catalog_odds_current WHERE event_id=%s", (event_id,))
                with conn.cursor() as tx_cur:
                    tx_cur.execute("RELEASE SAVEPOINT betfan_event")
                pending_event_commits += 1
                if pending_event_commits >= 10:
                    conn.commit()
                    pending_event_commits = 0
                continue
            if event_date is None:
                LOG.warning("BETFAN event %s has no kickoff date; keep discovery summary",event_id)
                with conn.cursor() as tx_cur:
                    tx_cur.execute("RELEASE SAVEPOINT betfan_event")
                continue
            tournament = (_event_field(event,"tournamentName","tournament","leagueName","league",
                                       "competitionName","parentName")
                          or _event_field(listed,"tournamentName","tournament","leagueName","league",
                                          "competitionName","parentName"))
            location = (_event_field(event,"categoryName","category_name")
                        or _event_field(listed,"categoryName","category_name"))
            tournament = tournament or location
            event_name = event.get("eventName") or listed.get("eventName") or " - ".join(names)
            with conn.cursor() as cur:
                register_event_players(cur, event, provider="betfan")
                cur.execute(
                    """INSERT INTO betfan_catalog_events
                       (event_id,category_id,event_name,event_start,event_date,participants,
                        team1,team2,tournament_name,location,raw_payload,first_seen_at,last_seen_at)
                       VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,now(),now())
                       ON CONFLICT(event_id) DO UPDATE SET category_id=EXCLUDED.category_id,
                       event_name=EXCLUDED.event_name,event_start=EXCLUDED.event_start,
                       event_date=EXCLUDED.event_date,participants=EXCLUDED.participants,
                       team1=EXCLUDED.team1,team2=EXCLUDED.team2,
                       tournament_name=COALESCE(EXCLUDED.tournament_name,betfan_catalog_events.tournament_name),
                       location=COALESCE(EXCLUDED.location,betfan_catalog_events.location),
                       raw_payload=EXCLUDED.raw_payload,last_seen_at=now()""",
                    (event_id,category_id,event_name,event_start,event_date,Jsonb(names),
                     names[0],names[1],tournament,location,Jsonb(event)),
                )
                market_rows = []
                outcome_rows = []
                current_rows = []
                history_rows = []
                current_ids = []

                for game in event.get("games") or []:
                    game_id = int(game.get("gameId") or 0)
                    if not game_id:
                        with conn.cursor() as tx_cur:
                    tx_cur.execute("RELEASE SAVEPOINT betfan_event")
                continue
                    market_rows.append((
                        game_id, event_id, game.get("gameName"),
                        str(game.get("gameType")) if game.get("gameType") is not None else None,
                        str(game.get("argument")) if game.get("argument") is not None else None,
                        str(game.get("status")) if game.get("status") is not None else None,
                        Jsonb(game),
                    ))
                    for outcome in game.get("outcomes") or []:
                        outcome_id = int(outcome.get("outcomeId") or 0)
                        if not outcome_id:
                            with conn.cursor() as tx_cur:
                    tx_cur.execute("RELEASE SAVEPOINT betfan_event")
                continue
                        try:
                            raw_odds = outcome.get("outcomeOdds")
                            odds = float(raw_odds) if raw_odds is not None else None
                        except (TypeError, ValueError):
                            odds = None
                        # Normalize to the database's four-decimal precision before
                        # checking odds > 1; e.g. 1.00004 rounds to 1.0000 and is not bettable.
                        normalized_current_odds = _normalize_catalog_current_odds(raw_odds)
                        status = str(outcome.get("status")) if outcome.get("status") is not None else None
                        outcome_rows.append((
                            outcome_id, event_id, game_id,
                            str(outcome.get("outcomeName") or ""), status, odds, Jsonb(outcome),
                        ))
                        if normalized_current_odds is not None:
                            current_ids.append(outcome_id)
                            current_rows.append((outcome_id, event_id, game_id, normalized_current_odds))
                        elif odds is not None and odds <= 1:
                            stats.setdefault("non_bettable_odds", 0)
                            stats["non_bettable_odds"] += 1
                            cur.execute(
                                "DELETE FROM betfan_catalog_odds_current WHERE outcome_id=%s",
                                (outcome_id,),
                            )

                # Neon-friendly writes: small, bounded batches rather than one
                # large burst of per-outcome SELECT/INSERT/UPDATE statements.
                batch_size = 50
                market_sql = """INSERT INTO betfan_catalog_markets
                    (game_id,event_id,game_name,game_type,argument,market_status,raw_payload,updated_at)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,now())
                    ON CONFLICT(game_id) DO UPDATE SET event_id=EXCLUDED.event_id,
                    game_name=EXCLUDED.game_name,game_type=EXCLUDED.game_type,
                    argument=EXCLUDED.argument,market_status=EXCLUDED.market_status,
                    raw_payload=EXCLUDED.raw_payload,updated_at=now()"""
                outcome_sql = """INSERT INTO betfan_catalog_outcomes
                    (outcome_id,event_id,game_id,outcome_name,outcome_status,odds,raw_payload,updated_at)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,now())
                    ON CONFLICT(outcome_id) DO UPDATE SET event_id=EXCLUDED.event_id,
                    game_id=EXCLUDED.game_id,outcome_name=EXCLUDED.outcome_name,
                    outcome_status=EXCLUDED.outcome_status,odds=EXCLUDED.odds,
                    raw_payload=EXCLUDED.raw_payload,updated_at=now()"""
                for offset in range(0, len(market_rows), batch_size):
                    chunk = market_rows[offset:offset + batch_size]
                    cur.executemany(market_sql, chunk)
                    stats["markets_saved"] += len(chunk)
                for offset in range(0, len(outcome_rows), batch_size):
                    chunk = outcome_rows[offset:offset + batch_size]
                    cur.executemany(outcome_sql, chunk)
                    stats["outcomes_saved"] += len(chunk)

                previous_odds = {}
                if current_ids:
                    cur.execute(
                        "SELECT outcome_id, odds FROM betfan_catalog_odds_current WHERE outcome_id = ANY(%s)",
                        (current_ids,),
                    )
                    previous_odds = {int(row["outcome_id"]): float(row["odds"]) for row in cur.fetchall()}

                for offset in range(0, len(current_rows), batch_size):
                    chunk = current_rows[offset:offset + batch_size]
                    cur.executemany(
                        """INSERT INTO betfan_catalog_odds_current
                           (outcome_id,event_id,game_id,odds,observed_at,last_seen_at)
                           VALUES (%s,%s,%s,%s,now(),now())
                           ON CONFLICT(outcome_id) DO UPDATE SET event_id=EXCLUDED.event_id,
                           game_id=EXCLUDED.game_id,odds=EXCLUDED.odds,
                           observed_at=now(),
                           last_seen_at=now()""",
                        chunk,
                    )
                    # Store every successful observation, even when the price is
                    # unchanged. This makes the history a true polling log with the
                    # exact timestamp at which each quote was fetched.
                    for history_offset in range(0, len(chunk), batch_size):
                        history_chunk = chunk[history_offset:history_offset + batch_size]
                        cur.executemany(
                            """INSERT INTO betfan_catalog_odds_history
                               (outcome_id,event_id,game_id,odds,observed_at)
                               VALUES (%s,%s,%s,%s,now())""",
                            history_chunk,
                        )
                    stats["odds_changed"] += sum(
                        1 for oid, _eid, _gid, price in chunk
                        if oid not in previous_odds or previous_odds[oid] != price
                    )
            # Keep per-event failure isolation with savepoints, but avoid a
            # remote Neon transaction commit for every fixture. Commit bounded
            # groups of 10 successful events instead.
            with conn.cursor() as tx_cur:
                tx_cur.execute("RELEASE SAVEPOINT betfan_event")
            pending_event_commits += 1
            if pending_event_commits >= 10:
                conn.commit()
                pending_event_commits = 0
            LOG.info("BETFAN detail persisted event_id=%s elapsed_ms=%d pending_commit_events=%d",
                     event_id, round((time.perf_counter() - event_db_started) * 1000),
                     pending_event_commits)
        except Exception as exc:
            with conn.cursor() as tx_cur:
                tx_cur.execute("ROLLBACK TO SAVEPOINT betfan_event")
                tx_cur.execute("RELEASE SAVEPOINT betfan_event")
            stats["details_failed"]+=1
            LOG.warning("BETFAN catalog detail failed event_id=%s category_id=%s error=%s",
                        event_id,category_id,exc)
        else:
            time.sleep(0.05)

    if pending_event_commits:
        conn.commit()
    LOG.info("BETFAN full catalog sync: %s",json.dumps(stats,ensure_ascii=False))
    return stats

def refresh_stored_outcomes(conn) -> dict:
    """Refresh only previously mapped outcome IDs; full event discovery is a separate step."""
    with conn.cursor() as cur:
        cur.execute(
            """SELECT o.*, p.status AS prediction_status, p.best_of
               FROM betfan_market_outcomes o JOIN predictions p ON p.id=o.prediction_id
               WHERE p.status='pending' AND p.kickoff_utc > now()
               ORDER BY p.kickoff_utc"""
        )
        rows = cur.fetchall()
        if not rows:
            return {"outcomes": 0, "changed": 0}
        by_ids = {}
        for row in rows:
            by_ids.setdefault(int(row["outcome_id"]), []).append(row)
        ids = list(by_ids)
        changed = 0
        for offset in range(0, len(ids), 100):
            batch = ids[offset:offset + 100]
            payload = _request_json(
                "/api/v1/market/game-outcomes-data/" + ",".join(str(x) for x in batch)
            )
            data = payload.get("data")
            outcomes = data if isinstance(data, list) else (
                data.get("outcomes", data.get("items", [])) if isinstance(data, dict) else []
            )
            if isinstance(data, dict) and not outcomes:
                outcomes = [value for value in data.values()
                            if isinstance(value, dict) and value.get("outcomeId")]
            seen_ids = set()
            for outcome in outcomes or []:
                outcome_id = int(outcome.get("outcomeId") or 0)
                seen_ids.add(outcome_id)
                for row in by_ids.get(outcome_id, []):
                    if str(outcome.get("status")) not in ("100", "100.0") or float(outcome.get("outcomeOdds") or 0) <= 1:
                        cur.execute(
                            "DELETE FROM betfan_odds_current WHERE prediction_id=%s AND strategy=%s",
                            (row["prediction_id"], row["strategy"]),
                        )
                        cur.execute(
                            "UPDATE predictions SET betfan_odds=COALESCE(betfan_odds,'{}'::jsonb)-%s,betfan_updated_at=now() WHERE id=%s",
                            (row["strategy"], row["prediction_id"]),
                        )
                        continue
                    odds = float(outcome.get("outcomeOdds") or 0)
                    now = datetime.now(timezone.utc)
                    cur.execute(
                        "SELECT odds FROM betfan_odds_current WHERE prediction_id=%s AND strategy=%s",
                        (row["prediction_id"], row["strategy"]),
                    )
                    previous = cur.fetchone()
                    if previous is None or float(previous["odds"]) != odds:
                        changed += 1
                        cur.execute(
                            """INSERT INTO betfan_odds_history(prediction_id,strategy,event_id,
                                   game_id,outcome_id,odds,observed_at)
                               VALUES (%s,%s,%s,%s,%s,%s,%s)""",
                            (row["prediction_id"], row["strategy"], row["event_id"],
                             row["game_id"], outcome_id, odds, now),
                        )
                    cur.execute(
                        """UPDATE betfan_odds_current SET odds=%s,observed_at=%s,last_seen_at=%s
                           WHERE prediction_id=%s AND strategy=%s""",
                        (odds, now, now, row["prediction_id"], row["strategy"]),
                    )
                    cur.execute(
                        """UPDATE predictions SET betfan_odds=jsonb_set(
                             COALESCE(betfan_odds,'{}'::jsonb), ARRAY[%s],
                             COALESCE(betfan_odds->%s,'{}'::jsonb) || %s::jsonb, true),
                             betfan_updated_at=%s,updated_at=now() WHERE id=%s""",
                        (row["strategy"], row["strategy"],
                         json.dumps({"odds": odds, "updated_at": now.isoformat()}),
                         now, row["prediction_id"]),
                    )
            # Missing IDs in a successful response are unavailable, not valid old prices.
            for missing_id in set(batch) - seen_ids:
                for row in by_ids.get(missing_id, []):
                    cur.execute(
                        "DELETE FROM betfan_odds_current WHERE prediction_id=%s AND strategy=%s",
                        (row["prediction_id"], row["strategy"]),
                    )
                    cur.execute(
                        "UPDATE predictions SET betfan_odds=COALESCE(betfan_odds,'{}'::jsonb)-%s,betfan_updated_at=now() WHERE id=%s",
                        (row["strategy"], row["prediction_id"]),
                    )
        conn.commit()
    return {"outcomes": len(rows), "changed": changed}


def refresh_betfan_odds(conn, *, discover: bool = False) -> dict:
    if discover:
        return sync_selected_predictions(conn)
    return refresh_stored_outcomes(conn)
