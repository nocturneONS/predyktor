"""Persistent Hades / Zeus / Hera betting ledger.

Each strategy has an independent 1,000 J starting bankroll. Bankroll is a
reported balance, never a stake or exposure cap. Hades and Hera keep separate
loss-progression paths; Zeus always uses a flat stake.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation, localcontext
import re
import unicodedata
from typing import Any

from psycopg.types.json import Jsonb

STRATEGIES = ("hades", "zeus", "hera")
BASE_STAKES = {"hades": Decimal("100"), "zeus": Decimal("50"), "hera": Decimal("100")}
STARTING_BANKROLL = Decimal("1000.00")
STRATEGY_EFFECTIVE_FROM = datetime(2026, 11, 30, 23, 0, tzinfo=timezone.utc)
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
    """Progression stake; bankroll never caps stake size."""
    if strategy not in BASE_STAKES:
        raise ValueError(f"Unknown strategy: {strategy}")
    if strategy == "zeus":
        return BASE_STAKES[strategy]
    loss_count = max(0, int(losses))
    # Decimal's default precision (28) would silently round very long paths.
    # Size the local context to retain the exact integer power of two.
    with localcontext() as context:
        context.prec = max(28, int(loss_count * 0.302) + 12)
        return BASE_STAKES[strategy] * (Decimal(2) ** loss_count)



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
    if strategy not in STRATEGIES:
        return None
    if strategy == "zeus" and int(row.get("best_of") or 3) != 3:
        return None
    quote = (row.get("betfan_odds") or {}).get(strategy) or {}
    odds = _decimal(quote.get("odds"))
    if odds is None or odds <= 1:
        return None
    if strategy == "hades" and not (Decimal("0.05") <= gap < Decimal("0.15")):
        return None
    if strategy == "zeus" and not (Decimal("0.15") <= gap < Decimal("0.25")):
        return None
    if strategy == "hera" and not (Decimal("0.05") <= gap < Decimal("0.25")):
        return None
    return {
        "strategy": strategy,
        "row": row,
        "gap": gap,
        "model_probability": model_probability,
        "odds": odds,
        "odds_source": "betfan",
        "odds_snapshot_at": quote.get("updated_at"),
        "market_key": quote.get("market"),
        "selection_key": quote.get("selection"),
    }


def _won(strategy: str, row: dict) -> bool:
    a, b = row.get("set_score_a"), row.get("set_score_b")
    if a is None or b is None:
        raise ValueError("A settled strategy bet requires both set scores")
    a, b = int(a), int(b)
    side = row.get("model_favorite_side")
    if strategy == "hades":
        return a + b >= 3
    if strategy == "zeus":
        return int(row.get("best_of") or 3) == 3 and (
            (side == "A" and a == 2 and b == 0) or (side == "B" and b == 2 and a == 0)
        )
    winner_side = row.get("winner_side")
    if winner_side in ("A", "B"):
        return winner_side == side
    required = int(row.get("best_of") or 3) // 2 + 1
    return (side == "A" and a == required and b < required) or (
        side == "B" and b == required and a < required
    )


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


def _load_paths(cur, effective_from: datetime) -> dict[str, list[dict]]:
    paths = {key: [] for key in ("hades", "hera")}
    cur.execute(
        """SELECT id, strategy, losses FROM strategy_paths
           WHERE status='active' AND created_at >= %s
           ORDER BY losses DESC, id""",
        (effective_from,),
    )
    for row in cur.fetchall():
        paths[row["strategy"]].append({"id": int(row["id"]), "losses": int(row["losses"])})
    return paths


def _new_path(cur, strategy: str, effective_from: datetime) -> dict:
    cur.execute(
        """INSERT INTO strategy_paths(strategy, created_at, updated_at)
           VALUES (%s, %s, now()) RETURNING id, losses""",
        (strategy, effective_from),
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
             model_probability_a, market_probability_a, odds, odds_source, odds_snapshot_at,
             market_key, selection_key, stake,
             progression_path_id, losses_before, status, won, profit_delta,
             set_score_a, set_score_b, winner_side, score_raw, result_type, settled_at
           ) VALUES (
             %s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,
             CASE WHEN %s='settled' THEN COALESCE(%s, now()) ELSE NULL END
           )
           ON CONFLICT(provider, provider_match_id, strategy) DO NOTHING
           RETURNING id""",
        (
            row.get("id"), row.get("provider") or PROVIDER, str(row["provider_match_id"]),
            candidate["strategy"], row["kickoff_utc"], row["tour"],
            row["player_a"], row["player_b"], row["model_favorite_side"], row["market_favorite_side"],
            float(row["model_probability_a"]), float(row["market_probability_a"]),
            candidate["odds"], candidate["odds_source"], candidate.get("odds_snapshot_at"),
            candidate.get("market_key"), candidate.get("selection_key"),
            candidate["stake"], path["id"] if path else None, losses_before,
            status, won, profit_delta, row.get("set_score_a"), row.get("set_score_b"),
            row.get("winner_side"), row.get("score_raw"), row.get("result_type"),
            status, row.get("settled_at"),
        ),
    )
    return cur.fetchone() is not None


