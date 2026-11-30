"""Persistent Hades / Zeus / Hera betting ledger.

The 1,000 J bankroll is a hard shared exposure ceiling, not a cash balance:
settled profit never increases it and losses never shrink it. A stake stops
occupying capacity as soon as its bet is settled or voided.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
import re
import unicodedata
from typing import Any

from psycopg.types.json import Jsonb

STRATEGIES = ("hades", "zeus", "hera")
BASE_STAKES = {"hades": Decimal("100"), "zeus": Decimal("50"), "hera": Decimal("100")}
FIXED_ODDS = {"hades": Decimal("2.3"), "zeus": Decimal("4.0")}
BANKROLL_LIMIT = Decimal("1000.00")
PROVIDER = "moviodds"


def _decimal(value: Any) -> Decimal | None:
    try:
        result = Decimal(str(value))
        return result if result.is_finite() else None
    except (InvalidOperation, TypeError, ValueError):
        return None


def _side_probability(row: dict) -> Decimal | None:
    side = row.get("model_favorite_side")
    key = "model_probability_a" if side == "A" else "model_probability_b" if side == "B" else None
    return _decimal(row.get(key)) if key else None


def _gap(row: dict) -> Decimal | None:
    model = _decimal(row.get("model_probability_a"))
    market = _decimal(row.get("market_probability_a"))
    return abs(model - market) if model is not None and market is not None else None


def _stake_for(strategy: str, losses: int = 0) -> Decimal:
    """Progression stake; profit/loss never changes the 1,000 J ceiling."""
    if strategy not in BASE_STAKES:
        raise ValueError(f"Unknown strategy: {strategy}")
    if strategy == "zeus":
        return BASE_STAKES[strategy]
    return BASE_STAKES[strategy] * (Decimal(2) ** max(0, int(losses)))


def _can_reserve(exposure: Decimal, stake: Decimal, limit: Decimal = BANKROLL_LIMIT) -> bool:
    return exposure + stake <= limit


def _normalize_player_name(value: Any) -> str:
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).casefold()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", text).split())


def _candidate(strategy: str, row: dict, *, historical: bool = False) -> dict | None:
    model_side = row.get("model_favorite_side")
    market_side = row.get("market_favorite_side")
    if model_side not in ("A", "B") or market_side not in ("A", "B") or model_side == market_side:
        return None
    if historical and not bool((row.get("market_analysis") or {}).get("is_value")):
        return None
    gap = _gap(row)
    model_probability = _side_probability(row)
    if gap is None or model_probability is None:
        return None
    if strategy == "hades":
        if not (Decimal("0.05") <= gap < Decimal("0.15")):
            return None
        odds = FIXED_ODDS[strategy]
    elif strategy == "zeus":
        if not (Decimal("0.15") <= gap < Decimal("0.25")):
            return None
        odds = FIXED_ODDS[strategy]
    else:
        if not (Decimal("0.05") <= gap < Decimal("0.25")):
            return None
        odds = _decimal(row.get("odds_a" if model_side == "A" else "odds_b"))
        if odds is None or odds <= 1:
            return None
    return {
        "strategy": strategy,
        "row": row,
        "gap": gap,
        "model_probability": model_probability,
        "odds": odds,
    }


def _won(strategy: str, row: dict) -> bool:
    a, b = row.get("set_score_a"), row.get("set_score_b")
    if a is None or b is None:
        raise ValueError("A settled strategy bet requires both set scores")
    a, b = int(a), int(b)
    side = row.get("model_favorite_side")
    if strategy == "hades":
        return a + b == 3
    if strategy == "zeus":
        return (side == "A" and a == 2 and b == 0) or (side == "B" and b == 2 and a == 0)
    return (side == "A" and a == 2 and b <= 1) or (side == "B" and b == 2 and a <= 1)


def _kickoff_hour(row: dict) -> int:
    value = row.get("kickoff_utc")
    if isinstance(value, str):
        value = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return int(value.timestamp() // 3600)


def _candidate_sort(item: dict) -> tuple:
    return (
        -item["gap"],
        -item["model_probability"],
        -item["odds"],
        item["strategy"],
        str(item["row"].get("id") or item["row"].get("provider_match_id") or ""),
    )


def _load_paths(cur) -> dict[str, list[dict]]:
    paths = {key: [] for key in ("hades", "hera")}
    cur.execute(
        "SELECT id, strategy, losses FROM strategy_paths WHERE status='active' ORDER BY losses DESC, id"
    )
    for row in cur.fetchall():
        paths[row["strategy"]].append({"id": int(row["id"]), "losses": int(row["losses"])})
    return paths


def _new_path(cur, strategy: str) -> dict:
    cur.execute(
        "INSERT INTO strategy_paths(strategy) VALUES (%s) RETURNING id, losses",
        (strategy,),
    )
    row = cur.fetchone()
    return {"id": int(row["id"]), "losses": int(row["losses"])}


def _update_path_after_result(cur, strategy: str, path: dict | None, won: bool) -> None:
    if strategy not in ("hades", "hera") or not path:
        return
    if won:
        cur.execute(
            "UPDATE strategy_paths SET status='closed', updated_at=now() WHERE id=%s",
            (path["id"],),
        )
    else:
        cur.execute(
            "UPDATE strategy_paths SET losses=losses+1, updated_at=now() WHERE id=%s",
            (path["id"],),
        )
        path["losses"] += 1


def _insert_bet(cur, candidate: dict, *, status: str, path: dict | None, losses_before: int,
                won: bool | None = None, profit_delta: Decimal | None = None) -> bool:
    row = candidate["row"]
    cur.execute(
        """INSERT INTO strategy_bets (
             prediction_id, provider, provider_match_id, strategy, kickoff_utc, tour,
             player_a, player_b, model_favorite_side, market_favorite_side,
             model_probability_a, market_probability_a, odds, stake,
             progression_path_id, losses_before, status, won, profit_delta,
             set_score_a, set_score_b, winner_side, score_raw, result_type, settled_at
           ) VALUES (
             %s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,
             CASE WHEN %s='settled' THEN COALESCE(%s, now()) ELSE NULL END
           )
           ON CONFLICT(provider, provider_match_id, strategy) DO NOTHING
           RETURNING id""",
        (
            row.get("id"), row.get("provider") or PROVIDER, str(row["provider_match_id"]),
            candidate["strategy"], row["kickoff_utc"], row["tour"],
            row["player_a"], row["player_b"], row["model_favorite_side"], row["market_favorite_side"],
            float(row["model_probability_a"]), float(row["market_probability_a"]),
            candidate["odds"], candidate["stake"], path["id"] if path else None, losses_before,
            status, won, profit_delta, row.get("set_score_a"), row.get("set_score_b"),
            row.get("winner_side"), row.get("score_raw"), row.get("result_type"),
            status, row.get("settled_at"),
        ),
    )
    return cur.fetchone() is not None


def _existing_bets(cur) -> set[tuple[int, str]]:
    cur.execute("SELECT prediction_id, strategy FROM strategy_bets WHERE prediction_id IS NOT NULL")
    return {(int(row["prediction_id"]), row["strategy"]) for row in cur.fetchall()}


def _active_exposure(cur) -> Decimal:
    cur.execute("SELECT COALESCE(sum(stake),0) AS reserved FROM strategy_bets WHERE status='pending'")
    return _decimal(cur.fetchone()["reserved"]) or Decimal("0")


def _locked_paths(cur) -> set[int]:
    cur.execute(
        "SELECT DISTINCT progression_path_id FROM strategy_bets "
        "WHERE status='pending' AND progression_path_id IS NOT NULL"
    )
    return {int(row["progression_path_id"]) for row in cur.fetchall()}


def _allocate_group(cur, rows: list[dict], existing: set[tuple[int, str]],
                    paths: dict[str, list[dict]], locked_paths: set[int],
                    exposure: Decimal, limit: Decimal, *, settled: bool) -> Decimal:
    candidates = []
    for row in rows:
        prediction_id = int(row["id"])
        for strategy in STRATEGIES:
            if (prediction_id, strategy) in existing:
                continue
            item = _candidate(strategy, row, historical=settled)
            if item:
                candidates.append(item)
    candidates.sort(key=_candidate_sort)
    used_paths: set[int] = set()
    group_reserved = Decimal("0")
    for item in candidates:
        strategy = item["strategy"]
        path = None
        losses_before = 0
        if strategy in ("hades", "hera"):
            available = [
                p for p in paths[strategy]
                if p["id"] not in used_paths and p["id"] not in locked_paths
            ]
            path = available[0] if available else _new_path(cur, strategy)
            losses_before = int(path["losses"])
        stake = _stake_for(strategy, losses_before)
        if not _can_reserve(exposure + group_reserved, stake, limit):
            continue
        item["stake"] = stake
        won = _won(strategy, item["row"]) if settled else None
        delta = (stake * (item["odds"] - 1)) if won else -stake if settled else None
        if not _insert_bet(
            cur, item, status="settled" if settled else "pending",
            path=path, losses_before=losses_before, won=won, profit_delta=delta,
        ):
            continue
        group_reserved += stake
        existing.add((int(item["row"]["id"]), strategy))
        if path:
            used_paths.add(path["id"])
        if settled:
            _update_path_after_result(cur, strategy, path, bool(won))
        elif path:
            locked_paths.add(path["id"])
    return exposure if settled else exposure + group_reserved


def _process_rows(cur, rows: list[dict], existing: set[tuple[int, str]],
                  paths: dict[str, list[dict]], locked_paths: set[int],
                  exposure: Decimal, limit: Decimal, *, settled: bool) -> Decimal:
    rows = sorted(rows, key=lambda row: (row["kickoff_utc"], int(row["id"])))
    groups: dict[int, list[dict]] = defaultdict(list)
    for row in rows:
        groups[_kickoff_hour(row)].append(row)
    for hour in sorted(groups):
        exposure = _allocate_group(
            cur, groups[hour], existing, paths, locked_paths, exposure, limit, settled=settled
        )
        # Refresh path ordering/state after each kickoff hour. A loss increments
        # its path; a win closes it. Pending paths remain locked by their bet.
        paths.update(_load_paths(cur))
        locked_paths.update(_locked_paths(cur))
    return exposure


def _sync_settlements(cur) -> int:
    cur.execute(
        """SELECT b.id AS bet_id, b.strategy, b.stake, b.odds, b.progression_path_id,
                  p.status AS prediction_status, p.result_type, p.set_score_a, p.set_score_b,
                  p.winner_side, p.score_raw, p.settled_at, p.model_favorite_side
           FROM strategy_bets b
           JOIN predictions p ON p.id=b.prediction_id
           WHERE b.status='pending' AND p.status IN ('settled','void')
           ORDER BY p.kickoff_utc, b.id
           FOR UPDATE OF b"""
    )
    rows = cur.fetchall()
    changed = 0
    for row in rows:
        if row["prediction_status"] == "void" or row["result_type"] != "regular" \
                or row["set_score_a"] is None or row["set_score_b"] is None:
            cur.execute(
                """UPDATE strategy_bets SET status='void', won=NULL, profit_delta=0,
                   set_score_a=%s, set_score_b=%s, winner_side=%s, score_raw=%s,
                   result_type=%s, settled_at=%s, updated_at=now() WHERE id=%s""",
                (row["set_score_a"], row["set_score_b"], row["winner_side"], row["score_raw"],
                 row["result_type"], row["settled_at"], row["bet_id"]),
            )
            changed += 1
            continue
        won = _won(row["strategy"], row)
        stake, odds = _decimal(row["stake"]), _decimal(row["odds"])
        delta = stake * (odds - 1) if won else -stake
        cur.execute(
            """UPDATE strategy_bets SET status='settled', won=%s, profit_delta=%s,
               set_score_a=%s, set_score_b=%s, winner_side=%s, score_raw=%s,
               result_type=%s, settled_at=%s, updated_at=now() WHERE id=%s""",
            (won, delta, row["set_score_a"], row["set_score_b"], row["winner_side"],
             row["score_raw"], row["result_type"], row["settled_at"], row["bet_id"]),
        )
        if row["progression_path_id"] is not None:
            path = {"id": int(row["progression_path_id"]), "losses": 0}
            _update_path_after_result(cur, row["strategy"], path, won)
        changed += 1
    return changed


def run_strategy_cycle(conn, mto_alerts: dict[str, int] | None = None) -> dict:
    """Idempotently settle existing strategy bets, backfill history and allocate new ones.

    Historical rows involving players with a current MTO alert are excluded from
    the one-time strategy backfill, matching the dashboard's previous history filter.
    Pending fixtures retain the existing qualification rules.
    """
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO strategy_config(singleton, bankroll_limit) VALUES (TRUE, 1000.00) "
            "ON CONFLICT (singleton) DO NOTHING"
        )
        cur.execute("SELECT bankroll_limit FROM strategy_config WHERE singleton=TRUE FOR UPDATE")
        limit = _decimal(cur.fetchone()["bankroll_limit"]) or BANKROLL_LIMIT

        settled_bets = _sync_settlements(cur)
        cur.execute(
            "SELECT * FROM predictions WHERE status='settled' ORDER BY kickoff_utc, id"
        )
        historical_rows = cur.fetchall()
        excluded_players = {_normalize_player_name(name) for name in (mto_alerts or {})}
        if excluded_players:
            historical_rows = [
                row for row in historical_rows
                if _normalize_player_name(row.get("player_a")) not in excluded_players
                and _normalize_player_name(row.get("player_b")) not in excluded_players
            ]
        existing = _existing_bets(cur)
        paths = _load_paths(cur)
        locked = _locked_paths(cur)
        exposure = _active_exposure(cur)
        before = len(existing)
        exposure = _process_rows(
            cur, historical_rows, existing, paths, locked, exposure, limit, settled=True
        )
        history_inserted = len(existing) - before

        cur.execute("SELECT * FROM predictions WHERE status='pending' ORDER BY kickoff_utc, id")
        pending_rows = cur.fetchall()
        exposure_before = exposure
        exposure = _process_rows(
            cur, pending_rows, existing, paths, locked, exposure, limit, settled=False
        )
        pending_inserted = len(existing) - (before + history_inserted)
        reserved = _active_exposure(cur)
        conn.commit()
    return {
        "settled_bets_synced": settled_bets,
        "historical_bets_added": history_inserted,
        "pending_bets_added": pending_inserted,
        "bankroll_limit": float(limit),
        "reserved_exposure": float(reserved),
        "available_exposure": float(max(Decimal("0"), limit - reserved)),
    }


def export_strategy_data(conn) -> dict:
    """Build durable strategy statistics and the active allocation map from the ledger."""
    with conn.cursor() as cur:
        cur.execute("SELECT bankroll_limit FROM strategy_config WHERE singleton=TRUE")
        config = cur.fetchone()
        limit = _decimal(config["bankroll_limit"]) if config else BANKROLL_LIMIT
        cur.execute(
            """SELECT * FROM strategy_bets
               ORDER BY COALESCE(settled_at, kickoff_utc), kickoff_utc, id"""
        )
        rows = cur.fetchall()
        cur.execute(
            "SELECT id, strategy, losses FROM strategy_paths WHERE status='active' ORDER BY strategy, losses DESC, id"
        )
        active_paths = cur.fetchall()

    stats = {}
    allocations: dict[str, dict] = {}
    for key in STRATEGIES:
        bets = [row for row in rows if row["strategy"] == key]
        settled = [row for row in bets if row["status"] == "settled"]
        pending = [row for row in bets if row["status"] == "pending"]
        profit = Decimal("0")
        turnover = Decimal("0")
        wins = 0
        history = [0.0]
        items = []
        for row in settled:
            stake = _decimal(row["stake"]) or Decimal("0")
            delta = _decimal(row["profit_delta"]) or Decimal("0")
            profit += delta
            turnover += stake
            wins += int(bool(row["won"]))
            item = {
                "id": str(row["prediction_id"] or row["provider_match_id"]),
                "prediction_id": row["prediction_id"],
                "provider_match_id": row["provider_match_id"],
                "strategy": key,
                "kickoff_utc": row["kickoff_utc"].isoformat() if row["kickoff_utc"] else None,
                "match_date": row["kickoff_utc"].date().isoformat() if row["kickoff_utc"] else None,
                "tour": row["tour"],
                "player_a": row["player_a"],
                "player_b": row["player_b"],
                "model_favorite_side": row["model_favorite_side"],
                "market_favorite_side": row["market_favorite_side"],
                "set_score_a": row["set_score_a"],
                "set_score_b": row["set_score_b"],
                "winner_side": row["winner_side"],
                "score_raw": row["score_raw"],
                "stake": float(stake),
                "odds": float(_decimal(row["odds"]) or 0),
                "delta": float(delta),
                "won": bool(row["won"]),
                "pathId": row["progression_path_id"],
                "lossesBefore": row["losses_before"],
                "profit": float(profit),
                "settled_at": row["settled_at"].isoformat() if row["settled_at"] else None,
            }
            items.append(item)
            history.append(float(profit))
        path_rows = [p for p in active_paths if p["strategy"] == key]
        reserved = sum((_decimal(row["stake"]) or Decimal("0")) for row in pending)
        stats[key] = {
            "profit": float(profit),
            "turnover": float(turnover),
            "wins": wins,
            "placed": len(settled),
            "accuracy": wins / len(settled) if settled else 0.0,
            "roi": float(profit / turnover) if turnover else None,
            "history": history,
            "items": items,
            "pending": len(pending),
            "reserved_exposure": float(reserved),
            "activePaths": len(path_rows),
            "lossStreak": max((int(p["losses"]) for p in path_rows), default=0),
        }
        for row in pending:
            prediction_id = str(row["prediction_id"])
            allocations.setdefault(prediction_id, {})[key] = {
                "stake": float(_decimal(row["stake"]) or 0),
                "odds": float(_decimal(row["odds"]) or 0),
                "pathId": row["progression_path_id"],
                "losses": row["losses_before"],
            }

    reserved_total = sum(
        (_decimal(row["stake"]) or Decimal("0")) for row in rows if row["status"] == "pending"
    )
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "bankroll_limit": float(limit or BANKROLL_LIMIT),
        "reserved_exposure": float(reserved_total),
        "available_exposure": float(max(Decimal("0"), (limit or BANKROLL_LIMIT) - reserved_total)),
        "allocations": allocations,
        "stats": stats,
        "bets": [item for key in STRATEGIES for item in stats[key]["items"]],
    }
