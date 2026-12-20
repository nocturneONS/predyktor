"""Persistent Zeus strategy: VALUE disagreement + first bookmaker refresh."""
from __future__ import annotations

from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
import json
import re
import unicodedata
from typing import Any

STRATEGIES = ("zeus",)
OPEN_STATUSES = {"", "1", "active", "available", "open", "prematch", "true", "100"}
MIN_VALUE_GAP = Decimal("0.05")
MIN_ODDS_DROP = Decimal("0.05")


def _decimal(value: Any) -> Decimal | None:
    try:
        result = Decimal(str(value))
        return result if result.is_finite() else None
    except (InvalidOperation, TypeError, ValueError):
        return None


def _normalize(value: Any) -> str:
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).casefold()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", text).split())


def _name_key(value: Any) -> tuple[str, ...] | None:
    parts = _normalize(value).split()
    if len(parts) < 2 or any(len(part) < 2 for part in parts):
        return None
    return tuple(sorted(parts))


def _name_matches(observed: Any, canonical: Any) -> bool:
    """Match full names or conservative surname + given-name initial."""
    left = _normalize(observed).split()
    right = _normalize(canonical).split()
    full = [token for token in left if len(token) > 1]
    initials = [token for token in left if len(token) == 1]
    if not full or not right:
        return False
    remaining = list(right)
    for token in full:
        if token not in remaining:
            return False
        remaining.remove(token)
    for initial in initials:
        index = next((i for i, token in enumerate(remaining) if token.startswith(initial)), None)
        if index is None:
            return False
        remaining.pop(index)
    return True


def _provider_participants(raw: Any) -> tuple[str | None, str | None]:
    raw = raw if isinstance(raw, dict) else {}
    participants = raw.get("participants")
    if isinstance(participants, list):
        if participants and isinstance(participants[0], dict):
            home = next((str(p.get("name")) for p in participants if str(p.get("type", "")).upper() == "HOME"), None)
            away = next((str(p.get("name")) for p in participants if str(p.get("type", "")).upper() == "AWAY"), None)
            if home and away:
                return home, away
        elif len(participants) >= 2:
            return str(participants[0]), str(participants[1])
    home = raw.get("home") or raw.get("home_player")
    away = raw.get("away") or raw.get("away_player")
    if isinstance(home, list):
        home = home[0] if home else None
    if isinstance(away, list):
        away = away[0] if away else None
    if home and away:
        return str(home), str(away)
    event_name = raw.get("event_name") or raw.get("eventName") or raw.get("raw_name") or raw.get("name")
    if isinstance(event_name, str):
        parts = re.split(r"\s+(?:-|–|—|·)\s+", event_name, maxsplit=1)
        if len(parts) == 2:
            return parts[0].strip(), parts[1].strip()
    return None, None


def _outcome_side(row: dict, player_a: str, player_b: str) -> str | None:
    label = str(row.get("outcome_name") or "").strip()
    normalized = _normalize(label)
    normalized = re.sub(r"\s+(?:wygra|win)$", "", normalized).strip()
    if _name_matches(normalized, player_a):
        return "A"
    if _name_matches(normalized, player_b):
        return "B"
    if normalized in {"1", "2"}:
        home, away = _provider_participants(row.get("provider_payload"))
        if not home or not away:
            return None
        home_side = "A" if _name_matches(home, player_a) else "B" if _name_matches(home, player_b) else None
        away_side = "A" if _name_matches(away, player_a) else "B" if _name_matches(away, player_b) else None
        return home_side if normalized == "1" else away_side
    return None


def _valid_quote(row: dict, price_key: str = "odds", status_key: str = "display_status") -> Decimal | None:
    if row.get("approved_selection") is not True:
        return None
    if str(row.get(status_key) or "").strip().casefold() not in OPEN_STATUSES:
        return None
    price = _decimal(row.get(price_key))
    return price if price is not None and price > 1 else None


def _is_main_winner_market(row: dict) -> bool:
    label = _normalize(f"{row.get('market_name') or ''} {row.get('market_type_name') or ''}")
    if "zwrot jezeli" in label or "przegra 1 2" in label:
        return False
    return True


def _score_label(value: Any) -> tuple[int, int] | None:
    match = re.search(r"(?<!\d)([0-3])\s*[:\-]\s*([0-3])(?!\d)", str(value or ""))
    return (int(match.group(1)), int(match.group(2))) if match else None


def _eligible_value(row: dict) -> bool:
    model_side = row.get("model_favorite_side")
    market_side = row.get("market_favorite_side")
    if model_side not in ("A", "B") or market_side not in ("A", "B") or model_side == market_side:
        return False
    model = _decimal(row.get("model_probability_a"))
    market = _decimal(row.get("market_probability_a"))
    return model is not None and market is not None and abs(model - market) >= MIN_VALUE_GAP