def _existing_bets(cur, effective_from: datetime) -> set[tuple[int, str]]:
    cur.execute(
        "SELECT prediction_id, strategy FROM strategy_bets "
        "WHERE prediction_id IS NOT NULL AND kickoff_utc >= %s",
        (effective_from,),
    )
    return {(int(row["prediction_id"]), row["strategy"]) for row in cur.fetchall()}


def _locked_paths(cur, effective_from: datetime) -> set[int]:
    cur.execute(
        "SELECT DISTINCT progression_path_id FROM strategy_bets "
        "WHERE status='pending' AND kickoff_utc >= %s AND progression_path_id IS NOT NULL",
        (effective_from,),
    )
    return {int(row["progression_path_id"]) for row in cur.fetchall()}


def _allocate_group(cur, rows: list[dict], existing: set[tuple[int, str]],
                    paths: dict[str, list[dict]], locked_paths: set[int],
                    effective_from: datetime, *, settled: bool) -> None:
    candidates = []
    for row in rows:
        prediction_id = int(row["id"])
        for strategy in STRATEGIES:
            if (prediction_id, strategy) in existing:
                continue
            item = _candidate(strategy, row, historical=settled)
            if item:
                candidates.append(item)
    if settled:
        candidates.sort(key=lambda item: (
            item["row"]["kickoff_utc"], int(item["row"]["id"])
        ))
    else:
        candidates.sort(key=_candidate_sort)
    for item in candidates:
        strategy = item["strategy"]
        path = None
        losses_before = 0
        if strategy in ("hades", "hera"):
            # Pending bets are provisional reservations on the same live
            # progression. A result can change their stakes before kickoff.
            available = paths[strategy]
            if available:
                path = available[0]
            else:
                path = _new_path(cur, strategy, effective_from)
                paths[strategy].append(path)
            losses_before = int(path["losses"])
        stake = _stake_for(strategy, losses_before)
        item["stake"] = stake
        won = _won(strategy, item["row"]) if settled else None
        delta = (stake * (item["odds"] - 1)) if won else -stake if settled else None
        if not _insert_bet(
            cur, item, status="settled" if settled else "pending",
            path=path, losses_before=losses_before, won=won, profit_delta=delta,
        ):
            continue
        existing.add((int(item["row"]["id"]), strategy))
        if settled:
            _update_path_after_result(cur, strategy, path, bool(won))
            if won and path:
                # A win closes this progression. A later settled match starts
                # a fresh path, even when both matches share the same kickoff hour.
                paths[strategy] = [
                    p for p in paths[strategy] if p["id"] != path["id"]
                ]
    return None


def _process_rows(cur, rows: list[dict], existing: set[tuple[int, str]],
                  paths: dict[str, list[dict]], locked_paths: set[int],
                  effective_from: datetime, *, settled: bool) -> None:
    rows = sorted(rows, key=lambda row: (row["kickoff_utc"], int(row["id"])))
    groups: dict[int, list[dict]] = defaultdict(list)
    for row in rows:
        groups[_kickoff_hour(row)].append(row)
    for hour in sorted(groups):
        _allocate_group(
            cur, groups[hour], existing, paths, locked_paths, effective_from, settled=settled
        )
        # Refresh path state after each kickoff hour. Pending reservations share
        # the active path and are repriced after settlement synchronization.
        paths.update(_load_paths(cur, effective_from))
        locked_paths.update(_locked_paths(cur, effective_from))
    return None