def _winner_market_groups(rows: list[dict], prediction: dict) -> tuple[list[dict], bool, int]:
    grouped: dict[tuple[str, str], dict] = {}
    for row in rows:
        if row.get("approved_market_kind") != "match_winner" or not _is_main_winner_market(row):
            continue
        side = _outcome_side(row, prediction["player_a"], prediction["player_b"])
        if side not in ("A", "B"):
            continue
        opening = _decimal(row.get("opening_odds"))
        current = _valid_quote(row)
        if opening is None or opening <= 1 or current is None:
            continue
        key = (str(row.get("provider")), str(row.get("market_id")))
        group = grouped.setdefault(key, {"provider": str(row.get("provider")), "market_id": row.get("market_id"), "market_name": row.get("market_name"), "sides": {}})
        if side in group["sides"]:
            continue
        group["sides"][side] = {
            "opening": opening,
            "opening_at": row.get("opening_at"),
            "first_update": _decimal(row.get("first_update_odds")),
            "first_update_at": row.get("first_update_at"),
            "first_update_status": row.get("first_update_display_status"),
            "first_update_approved": row.get("first_update_approved_selection"),
            "current": current,
            "updated_at": row.get("updated_at"),
            "outcome_id": row.get("outcome_id"),
            "market_name": row.get("market_name"),
        }

    by_provider: dict[str, list[dict]] = {}
    for group in grouped.values():
        if set(group["sides"]) == {"A", "B"}:
            by_provider.setdefault(group["provider"], []).append(group)

    available = []
    ready = []
    waiting = False
    for provider, candidates in by_provider.items():
        # One bookmaker counts once even if its feed exposes duplicate winner markets.
        candidates.sort(key=lambda item: (
            0 if "krecz zwrot" in _normalize(item.get("market_name")) else 1,
            str(item.get("market_id")),
        ))
        group = candidates[0]
        available.append(group)
        sides = group["sides"]
        # A first-update timestamp completes the observation even when a provider
        # suspended or removed that price. Such a quote simply cannot signal a drop.
        if any(not sides[side]["first_update_at"] for side in ("A", "B")):
            waiting = True
            continue
        ready.append(group)
    return ready, waiting, len(available)


def evaluate_zeus_decision(prediction: dict, rows: list[dict]) -> dict | None:
    """Pure decision helper; None means wait for at least one provider refresh."""
    if not _eligible_value(prediction):
        return None
    groups, waiting, available_count = _winner_market_groups(rows, prediction)
    if waiting or not groups or len(groups) < available_count:
        return {"status": "waiting", "available_bookmakers": available_count, "ready_bookmakers": len(groups)}
    underdog_side = "B" if prediction["market_favorite_side"] == "A" else "A"
    drops = []
    for group in groups:
        quote = group["sides"][underdog_side]
        opening, updated = quote["opening"], quote["first_update"]
        if (
            quote["first_update_approved"] is True
            and str(quote["first_update_status"] or "").strip().casefold() in OPEN_STATUSES
            and updated is not None
            and updated > 1
            and opening > 1
            and updated <= opening * (Decimal("1") - MIN_ODDS_DROP)
        ):
            drops.append({
                "provider": group["provider"],
                "opening": float(opening),
                "first_update": float(updated),
                "drop_percent": float((opening - updated) / opening * Decimal("100")),
            })
    selected_side = underdog_side if len(drops) >= 3 else prediction["market_favorite_side"]
    selected_quotes = [
        {
            "provider": group["provider"],
            "odds": float(group["sides"][selected_side]["current"]),
            "outcome_id": int(group["sides"][selected_side]["outcome_id"]),
            "market_id": int(group["market_id"]),
            "observed_at": group["sides"][selected_side]["updated_at"],
        }
        for group in groups
    ]
    if not selected_quotes:
        return {"status": "waiting", "available_bookmakers": available_count, "ready_bookmakers": len(groups)}
    best_winner = max(selected_quotes, key=lambda quote: quote["odds"])
    return {
        "status": "published",
        "selected_side": selected_side,
        "decision_reason": "underdog_drop_3plus" if len(drops) >= 3 else "market_favorite_default",
        "underdog_side": underdog_side,
        "underdog_drop_count": len(drops),
        "underdog_drops": drops,
        "available_bookmakers": available_count,
        "ready_bookmakers": len(groups),
        "winner_pick": {
            "pick_type": "winner",
            "selection_side": selected_side,
            "selection": f"{prediction['player_a'] if selected_side == 'A' else prediction['player_b']} WIN",
            **best_winner,
        },
    }


def _best_correct_score(rows: list[dict], prediction: dict, selected_side: str) -> dict | None:
    if int(prediction.get("best_of") or 3) != 3:
        return None
    # If any provider exposes best-of-five score lines (3:0, 3:1, 3:2, ...),
    # do not publish a 2:0 score pick.
    score_rows = [row for row in rows if row.get("approved_market_kind") == "correct_score"]
    if any((score := _score_label(row.get("outcome_name"))) and 3 in score for row in score_rows):
        return None
    candidates = []
    for row in score_rows:
        if _valid_quote(row) is None:
            continue
        home, _away = _provider_participants(row.get("provider_payload"))
        if not home:
            continue
        home_side = "A" if _name_matches(home, prediction["player_a"]) else "B" if _name_matches(home, prediction["player_b"]) else None
        if home_side not in ("A", "B"):
            continue
        expected = (2, 0) if selected_side == home_side else (0, 2)
        if _score_label(row.get("outcome_name")) != expected:
            continue
        candidates.append({
            "pick_type": "correct_score",
            "selection_side": selected_side,
            "selection": f"{prediction['player_a'] if selected_side == 'A' else prediction['player_b']} 2:0",
            "odds": float(_decimal(row.get("odds"))),
            "provider": str(row.get("provider")),
            "market_id": int(row.get("market_id")),
            "outcome_id": int(row.get("outcome_id")),
            "observed_at": row.get("updated_at"),
        })
    return max(candidates, key=lambda item: item["odds"]) if candidates else None


def process_zeus_strategy(conn) -> dict:
    """Persist decisions only after each available bookmaker's first odds refresh."""
    with conn.cursor() as cur:
        cur.execute(
            """SELECT p.id,p.provider_match_id,p.kickoff_utc,p.tour,p.tourney_name,
                      p.player_a,p.player_b,p.best_of,p.model_probability_a,p.model_probability_b,
                      p.market_probability_a,p.market_probability_b,p.model_favorite_side,
                      p.market_favorite_side,p.source_payload->>'canonical_event_id' AS canonical_event_id
               FROM predictions p
               WHERE p.status='pending' AND p.kickoff_utc > now()
                 AND p.source_payload->>'canonical_event_id' IS NOT NULL
                 AND p.model_favorite_side <> p.market_favorite_side
                 AND abs(p.model_probability_a-p.market_probability_a) >= 0.05
               ORDER BY p.kickoff_utc,p.id"""
        )
        predictions = cur.fetchall()

    counts = {"eligible": len(predictions), "waiting": 0, "published": 0, "winner_picks": 0, "score_picks": 0}
    for prediction in predictions:
        prediction_id = int(prediction["id"])
        with conn.cursor() as cur:
            cur.execute(
                """INSERT INTO zeus_strategy_decisions(prediction_id,status)
                   VALUES (%s,'waiting') ON CONFLICT(prediction_id) DO NOTHING""",
                (prediction_id,),
            )
            cur.execute(
                "SELECT status FROM zeus_strategy_decisions WHERE prediction_id=%s",
                (prediction_id,),
            )
            existing = cur.fetchone()
            if not existing or existing["status"] != "waiting":
                continue
            cur.execute(
                """SELECT ep.provider,ep.raw_payload AS provider_payload,
                          m.id AS market_id,m.approved_market_kind,m.market_name,m.market_type_name,
                          m.specifiers,o.id AS outcome_id,o.outcome_name,o.odds,
                          o.display_status,o.approved_selection,o.updated_at,
                          h.odds AS opening_odds,h.observed_at AS opening_at,
                          f.first_update_odds,f.first_update_at,
                          f.first_update_display_status,f.first_update_approved_selection
                   FROM tennis_event_provider_ids ep
                   JOIN tennis_event_markets m ON m.event_provider_id=ep.id
                   JOIN tennis_event_outcomes o ON o.market_id=m.id
                   LEFT JOIN tennis_event_odds_history h ON h.outcome_id=o.id
                   LEFT JOIN tennis_event_odds_first_update f ON f.outcome_id=o.id
                   WHERE ep.event_id=%s::uuid
                     AND m.approved_market_kind IN ('match_winner','correct_score')
                   ORDER BY ep.provider,m.id,o.id""",
                (prediction["canonical_event_id"],),
            )
            market_rows = cur.fetchall()
        decision = evaluate_zeus_decision(prediction, market_rows)
        if not decision or decision["status"] == "waiting":
            counts["waiting"] += 1
            with conn.cursor() as cur:
                cur.execute(
                    """UPDATE zeus_strategy_decisions
                       SET status='waiting',available_bookmakers=%s,ready_bookmakers=%s,
                           updated_at=now()
                       WHERE prediction_id=%s AND status='waiting'""",
                    (decision.get("available_bookmakers", 0) if decision else 0,
                     decision.get("ready_bookmakers", 0) if decision else 0, prediction_id),
                )
            continue

        winner = decision["winner_pick"]
        score = _best_correct_score(market_rows, prediction, decision["selected_side"])
        picks = [winner] + ([score] if score else [])
        with conn.cursor() as cur:
            for pick in picks:
                cur.execute(
                    """INSERT INTO zeus_strategy_picks
                       (prediction_id,pick_type,selection_side,selection,odds,bookmaker,
                        market_id,outcome_id,price_observed_at,player_a,player_b,tour,
                        tourney_name,kickoff_utc,decision_reason,underdog_drop_count,available_bookmakers)
                       VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                       ON CONFLICT(prediction_id,pick_type) DO NOTHING""",
                    (prediction_id,pick["pick_type"],pick["selection_side"],pick["selection"],
                     pick["odds"],pick["provider"],pick["market_id"],pick["outcome_id"],pick["observed_at"],
                     prediction["player_a"],prediction["player_b"],prediction["tour"],prediction.get("tourney_name"),
                     prediction["kickoff_utc"],decision["decision_reason"],decision["underdog_drop_count"],
                     decision["available_bookmakers"]),
                )
            cur.execute(
                """UPDATE zeus_strategy_decisions
                   SET status='published',selected_side=%s,decision_reason=%s,
                       underdog_drop_count=%s,available_bookmakers=%s,ready_bookmakers=%s,
                       decision_payload=%s::jsonb,published_at=now(),updated_at=now()
                   WHERE prediction_id=%s AND status='waiting'""",
                (decision["selected_side"],decision["decision_reason"],decision["underdog_drop_count"],
                 decision["available_bookmakers"],decision["ready_bookmakers"],
                 json.dumps({"underdog_drops":decision["underdog_drops"]},ensure_ascii=False),
                 prediction_id),
            )
        counts["published"] += 1
        counts["winner_picks"] += 1
        counts["score_picks"] += int(score is not None)
    return counts