def _sync_settlements(cur, effective_from: datetime) -> int:
    cur.execute(
        """SELECT b.id AS bet_id, b.strategy, b.stake, b.odds, b.progression_path_id,
                  p.status AS prediction_status, p.result_type, p.set_score_a, p.set_score_b,
                  p.best_of, p.winner_side, p.score_raw, p.settled_at, p.model_favorite_side
           FROM strategy_bets b
           JOIN predictions p ON p.id=b.prediction_id
           WHERE b.status='pending' AND b.kickoff_utc >= %s
             AND p.status IN ('settled','void')
           ORDER BY p.kickoff_utc, b.id
           FOR UPDATE OF b""",
        (effective_from,),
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


def _refresh_pending_allocations(cur, effective_from: datetime) -> dict[str, int]:
    """Reprice every not-yet-started pending bet from the latest settled streak.

    All future pending matches are provisional: they share the strategy's
    current progression state. When an earlier result arrives, this function
    updates their stake and path in-place before the next export.
    """
    cur.execute(
        """SELECT strategy, id, losses FROM strategy_paths
           WHERE status='active' AND created_at >= %s
           ORDER BY strategy, id""",
        (effective_from,),
    )
    active_rows = cur.fetchall()
    changed = {}

    for strategy in STRATEGIES:
        cur.execute(
            """SELECT won FROM strategy_bets
               WHERE strategy=%s AND status='settled' AND kickoff_utc >= %s
               ORDER BY kickoff_utc, id""",
            (strategy, effective_from),
        )
        outcomes = cur.fetchall()
        losses = 0
        for outcome in outcomes:
            if bool(outcome["won"]):
                losses = 0
            else:
                losses += 1

        path_id = None
        if strategy in ("hades", "hera"):
            strategy_paths = [p for p in active_rows if p["strategy"] == strategy]
            if strategy_paths:
                path_id = int(strategy_paths[0]["id"])
                cur.execute(
                    """UPDATE strategy_paths SET losses=%s, updated_at=now()
                       WHERE id=%s""",
                    (losses, path_id),
                )
                extra_ids = [int(p["id"]) for p in strategy_paths[1:]]
                if extra_ids:
                    cur.execute(
                        """UPDATE strategy_paths SET status='closed', updated_at=now()
                           WHERE id = ANY(%s)""",
                        (extra_ids,),
                    )
            else:
                cur.execute(
                    """INSERT INTO strategy_paths(strategy, losses, status, created_at, updated_at)
                       VALUES (%s, %s, 'active', %s, now()) RETURNING id""",
                    (strategy, losses, effective_from),
                )
                path_id = int(cur.fetchone()["id"])
            stake = _stake_for(strategy, losses)
            losses_before = losses
        else:
            stake = BASE_STAKES[strategy]
            losses_before = 0

        cur.execute(
            """UPDATE strategy_bets
               SET stake=%s, progression_path_id=%s, losses_before=%s, updated_at=now()
               WHERE strategy=%s AND status='pending' AND kickoff_utc > now()
                 AND kickoff_utc >= %s""",
            (stake, path_id, losses_before, strategy, effective_from),
        )
        changed[strategy] = max(0, cur.rowcount)
        # Reprice only pending bets from current BETFAN snapshots. Settled bets are immutable.
        cur.execute(
            """UPDATE strategy_bets b
               SET odds=(p.betfan_odds->b.strategy->>'odds')::numeric,
                   odds_source='betfan',
                   odds_snapshot_at=NULLIF(p.betfan_odds->b.strategy->>'updated_at','')::timestamptz,
                   market_key=p.betfan_odds->b.strategy->>'market',
                   selection_key=p.betfan_odds->b.strategy->>'selection',
                   updated_at=now()
               FROM predictions p
               WHERE b.prediction_id=p.id AND b.strategy=%s AND b.status='pending'
                 AND b.kickoff_utc > now() AND b.kickoff_utc >= %s
                 AND p.betfan_odds ? b.strategy
                 AND NULLIF(p.betfan_odds->b.strategy->>'odds','') IS NOT NULL
                 AND (p.betfan_odds->b.strategy->>'odds')::numeric > 1""",
            (strategy, effective_from),
        )
        # A previously selected market that disappears or is suspended is no longer a valid pending bet.
        cur.execute(
            """UPDATE strategy_bets b
               SET status='void', won=NULL, profit_delta=0, updated_at=now()
               FROM predictions p
               WHERE b.prediction_id=p.id AND b.strategy=%s AND b.status='pending'
                 AND b.kickoff_utc > now() AND b.kickoff_utc >= %s
                 AND NOT (p.betfan_odds ? b.strategy)""",
            (strategy, effective_from),
        )
        # Legacy fixed/MoviOdds-priced pending simulations are not valid BETFAN bets.
        # If no corresponding BETFAN snapshot exists, void them rather than retaining
        # a fabricated price or silently falling back to MoviOdds.
        cur.execute(
            """UPDATE strategy_bets b
               SET status='void', won=NULL, profit_delta=0, updated_at=now()
               WHERE b.strategy=%s AND b.status='pending' AND b.odds_source='legacy'
                 AND b.kickoff_utc > now() AND b.kickoff_utc >= %s""",
            (strategy, effective_from),
        )
    return changed


def _refresh_pending_bet_odds(cur, effective_from: datetime) -> dict[str, int]:
    """Apply the last captured prematch BETFAN quote before any settlement sync.

    This includes matches whose kickoff has passed: the stored quote was captured
    while the fixture was prematch and must be frozen before result settlement.
    """
    cur.execute(
        """UPDATE strategy_bets b
           SET odds=(p.betfan_odds->b.strategy->>'odds')::numeric,
               odds_source='betfan',
               odds_snapshot_at=NULLIF(p.betfan_odds->b.strategy->>'updated_at','')::timestamptz,
               market_key=p.betfan_odds->b.strategy->>'market',
               selection_key=p.betfan_odds->b.strategy->>'selection',
               updated_at=now()
           FROM predictions p
           WHERE b.prediction_id=p.id AND b.status='pending' AND b.kickoff_utc >= %s
             AND p.betfan_odds ? b.strategy
             AND NULLIF(p.betfan_odds->b.strategy->>'odds','') IS NOT NULL
             AND (p.betfan_odds->b.strategy->>'odds')::numeric > 1""",
        (effective_from,),
    )
    repriced = max(0, cur.rowcount)
    cur.execute(
        """UPDATE strategy_bets b
           SET status='void', won=NULL, profit_delta=0, updated_at=now()
           WHERE b.status='pending' AND b.kickoff_utc >= %s
             AND (
               b.odds_source='legacy'
               OR NOT EXISTS (
                 SELECT 1 FROM predictions p
                 WHERE p.id=b.prediction_id AND p.betfan_odds ? b.strategy
                   AND NULLIF(p.betfan_odds->b.strategy->>'odds','') IS NOT NULL
                   AND (p.betfan_odds->b.strategy->>'odds')::numeric > 1
               )
             )""",
        (effective_from,),
    )
    voided = max(0, cur.rowcount)
    return {"repriced": repriced, "voided_without_betfan": voided}


def run_strategy_cycle(conn, mto_alerts: dict[str, int] | None = None) -> dict:
    """Settle and allocate bets from the persistent per-strategy start date.

    Historical rows involving players with a current MTO alert remain excluded
    from backfill. Predictions and match history are never deleted by this module.
    """
    with conn.cursor() as cur:
        for strategy in STRATEGIES:
            cur.execute(
                """INSERT INTO strategy_accounts(strategy, starting_bankroll, effective_from)
                   VALUES (%s, %s, %s)
                   ON CONFLICT (strategy) DO NOTHING""",
                (strategy, STARTING_BANKROLL, STRATEGY_EFFECTIVE_FROM),
            )
        cur.execute(
            "SELECT strategy, starting_bankroll, effective_from FROM strategy_accounts FOR UPDATE"
        )
        accounts = {row["strategy"]: row for row in cur.fetchall()}
        effective_from = min(row["effective_from"] for row in accounts.values())

        betfan_odds_sync = _refresh_pending_bet_odds(cur, effective_from)
        settled_bets = _sync_settlements(cur, effective_from)
        cur.execute(
            "SELECT * FROM predictions WHERE status='settled' AND kickoff_utc >= %s ORDER BY kickoff_utc, id",
            (effective_from,),
        )
        historical_rows = cur.fetchall()
        excluded_players = {_normalize_player_name(name) for name in (mto_alerts or {})}
        if excluded_players:
            historical_rows = [
                row for row in historical_rows
                if _normalize_player_name(row.get("player_a")) not in excluded_players
                and _normalize_player_name(row.get("player_b")) not in excluded_players
            ]
        existing = _existing_bets(cur, effective_from)
        paths = _load_paths(cur, effective_from)
        locked = _locked_paths(cur, effective_from)
        before = len(existing)
        _process_rows(
            cur, historical_rows, existing, paths, locked, effective_from, settled=True
        )
        history_inserted = len(existing) - before

        cur.execute(
            "SELECT * FROM predictions WHERE status='pending' AND kickoff_utc >= %s ORDER BY kickoff_utc, id",
            (effective_from,),
        )
        pending_rows = cur.fetchall()
        _process_rows(
            cur, pending_rows, existing, paths, locked, effective_from, settled=False
        )
        pending_inserted = len(existing) - (before + history_inserted)
        repriced_pending = _refresh_pending_allocations(cur, effective_from)
        conn.commit()
    return {
        "betfan_pending_odds": betfan_odds_sync,
        "settled_bets_synced": settled_bets,
        "historical_bets_added": history_inserted,
        "pending_bets_added": pending_inserted,
        "pending_bets_repriced": repriced_pending,
        "effective_from": effective_from.isoformat(),
        "starting_bankroll": float(STARTING_BANKROLL),
        "unlimited_stakes": True,
    }


def _pending_allocation_payload(row: dict) -> dict:
    """Serialize a pending ledger bet using the public dashboard contract."""
    return {
        "stake": float(_decimal(row["stake"]) or Decimal("0")),
        "odds": float(_decimal(row["odds"]) or Decimal("0")),
        "oddsSource": row.get("odds_source") or "legacy",
        "oddsUpdatedAt": row["odds_snapshot_at"].isoformat() if row.get("odds_snapshot_at") else None,
        "market": row.get("market_key"),
        "selection": row.get("selection_key"),
        "pathId": row["progression_path_id"],
        "losses": int(row["losses_before"] or 0),
    }


def export_strategy_data(conn) -> dict:
    """Build durable strategy statistics and the active allocation map from the ledger."""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT strategy, starting_bankroll, effective_from FROM strategy_accounts"
        )
        accounts = {row["strategy"]: row for row in cur.fetchall()}
        cur.execute(
            """SELECT * FROM strategy_bets
               WHERE kickoff_utc >= (SELECT min(effective_from) FROM strategy_accounts)
               ORDER BY kickoff_utc, id"""
        )
        rows = cur.fetchall()
        cur.execute(
            """SELECT id, strategy, losses FROM strategy_paths
               WHERE status='active'
                 AND created_at >= (SELECT min(effective_from) FROM strategy_accounts)
               ORDER BY strategy, losses DESC, id"""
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
                "odds_source": row.get("odds_source") or "legacy",
                "odds_snapshot_at": row["odds_snapshot_at"].isoformat() if row.get("odds_snapshot_at") else None,
                "market_key": row.get("market_key"),
                "selection_key": row.get("selection_key"),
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
        account = accounts.get(key, {})
        starting_bankroll = _decimal(account.get("starting_bankroll")) or STARTING_BANKROLL
        stats[key] = {
            "starting_bankroll": float(starting_bankroll),
            "bankroll": float(starting_bankroll + profit),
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
            allocations.setdefault(prediction_id, {})[key] = _pending_allocation_payload(row)

    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "effective_from": min((row["effective_from"] for row in accounts.values()), default=STRATEGY_EFFECTIVE_FROM).isoformat(),
        "unlimited_stakes": True,
        "allocations": allocations,
        "stats": stats,
        "bets": [item for key in STRATEGIES for item in stats[key]["items"]],
    }