# Zeus usunięty z produktu (decyzja właściciela 20.12.2026): pipeline nie liczy już nowych typów
# Zeusa i eksportuje pusty strategies.json (plik zostaje, bo sprawdza go workflow publikacji).
ZEUS_ENABLED = False


def export_strategy_data(conn, mto_alerts: dict[str, int] | None = None) -> dict:
    """Export only persistent, published Zeus picks; never calculate settlement stats."""
    if not ZEUS_ENABLED:
        return {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "strategies": [],
            "allocations": {},
            "processing": {"disabled": "zeus_removed_2026-12-20"},
        }
    processing = process_zeus_strategy(conn)
    with conn.cursor() as cur:
        cur.execute(
            """SELECT sp.prediction_id,sp.pick_type,sp.selection_side,sp.selection,sp.odds,
                      sp.bookmaker,sp.price_observed_at,p.player_a,p.player_b,p.tour,
                      p.tourney_name,p.kickoff_utc,p.surface,p.status,p.best_of
               FROM zeus_strategy_picks sp
               JOIN predictions p ON p.id=sp.prediction_id
               ORDER BY sp.prediction_id,sp.pick_type"""
        )
        rows = cur.fetchall()
    allocations: dict[str, dict] = {}
    for row in rows:
        key = str(row["prediction_id"])
        allocation = allocations.setdefault(key, {})
        allocation["match"] = {
            "predictionId": int(row["prediction_id"]),
            "playerA": row["player_a"],
            "playerB": row["player_b"],
            "tour": row["tour"],
            "tournament": row["tourney_name"],
            "kickoffUtc": row["kickoff_utc"].isoformat() if hasattr(row["kickoff_utc"], "isoformat") else row["kickoff_utc"],
            "surface": row["surface"],
            "status": row["status"],
            "bestOf": row["best_of"],
        }
        pick_key = "zeus" if row["pick_type"] == "winner" else "zeus_score"
        allocation[pick_key] = {
            "odds": float(row["odds"]),
            "oddsSource": row["bookmaker"],
            "selection": row["selection"],
            "selectionSide": row["selection_side"],
            "updatedAt": row["price_observed_at"].isoformat() if hasattr(row["price_observed_at"], "isoformat") else row["price_observed_at"],
        }
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "strategies": ["zeus"],
        "allocations": allocations,
        "processing": processing,
    }
