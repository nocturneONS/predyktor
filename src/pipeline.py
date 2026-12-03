"""Production prediction pipeline: MoviOdds -> frozen model -> NeonDB -> public dashboard."""
from __future__ import annotations

import csv
import gzip
import json
import logging
import os
import re
import sys
import time
import unicodedata
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from src.strategy_ledger import export_strategy_data, run_strategy_cycle
from src.betfan import sync_daily_catalog, sync_selected_predictions
from src.player_registry import upsert_player

ROOT = Path(__file__).resolve().parents[1]
WEB_DATA = Path(os.environ.get("PREDYKTOR_EXPORT_DIR", str(ROOT / "dist" / "data")))
ARCHIVE = ROOT / "archiwum"
MOVIODDS_BASE = "https://moviodds.com"
PROVIDER = "moviodds"
MATCH_WIN_GROUP = "83"
LOG = logging.getLogger("predyktor")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s", datefmt="%Y-%m-%dT%H:%M:%SZ")


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def normalize_name(value: object) -> str:
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    text = text.casefold().replace("’", "'")
    text = re.sub(r"[^a-z0-9]+", " ", text)
    return " ".join(text.split())


def env_required(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise RuntimeError(f"Missing required environment variable: {name}")
    return value


def http_json(path: str, params: dict[str, str] | None = None) -> dict:
    url = MOVIODDS_BASE + path
    if params:
        url += "?" + urlencode(params)
    headers = {
        "Accept": "application/json",
        "Accept-Encoding": "gzip",
        "User-Agent": "PREDYKTOR/1.0",
    }
    api_key = os.environ.get("MOVIODDS_API_KEY", "").strip()
    if api_key:
        headers["X-API-Key"] = api_key
    request = Request(url, headers=headers)
    for attempt in range(3):
        try:
            with urlopen(request, timeout=120) as response:
                body = response.read()
                if response.headers.get("Content-Encoding", "").lower() == "gzip":
                    body = gzip.decompress(body)
            payload = json.loads(body.decode("utf-8"))
            if not isinstance(payload, dict):
                raise RuntimeError(f"MoviOdds {path} returned a non-object JSON payload")
            if payload.get("warming"):
                if attempt < 2:
                    LOG.warning("MoviOdds board is warming; retry in 30 seconds")
                    time.sleep(30)
                    continue
                raise RuntimeError("MoviOdds board remained in warming state")
            return payload
        except HTTPError as exc:
            detail = exc.read(1000).decode("utf-8", "replace")
            raise RuntimeError(f"MoviOdds HTTP {exc.code} for {path}: {detail}") from exc
        except URLError as exc:
            if attempt < 2:
                LOG.warning("MoviOdds connection failed (%s); retry in 15 seconds", exc)
                time.sleep(15)
                continue
            raise RuntimeError(f"MoviOdds connection failed: {exc}") from exc
        except (UnicodeError, json.JSONDecodeError) as exc:
            raise RuntimeError(f"MoviOdds returned invalid JSON for {path}") from exc
    raise RuntimeError(f"Unable to retrieve MoviOdds {path}")


def refresh_current_archives() -> list[str]:
    """Refresh only this season; retain the last known-good file on source errors."""
    import subprocess
    script = ROOT / "scripts" / "update_archives.py"
    if not script.exists():
        LOG.warning("No archive updater present; using committed archives")
        return []
    result = subprocess.run([sys.executable, str(script)], cwd=ROOT, text=True, capture_output=True)
    if result.stdout:
        LOG.info("%s", result.stdout.strip())
    if result.stderr:
        LOG.warning("%s", result.stderr.strip())
    if result.returncode:
        raise RuntimeError("Current-season archive refresh failed without a safe fallback")
    return [line for line in result.stderr.splitlines() if "[WARN]" in line]


def build_training_tables() -> None:
    from src.prediction.feature_engineering import main as build_features
    build_features()
    for tour in ("ATP", "WTA"):
        path = ROOT / "training" / f"{tour.lower()}_training.csv"
        if not path.exists() or path.stat().st_size < 100:
            raise RuntimeError(f"Training feature table is missing or empty: {path}")


def build_player_index(tour: str) -> dict[str, set[str]]:
    """Build conservative exact-name -> archive player ID mapping."""
    folders = ("ATP", "Challanger", "Qualify") if tour == "ATP" else ("WTA",)
    index: dict[str, set[str]] = defaultdict(set)
    for folder in folders:
        directory = ARCHIVE / folder
        if not directory.exists():
            continue
        for path in sorted(directory.glob("*.csv")):
            with path.open(encoding="utf-8-sig", newline="") as handle:
                for row in csv.DictReader(handle):
                    for id_key, name_key in (("winner_id", "winner_name"), ("loser_id", "loser_name")):
                        player_id = str(row.get(id_key) or "").strip()
                        player_name = normalize_name(row.get(name_key))
                        if player_id and player_name:
                            index[player_name].add(player_id)
    return index


def classify_match(match: dict) -> tuple[str, str] | None:
    league = str(match.get("league") or "").strip()
    value = league.casefold()
    if not value or re.search(r"\bitf\b|\butr\b|\bjunior(s)?\b|\bexhibition\b|\bvirtual\b", value):
        return None
    if re.search(r"\b(doubles?|women's doubles|men's doubles|mixed doubles)\b", value):
        return None
    home, away = str(match.get("home") or "").strip(), str(match.get("away") or "").strip()
    if not home or not away or "/" in home or "/" in away:
        return None
    if re.search(r"\bchallenger\b|\bchallengers\b", value):
        return "CHALLENGER", "ATP_CHALLENGER"
    if re.search(r"\bwta(?:\s*[- ]?125)?\b", value):
        return "WTA", "WTA_TOUR"
    if re.search(r"\batp\b", value):
        return "ATP", "ATP_TOUR"
    return None


def quote_is_suspended(quote: dict) -> bool:
    value = quote.get("suspended")
    return value is True or str(value).casefold() in ("1", "true", "yes")


def match_odds(match: dict) -> tuple[float, float] | None:
    group_status = match.get("group_status") or {}
    status = group_status.get(MATCH_WIN_GROUP) or group_status.get(83) or {}
    if status.get("stale") is True:
        return None
    home, away = normalize_name(match.get("home")), normalize_name(match.get("away"))
    prices: dict[str, tuple[datetime, float]] = {}
    for quote in match.get("quotes") or []:
        if str(quote.get("group_id")) != MATCH_WIN_GROUP or quote_is_suspended(quote):
            continue
        label = normalize_name(quote.get("label"))
        if label not in (home, away):
            continue
        try:
            odds = float(quote.get("odds_dec"))
        except (TypeError, ValueError):
            continue
        if odds <= 1.0:
            continue
        stamp = quote.get("ts")
        try:
            ts = datetime.fromisoformat(str(stamp).replace("Z", "+00:00")) if stamp else datetime.min.replace(tzinfo=timezone.utc)
        except ValueError:
            ts = datetime.min.replace(tzinfo=timezone.utc)
        if label not in prices or ts > prices[label][0]:
            prices[label] = (ts, odds)
    if home not in prices or away not in prices:
        return None
    return prices[home][1], prices[away][1]


def parse_kickoff(value: object) -> datetime | None:
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except (TypeError, ValueError):
        return None


def resolve_player(index: dict[str, set[str]], name: str) -> str | None:
    candidates = index.get(normalize_name(name), set())
    return next(iter(candidates)) if len(candidates) == 1 else None


_SURFACE_INDEX: dict[str, dict[str, set[str]]] = {}

def resolve_surface(match: dict, tour: str, league: str) -> str | None:
    value = str(match.get("surface") or "").strip().casefold()
    for surface in ("hard", "clay", "grass", "carpet"):
        if value == surface or value.startswith(surface):
            return surface.title()
    if tour not in _SURFACE_INDEX:
        folders = ("ATP", "Challanger", "Qualify") if tour in ("ATP", "CHALLENGER") else ("WTA",)
        index: dict[str, set[str]] = defaultdict(set)
        for folder in folders:
            directory = ARCHIVE / folder
            if not directory.exists():
                continue
            for path in sorted(directory.glob("*.csv")):
                with path.open(encoding="utf-8-sig", newline="") as handle:
                    for row in csv.DictReader(handle):
                        name = normalize_name(row.get("tourney_name"))
                        surface_name = str(row.get("surface") or "").strip().title()
                        if name and surface_name in ("Hard", "Clay", "Grass", "Carpet"):
                            index[name].add(surface_name)
        _SURFACE_INDEX[tour] = index
    found = _SURFACE_INDEX[tour].get(normalize_name(league), set())
    return next(iter(found)) if len(found) == 1 else None

def connect_db():
    dsn = os.environ.get("NEON_DATABASE_URL") or os.environ.get("DATABASE_URL")
    if not dsn:
        raise RuntimeError("Missing NEON_DATABASE_URL GitHub Actions secret")
    return psycopg.connect(dsn, row_factory=dict_row, connect_timeout=30)


def ensure_schema(conn) -> None:
    schema = ROOT / "db" / "schema.sql"
    if not schema.exists():
        raise RuntimeError("db/schema.sql is missing")
    with conn.cursor() as cur:
        for statement in schema.read_text(encoding="utf-8").split(";"):
            if statement.strip():
                cur.execute(statement)


def get_existing_ids(conn) -> set[str]:
    with conn.cursor() as cur:
        cur.execute("SELECT provider_match_id FROM predictions WHERE provider=%s", (PROVIDER,))
        return {str(row["provider_match_id"]) for row in cur.fetchall()}


def create_predictions(conn, board: dict, indexes: dict[str, dict[str, set[str]]]) -> dict:
    matches = board.get("matches")
    if not isinstance(matches, list):
        raise RuntimeError("MoviOdds /odds response has no matches[] array")
    existing = get_existing_ids(conn)
    counts = Counter()
    inserted = 0
    from src.prediction.engine import predict_match

    for match in matches:
        if str(match.get("sport") or "tennis").casefold() != "tennis":
            counts["other_sport"] += 1
            continue
        if match.get("in_play") is True:
            counts["in_play"] += 1
            continue
        fixture_id = str(match.get("id") or "").strip()
        if not fixture_id:
            counts["missing_id"] += 1
            continue
        if fixture_id in existing:
            counts["already_analyzed"] += 1
            continue
        classified = classify_match(match)
        if not classified:
            counts["excluded_competition_or_doubles"] += 1
            continue
        tour, level = classified
        odds = match_odds(match)
        if not odds:
            counts["missing_or_stale_two_way_odds"] += 1
            continue
        kickoff = parse_kickoff(match.get("kickoff_utc"))
        if not kickoff or kickoff <= utc_now():
            counts["missing_or_past_kickoff"] += 1
            continue
        home, away = str(match.get("home") or "").strip(), str(match.get("away") or "").strip()
        # Challenger uses the ATP player universe and the ATP model.
        player_index_tour = "ATP" if tour == "CHALLENGER" else tour
        player_a_id = resolve_player(indexes[player_index_tour], home)
        player_b_id = resolve_player(indexes[player_index_tour], away)
        if not player_a_id or not player_b_id or player_a_id == player_b_id:
            counts["unmatched_or_ambiguous_player"] += 1
            continue
        league = str(match.get("league") or "")
        surface = resolve_surface(match, tour, league)
        best_of = 5 if tour == "ATP" and any(x in league.casefold() for x in ("australian open", "roland garros", "wimbledon", "us open")) else 3
        try:
            result = predict_match(
                tour="ATP" if tour == "CHALLENGER" else tour,
                player_a_id=player_a_id, player_b_id=player_b_id,
                player_a=home, player_b=away, surface=surface,
                level=level, match_date=kickoff.date().isoformat(),
                odds_a=odds[0], odds_b=odds[1], best_of=best_of,
                round_name=str(match.get("round") or ""),
                indoor=str(match.get("indoor") or ""),
            )
        except Exception as exc:
            counts["prediction_error"] += 1
            LOG.exception("Prediction failed for fixture %s: %s", fixture_id, exc)
            continue

        analysis = result.get("market_analysis") or {}
        model_fav = "A" if result["model_probability_a"] >= result["model_probability_b"] else "B"
        market_fav = analysis.get("market_favorite_side") or ("A" if result["market_probability_a"] >= result["market_probability_b"] else "B")
        with conn.cursor() as cur:
            cur.execute(
                """INSERT INTO predictions (
                    provider,provider_match_id,tour,competition_level,league,tourney_name,kickoff_utc,
                    player_a,player_b,player_a_id,player_b_id,surface,round,best_of,odds_a,odds_b,
                    model_probability_a,model_probability_b,market_probability_a,market_probability_b,
                    edge_a,edge_b,model_favorite_side,market_favorite_side,market_analysis,features,source_payload
                ) VALUES (
                    %s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s
                ) ON CONFLICT(provider,provider_match_id) DO NOTHING RETURNING id""",
                (
                    PROVIDER, fixture_id, tour, level, league, league, kickoff,
                    result["player_a"], result["player_b"], result["player_a_id"], result["player_b_id"],
                    surface, result.get("round"), best_of, result["odds_a"], result["odds_b"],
                    result["model_probability_a"], result["model_probability_b"],
                    result["market_probability_a"], result["market_probability_b"],
                    result["edge_a"], result["edge_b"], model_fav, market_fav,
                    Jsonb(result.get("market_analysis") or {}), Jsonb(result.get("features") or {}),
                    Jsonb({"id": fixture_id, "league": league, "kickoff_utc": match.get("kickoff_utc"),
                           "home": home, "away": away, "sport": match.get("sport"), "quotes": match.get("quotes") or []}),
                ),
            )
            if cur.fetchone():
                # Keep the canonical tennis identity registry current as soon as
                # a new MoviOdds fixture is converted into a prediction.
                upsert_player(cur, result["player_a"], provider="predyktor_archive",
                              provider_player_id=str(result["player_a_id"]),
                              provider_name=result["player_a"],
                              metadata={"origin": "moviodds_prediction"})
                upsert_player(cur, result["player_b"], provider="predyktor_archive",
                              provider_player_id=str(result["player_b_id"]),
                              provider_name=result["player_b"],
                              metadata={"origin": "moviodds_prediction"})
                inserted += 1
                existing.add(fixture_id)
                counts["analyzed"] += 1
            else:
                counts["duplicate_race"] += 1
        conn.commit()
    return {"board_matches": len(matches), "inserted": inserted, "counts": dict(counts)}


def parse_tennis_score(score: object) -> tuple[int, int] | None:
    """Return set wins A:B from common tennis score strings; reject incomplete/retired."""
    raw = str(score or "").strip()
    if not raw or re.search(r"\b(ret|retired|walkover|w\.o\.|abandoned|cancelled|canceled)\b", raw, re.I):
        return None
    sets = re.findall(r"(\d{1,2})\s*[-:]\s*(\d{1,2})", raw)
    if not sets:
        return None
    a = b = 0
    for left, right in sets:
        x, y = int(left), int(right)
        if x == y or max(x, y) < 6:
            continue
        if x >= 6 and x - y >= 2 or x == 7 and y in (5, 6):
            a += 1
        elif y >= 6 and y - x >= 2 or y == 7 and x in (5, 6):
            b += 1
    return (a, b) if a != b else None



def is_regular_completed_prediction(row: dict) -> bool:
    """Only a settled, regular and format-valid score is retained as match history."""
    return (
        row.get("status") == "settled"
        and row.get("result_type") == "regular"
        and is_completed_match_score(
            row.get("set_score_a"), row.get("set_score_b"), row.get("best_of", 3)
        )
    )


def should_delete_prediction(row: dict, now: datetime | None = None) -> bool:
    """Void records are disposable immediately; every other non-regular row expires at 72h."""
    if row.get("status") == "void":
        return True
    kickoff = parse_kickoff(row.get("kickoff_utc"))
    if kickoff is None:
        return False
    current = now or utc_now()
    if current.tzinfo is None:
        current = current.replace(tzinfo=timezone.utc)
    return kickoff < current.astimezone(timezone.utc) - timedelta(hours=72) and not is_regular_completed_prediction(row)


def is_void_result(result: dict, score_raw: object = "") -> bool:
    """Recognize walkovers, retirements and matches that were not completed normally."""
    values = [score_raw] + [result.get(k) for k in (
        "status", "status_name", "status_text", "status_description", "status_code",
        "result", "result_status", "event_status", "event_status_code",
        "match_status", "match_state", "state",
    )]
    text = " ".join(str(v or "") for v in values).casefold()
    pattern = (
        r"\b(w\.?\s*/?\s*o\.?|walk[\s-]?over|wo|retired|retirement|ret\.?|"
        r"abandoned|cancelled|canceled|default(?:ed)?|forfeit(?:ed)?|disqualified|"
        r"not\s+played|suspended|interrupted|aborted)\b"
    )
    return bool(re.search(pattern, text))


def is_completed_bo3_score(score_a: object, score_b: object) -> bool:
    """True only for a completed best-of-three result: 2:0, 0:2, 2:1 or 1:2."""
    try:
        a, b = int(score_a), int(score_b)
    except (TypeError, ValueError):
        return False
    return (a, b) in {(2, 0), (0, 2), (2, 1), (1, 2)}


def is_completed_match_score(score_a: object, score_b: object, best_of: object = 3) -> bool:
    """Validate a completed BO3 or BO5 result against the match format."""
    try:
        a, b, format_sets = int(score_a), int(score_b), int(best_of)
    except (TypeError, ValueError):
        return False
    if format_sets not in (3, 5) or a < 0 or b < 0:
        return False
    required = format_sets // 2 + 1
    return (a == required and b < required and a + b <= format_sets) or (
        b == required and a < required and a + b <= format_sets
    )


def settle_from_moviodds(conn) -> dict:
    """Settle only by the same stable MoviOdds fixture ID; cleanup runs after ledger sync."""
    results = http_json("/results", {"sport": "tennis"})
    rows = results.get("results") or []
    if not isinstance(rows, list):
        raise RuntimeError("MoviOdds /results response has no results[] array")
    by_id = {str(row.get("fixture_id")): row for row in rows if row.get("fixture_id")}
    settled = 0
    with conn.cursor() as cur:
        cur.execute(
            """SELECT * FROM predictions WHERE provider=%s AND status='pending'
               AND kickoff_utc < now() ORDER BY kickoff_utc""",
            (PROVIDER,),
        )
        pending = cur.fetchall()
    for prediction in pending:
        result = by_id.get(str(prediction["provider_match_id"]))
        if not result:
            continue
        score_raw = result.get("final_score") or result.get("score") or ""
        parsed = parse_tennis_score(score_raw)
        if is_void_result(result, score_raw):
            reason = "non_regular_result"
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE predictions SET status='void',result_type='void',score_raw=%s,settlement_reason=%s,settlement_attempts=settlement_attempts+1,last_checked_at=now(),settled_at=now(),updated_at=now() WHERE id=%s",
                    (str(score_raw or reason), reason, prediction["id"]),
                )
                cur.execute(
                    "INSERT INTO settlement_checks(prediction_id,reason,candidate_count,candidate_summary) VALUES (%s,%s,1,%s)",
                    (prediction["id"], reason, Jsonb([result])),
                )
            conn.commit()
            settled += 1
            continue
        if not parsed and isinstance(result.get("periods"), list):
            period_scores = []
            for period in result["periods"]:
                if not isinstance(period, dict):
                    continue
                left = period.get("home_score", period.get("home"))
                right = period.get("away_score", period.get("away"))
                if left is not None and right is not None:
                    period_scores.append(f"{left}-{right}")
            if period_scores:
                score_raw = ", ".join(period_scores)
                parsed = parse_tennis_score(score_raw)
        home = normalize_name(result.get("home"))
        away = normalize_name(result.get("away"))
        pa = normalize_name(prediction["player_a"])
        pb = normalize_name(prediction["player_b"])
        if {home, away} != {pa, pb}:
            continue
        if not parsed:
            reason = "nonstandard_or_incomplete_result"
            with conn.cursor() as cur:
                cur.execute("UPDATE predictions SET settlement_attempts=settlement_attempts+1,last_checked_at=now(),settlement_reason=%s,updated_at=now() WHERE id=%s", (reason,prediction["id"]))
                cur.execute("INSERT INTO settlement_checks(prediction_id,reason,candidate_count,candidate_summary) VALUES (%s,%s,1,%s)", (prediction["id"],reason,Jsonb([result])))
            conn.commit()
            continue
        if home != pa:
            parsed = (parsed[1], parsed[0])
        if not is_completed_match_score(parsed[0], parsed[1], prediction.get("best_of", 3)):
            reason = "nonstandard_or_incomplete_result"
            with conn.cursor() as cur:
                cur.execute("UPDATE predictions SET settlement_attempts=settlement_attempts+1,last_checked_at=now(),settlement_reason=%s,updated_at=now() WHERE id=%s", (reason,prediction["id"]))
                cur.execute("INSERT INTO settlement_checks(prediction_id,reason,candidate_count,candidate_summary) VALUES (%s,%s,1,%s)", (prediction["id"],reason,Jsonb([result])))
            conn.commit()
            continue
        if parsed[0] > parsed[1]:
            winner_side = "A"
        else:
            winner_side = "B"
        winner_name = prediction["player_a"] if winner_side == "A" else prediction["player_b"]
        model_side = prediction["model_favorite_side"]
        market_side = prediction["market_favorite_side"]
        model_correct = model_side == winner_side
        market_correct = market_side == winner_side
        relation = "both_correct" if model_correct and market_correct else "model_only_correct" if model_correct else "market_only_correct" if market_correct else "both_wrong"
        with conn.cursor() as cur:
            cur.execute(
                """UPDATE predictions SET status='settled',match_date=kickoff_utc::date,winner_name=%s,winner_side=%s,
                   score_raw=%s,set_score_a=%s,set_score_b=%s,result_type='regular',
                   model_correct=%s,market_correct=%s,model_market_relation=%s,settlement_reason=NULL,
                   last_checked_at=now(),settled_at=now(),updated_at=now() WHERE id=%s""",
                (winner_name,winner_side,str(score_raw),parsed[0],parsed[1],model_correct,market_correct,relation,prediction["id"]),
            )
            cur.execute("INSERT INTO settlement_checks(prediction_id,reason,candidate_count,candidate_summary) VALUES (%s,'settled_moviodds_fixture_id',1,%s)", (prediction["id"],Jsonb([result])))
        conn.commit()
        settled += 1
    # The main pipeline runs cleanup immediately after settlement and before strategy processing.
    # Cleanup is also scheduled independently so MoviOdds outages cannot block expiry enforcement.
    return {"moviodds_results": len(rows), "settled": settled, "pending_checked": len(pending)}


def cleanup_expired_predictions(conn) -> dict[str, int]:
    """Delete void fixtures immediately and all non-regular fixtures after 72h.

    Strategy bets are detached operationally, not deleted: pending bets linked to
    expiring fixtures are voided first, preserving the independent strategy ledger.
    Settled regular results with a complete score valid for their match format remain.
    """
    with conn.cursor() as cur:
        cur.execute(
            """SELECT p.id
               FROM predictions p
               WHERE p.status='void'
                  OR (
                    p.kickoff_utc < now() - interval '72 hours'
                    AND NOT (
                      p.status='settled'
                      AND p.result_type='regular'
                      AND (
                        (p.best_of=3 AND (
                          (p.set_score_a=2 AND p.set_score_b IN (0,1))
                          OR (p.set_score_b=2 AND p.set_score_a IN (0,1))
                        ))
                        OR
                        (p.best_of=5 AND (
                          (p.set_score_a=3 AND p.set_score_b IN (0,1,2))
                          OR (p.set_score_b=3 AND p.set_score_a IN (0,1,2))
                        ))
                      )
                    )
                  )
               ORDER BY p.id
               FOR UPDATE"""
        )
        expired_ids = [int(row["id"]) for row in cur.fetchall()]
        if not expired_ids:
            conn.commit()
            return {"expired_deleted": 0, "strategy_bets_voided": 0}

        cur.execute(
            """UPDATE strategy_bets
               SET status='void', won=NULL, profit_delta=0,
                   result_type=COALESCE(result_type, 'expired_unresolved'),
                   settled_at=COALESCE(settled_at, now()), updated_at=now()
               WHERE prediction_id = ANY(%s) AND status='pending'""",
            (expired_ids,),
        )
        bets_voided = max(0, cur.rowcount)
        cur.execute("DELETE FROM predictions WHERE id = ANY(%s)", (expired_ids,))
        deleted = max(0, cur.rowcount)
    conn.commit()
    LOG.info(
        "Prediction cleanup: deleted=%d strategy_bets_voided=%d (void immediately; other invalid rows after 72h)",
        deleted, bets_voided,
    )
    return {"expired_deleted": deleted, "strategy_bets_voided": bets_voided}


def brier(rows: list[dict], probability_key: str, outcome_key: str) -> float | None:
    if not rows:
        return None
    return sum((float(r[probability_key]) - float(r[outcome_key])) ** 2 for r in rows) / len(rows)


def summarize(rows: list[dict]) -> dict:
    regular = [r for r in rows if r.get("result_type") == "regular" and r.get("winner_side") in ("A", "B") and is_completed_bo3_score(r.get("set_score_a"), r.get("set_score_b"))]
    result: dict = {}
    for name, tour_rows in [("overall", regular)] + [(tour, [r for r in regular if r["tour"] == tour]) for tour in ("ATP", "WTA", "CHALLENGER")]:
        n = len(tour_rows)
        model_correct = sum(bool(r["model_correct"]) for r in tour_rows)
        market_correct = sum(bool(r["market_correct"]) for r in tour_rows)
        disagreements = [r for r in tour_rows if r["model_favorite_side"] != r["market_favorite_side"]]
        score_dist = Counter(f'{r["set_score_a"]}:{r["set_score_b"]}' for r in tour_rows if r.get("set_score_a") is not None and r.get("set_score_b") is not None)
        sets_dist = Counter(int(r["set_score_a"]) + int(r["set_score_b"]) for r in tour_rows if r.get("set_score_a") is not None and r.get("set_score_b") is not None)
        set_relation = {}
        for relation in ("both_correct", "model_only_correct", "market_only_correct", "both_wrong"):
            set_relation[relation] = dict(Counter(f'{r["set_score_a"]}:{r["set_score_b"]}' for r in tour_rows if r.get("model_market_relation") == relation and r.get("set_score_a") is not None and r.get("set_score_b") is not None))
        item = {
            "settled": n, "model_correct": model_correct, "market_correct": market_correct,
            "model_accuracy": model_correct / n if n else None,
            "market_accuracy": market_correct / n if n else None,
            "disagreements": len(disagreements),
            "model_accuracy_when_disagree": sum(bool(r["model_correct"]) for r in disagreements) / len(disagreements) if disagreements else None,
            "market_accuracy_when_disagree": sum(bool(r["market_correct"]) for r in disagreements) / len(disagreements) if disagreements else None,
            "model_brier_score": brier(tour_rows, "model_probability_a", "outcome_a"),
            "market_brier_score": brier(tour_rows, "market_probability_a", "outcome_a"),
            "set_score_distribution": dict(score_dist), "sets_played_distribution": dict(sets_dist),
            "set_score_by_relation": set_relation,
            "model_market_outcomes": dict(Counter(r["model_market_relation"] for r in tour_rows)),
        }
        result[name] = item
    return result



def build_match_intelligence(rows: list[dict]) -> dict:
    """Outcome analytics split by model/market favorite configuration and value signal."""
    regular = [
        r for r in rows
        if r.get("result_type") == "regular"
        and r.get("winner_side") in ("A", "B")
        and r.get("set_score_a") is not None
        and r.get("set_score_b") is not None
        and is_completed_bo3_score(r.get("set_score_a"), r.get("set_score_b"))
    ]

    def bucket(items: list[dict]) -> dict:
        total = len(items)
        three = [r for r in items if int(r["set_score_a"]) + int(r["set_score_b"]) == 3]
        disagree = [r for r in items if r.get("model_favorite_side") != r.get("market_favorite_side")]
        value_rows = disagree
        both_wrong = [r for r in items if not r.get("model_correct") and not r.get("market_correct")]
        model_only = [r for r in items if r.get("model_correct") and not r.get("market_correct")]
        market_only = [r for r in items if not r.get("model_correct") and r.get("market_correct")]
        both_right = [r for r in items if r.get("model_correct") and r.get("market_correct")]

        def score_counts(subset: list[dict], favorite_side: str | None = None) -> dict:
            counts = Counter()
            for row in subset:
                a, b = int(row["set_score_a"]), int(row["set_score_b"])
                if favorite_side == "WINNER":
                    winner_sets, loser_sets = max(a, b), min(a, b)
                    key = f"{winner_sets}:{loser_sets}"
                elif favorite_side in ("MODEL", "MARKET"):
                    fav = row.get("model_favorite_side" if favorite_side == "MODEL" else "market_favorite_side")
                    won = row.get("winner_side") == fav
                    fav_sets = a if fav == "A" else b
                    dog_sets = b if fav == "A" else a
                    key = f"{fav_sets}:{dog_sets}" if won else f"upset_{fav_sets}:{dog_sets}"
                elif favorite_side in ("A", "B"):
                    won = row.get("winner_side") == favorite_side
                    winner_sets = max(a, b) if won else min(a, b)
                    loser_sets = min(a, b) if won else max(a, b)
                    key = f"{winner_sets}:{loser_sets}" if won else f"upset_{loser_sets}:{winner_sets}"
                else:
                    key = f"{a}:{b}"
                counts[key] += 1
            return dict(counts)

        def relation_stats(subset: list[dict]) -> dict:
            n = len(subset)
            return {
                "count": n,
                "three_set_count": sum(int(r["set_score_a"]) + int(r["set_score_b"]) == 3 for r in subset),
                "three_set_rate": sum(int(r["set_score_a"]) + int(r["set_score_b"]) == 3 for r in subset) / n if n else None,
                "scores": score_counts(subset),
            }

        configs = {}
        for model_side in ("A", "B"):
            for market_side in ("A", "B"):
                subset = [r for r in items if r.get("model_favorite_side") == model_side and r.get("market_favorite_side") == market_side]
                key = f"{model_side}/{market_side}"
                configs[key] = {
                    **relation_stats(subset),
                    "value_count": sum(bool((r.get("market_analysis") or {}).get("is_value")) for r in subset),
                    "model_correct": sum(bool(r.get("model_correct")) for r in subset),
                    "market_correct": sum(bool(r.get("market_correct")) for r in subset),
                    "both_wrong_count": sum(not r.get("model_correct") and not r.get("market_correct") for r in subset),
                    "model_favorite_scores": score_counts(subset, "MODEL"),
                    "market_favorite_scores": score_counts(subset, "MARKET"),
                }

        return {
            "sample_size": total,
            "three_set_count": len(three),
            "three_set_rate": len(three) / total if total else None,
            "two_set_count": total - len(three),
            "value_count": len(value_rows),
            "value_model_correct": sum(bool(r.get("model_correct")) for r in value_rows),
            "value_market_correct": sum(bool(r.get("market_correct")) for r in value_rows),
            "value_model_accuracy": sum(bool(r.get("model_correct")) for r in value_rows) / len(value_rows) if value_rows else None,
            "value_market_accuracy": sum(bool(r.get("market_correct")) for r in value_rows) / len(value_rows) if value_rows else None,
            "value_model_only": sum(bool(r.get("model_correct")) and not bool(r.get("market_correct")) for r in value_rows),
            "value_market_only": sum(not bool(r.get("model_correct")) and bool(r.get("market_correct")) for r in value_rows),
            "value_both_wrong": sum(not bool(r.get("model_correct")) and not bool(r.get("market_correct")) for r in value_rows),
            "value_rate": len(value_rows) / total if total else None,
            "value_three_set_count": sum(int(r["set_score_a"]) + int(r["set_score_b"]) == 3 for r in value_rows),
            "value_three_set_rate": sum(int(r["set_score_a"]) + int(r["set_score_b"]) == 3 for r in value_rows) / len(value_rows) if value_rows else None,
            "value_score_distribution": score_counts(value_rows),
            "disagreement_count": len(disagree),
            "agreement_count": total - len(disagree),
            "outcomes": {
                "both_correct": relation_stats(both_right),
                "model_only_correct": relation_stats(model_only),
                "market_only_correct": relation_stats(market_only),
                "both_wrong": relation_stats(both_wrong),
            },
            "score_distribution": score_counts(items),
            "winner_score_distribution": score_counts(items, "WINNER"),
            "model_favorite_score_distribution": score_counts(items, "MODEL"),
            "market_favorite_score_distribution": score_counts(items, "MARKET"),
            "configurations": configs,
        }

    return {
        "overall": bucket(regular),
        "by_tour": {tour: bucket([r for r in regular if r.get("tour") == tour]) for tour in ("ATP", "WTA", "CHALLENGER")},
    }


MTO_SOURCE_URL = "https://thetennistrader.com/tennis-medical-timeouts.html"

class _MtoTableParser(HTMLParser):
    """Parse The Tennis Trader MTO page: its log is a sequence of .flagrow divs, not a table."""
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.rows = []
        self.depth = 0
        self.player_depth = 0
        self.meta_depth = 0
        self.player_parts = []
        self.meta_parts = []
    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        classes = set((attrs.get("class") or "").split())
        if tag == "div" and self.depth == 0 and "flagrow" in classes:
            self.depth = 1
            self.player_depth = 0
            self.meta_depth = 0
            self.player_parts = []
            self.meta_parts = []
            return
        if self.depth:
            if tag == "div":
                self.depth += 1
                if "meta" in classes: self.meta_depth = self.depth
            elif tag == "b":
                self.player_depth = self.depth
    def handle_data(self, data):
        if self.depth:
            if self.player_depth: self.player_parts.append(data)
            if self.meta_depth: self.meta_parts.append(data)
    def handle_endtag(self, tag):
        if not self.depth: return
        if tag == "b": self.player_depth = 0
        elif tag == "div":
            if self.depth == self.meta_depth: self.meta_depth = 0
            self.depth -= 1
            if self.depth == 0:
                player = " ".join("".join(self.player_parts).split())
                meta = " ".join("".join(self.meta_parts).split())
                if player and meta: self.rows.append((player, meta))
def parse_mto_date(value: str):
    for fmt in ("%d/%m/%Y", "%d.%m.%Y", "%Y-%m-%d", "%d-%m-%Y", "%d/%m/%y", "%d.%m.%y", "%d-%b-%Y", "%d %b %Y", "%b %d, %Y"):
        try: return datetime.strptime(str(value).strip(), fmt).date()
        except ValueError: pass
    return None

def match_mto_player(abbreviated: str, active_names: list[str]) -> str | None:
    query = normalize_name(str(abbreviated or "").replace(".", " "))
    if not query: return None
    exact = [name for name in active_names if normalize_name(name) == query]
    if len(exact) == 1: return exact[0]
    tokens = query.split()
    if len(tokens) < 2 or len(tokens[0]) != 1: return None
    candidates = []
    for name in active_names:
        parts = normalize_name(name).split()
        if len(parts) >= 2 and parts[0].startswith(tokens[0]) and parts[-1] == tokens[-1]: candidates.append(name)
    return candidates[0] if len(candidates) == 1 else None

def refresh_mto_alerts(conn) -> dict[str, int]:
    with conn.cursor() as cur:
        cur.execute("SELECT player_a, player_b FROM predictions WHERE status='pending'")
        pairs = cur.fetchall()
    active_names = sorted({str(row[key]).strip() for row in pairs for key in ("player_a", "player_b") if row.get(key)})
    if not active_names: return {}
    # GitHub-hosted Ubuntu runners include curl. Fetch the complete page with redirects and retries.
    import subprocess
    curl = subprocess.run(
        [
            "curl", "--location", "--fail", "--silent", "--show-error",
            "--compressed", "--max-time", "35",
            "--retry", "2", "--retry-all-errors", "--retry-delay", "2",
            "--user-agent", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36",
            "--header", "Accept: text/html,application/xhtml+xml",
            MTO_SOURCE_URL,
        ],
        check=True, capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    html = curl.stdout
    if len(html) < 1000:
        raise RuntimeError(f"MTO source returned suspiciously short HTML ({len(html)} chars)")
    LOG.info("MTO source HTML downloaded: %d characters", len(html))
    parser = _MtoTableParser(); parser.feed(html)
    if not parser.rows: raise RuntimeError("MTO source returned no .flagrow entries")
    today = utc_now().date(); cutoff = today - timedelta(days=7)
    alerts = {}
    for source_name, meta in parser.rows:
        # .meta begins with an ISO date, followed by tournament information.
        match = re.match(r"\s*(\d{4}-\d{2}-\d{2})\b", meta)
        if not match: continue
        event_date = parse_mto_date(match.group(1))
        if not event_date or event_date < cutoff or event_date > today: continue
        # Ignore non-player promotional rows (e.g. bookmaker names).
        if source_name.casefold() in {"pre", "the last 7 days in full"}: continue
        matched = match_mto_player(source_name, active_names)
        if matched and (matched not in alerts or event_date > alerts[matched]): alerts[matched] = event_date
    result = {name: (today - event_date).days for name, event_date in alerts.items()}
    LOG.info("MTO check complete: flagrows=%d active_players=%d dated_rows=%d matched_players=%d", len(parser.rows), len(active_names), sum(1 for _, meta in parser.rows if re.match(r"\s*\d{4}-\d{2}-\d{2}\b", meta)), len(result))
    return result

def export_website_data(conn, mto_alerts: dict[str, int] | None = None) -> dict:
    mto_alerts = mto_alerts or {}
    mto_by_name = {normalize_name(name): days for name, days in mto_alerts.items()}
    WEB_DATA.mkdir(parents=True, exist_ok=True)
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM predictions ORDER BY kickoff_utc DESC")
        rows = cur.fetchall()
    settled = [r for r in rows if r["status"] == "settled"]
    pending = [r for r in rows if r["status"] == "pending"]
    unresolved = [r for r in rows if r["status"] == "unresolved" or (r["status"] == "pending" and r["kickoff_utc"] < utc_now() - timedelta(hours=4))]
    for row in rows:
        if row.get("set_score_a") is not None and row.get("set_score_b") is not None:
            row["outcome_a"] = 1.0 if row.get("winner_side") == "A" else 0.0
    stats = summarize(settled)
    match_intelligence = build_match_intelligence(settled)
    reason_counts = Counter(r.get("settlement_reason") or "awaiting_result" for r in unresolved)
    def iso(value):
        return value.isoformat() if hasattr(value, "isoformat") else value
    def clean(row):
        return {key: iso(value) for key, value in row.items() if key not in ("source_payload", "features")}
    unsettled_rows = []
    for row in unresolved:
        item = clean(row)
        item["hours_since_kickoff"] = round((utc_now() - row["kickoff_utc"]).total_seconds() / 3600, 1)
        unsettled_rows.append(item)
    pending_rows = []
    for row in pending:
        item = clean(row)
        item["mto_a_days_ago"] = mto_by_name.get(normalize_name(row.get("player_a")))
        item["mto_b_days_ago"] = mto_by_name.get(normalize_name(row.get("player_b")))
        pending_rows.append(item)
    settled_rows = [clean(r) for r in sorted(settled, key=lambda x: x["kickoff_utc"], reverse=True)]
    strategy_payload = export_strategy_data(conn)
    # Independent BETFAN fixtures feed the public upcoming board; this does not
    # depend on whether PREDYKTOR generated a prediction for the match.
    with conn.cursor() as cur:
        cur.execute("""
            SELECT e.event_id, e.category_id, e.event_name, e.event_start, e.event_date,
                   e.participants, e.team1, e.team2, e.tournament_name, e.location,
                   COALESCE(jsonb_agg(
                     jsonb_build_object(
                       'game_id', m.game_id, 'game_name', m.game_name,
                       'game_type', m.game_type, 'argument', m.argument,
                       'status', m.market_status,
                       'outcomes', COALESCE((
                         SELECT jsonb_agg(jsonb_build_object(
                           'outcome_id', o.outcome_id, 'name', o.outcome_name,
                           'status', o.outcome_status, 'odds', cc.odds,
                           'observed_at', cc.observed_at,
                           'history', COALESCE((
                             SELECT jsonb_agg(jsonb_build_object(
                               'odds', h.odds, 'observed_at', h.observed_at
                             ) ORDER BY h.observed_at DESC)
                             FROM betfan_catalog_odds_history h
                             WHERE h.outcome_id=o.outcome_id
                           ), '[]'::jsonb)
                         ) ORDER BY o.outcome_id)
                         FROM betfan_catalog_outcomes o
                         LEFT JOIN betfan_catalog_odds_current cc ON cc.outcome_id=o.outcome_id
                         WHERE o.game_id=m.game_id
                       ), '[]'::jsonb)
                     ) ORDER BY m.game_id
                   ) FILTER (WHERE m.game_id IS NOT NULL), '[]'::jsonb) AS markets
            FROM betfan_catalog_events e
            LEFT JOIN betfan_catalog_markets m ON m.event_id=e.event_id
            WHERE e.event_date >= (now() AT TIME ZONE 'Europe/Warsaw')::date
              AND e.event_date <= (now() AT TIME ZONE 'Europe/Warsaw')::date + 1
              AND e.event_start IS NOT NULL
              AND e.event_start > now()
              AND COALESCE(e.raw_payload->>'isLive', 'false') NOT IN ('true', '1')
            GROUP BY e.event_id
            ORDER BY e.event_start NULLS LAST, e.category_id, e.event_name
        """)
        catalog_rows = cur.fetchall()
    category_labels = {396: "ATP", 399: "WTA", 1238: "WTA 125", 210: "Challenger"}
    upcoming_events = []
    for event in catalog_rows:
        participants = event.get("participants") or []
        if not isinstance(participants, list) or len(participants) != 2:
            continue
        if any("/" in str(name) for name in participants):
            continue
        markets = event.get("markets") or []
        main_odds = {"winner_a": None, "winner_b": None}
        for market in markets:
            market_name = str(market.get("game_name") or "").casefold()
            if not any(token in market_name for token in ("zwyci", "winner", "match result", "wynik meczu")):
                continue
            for outcome in market.get("outcomes") or []:
                outcome_name = normalize_name(outcome.get("name"))
                odds_value = outcome.get("odds")
                if odds_value is None:
                    continue
                if outcome_name == normalize_name(participants[0]):
                    main_odds["winner_a"] = float(odds_value)
                elif outcome_name == normalize_name(participants[1]):
                    main_odds["winner_b"] = float(odds_value)
            if all(main_odds.values()):
                break
        event_start = event.get("event_start")
        event_date = event.get("event_date")
        upcoming_events.append({
            "event_id": event["event_id"],
            "category_id": event["category_id"],
            "category_name": category_labels.get(event["category_id"], "Tenis"),
            "tour": category_labels.get(event["category_id"], "Tenis"),
            "event_name": event.get("event_name"),
            "tournament_name": event.get("tournament_name") or event.get("location") or category_labels.get(event["category_id"], "Tenis"),
            "location": event.get("location"),
            "country": event.get("country"),
            "team1": event.get("team1") or participants[0],
            "team2": event.get("team2") or participants[1],
            "event_start": event_start.isoformat() if hasattr(event_start, "isoformat") else event_start,
            "event_date": event_date.isoformat() if hasattr(event_date, "isoformat") else event_date,
            "participants": participants,
            "main_odds": main_odds,
            "markets": markets,
        })
    generated = utc_now().isoformat()
    total = len(rows)
    stats_payload = {
        "generated_at": generated, "total_predictions": total, "pending_count": len(pending),
        "overall": stats["overall"], "by_tour": {k: stats[k] for k in ("ATP", "WTA", "CHALLENGER")},
        "match_intelligence": match_intelligence,
        "unsettled": {"count": len(unresolved), "by_reason": dict(reason_counts)},
    }
    payloads = {
        "predictions.json": {"generated_at": generated, "predictions": pending_rows},
        "stats.json": stats_payload,
        "unsettled.json": {"generated_at": generated, "count": len(unresolved), "by_reason": dict(reason_counts), "predictions": unsettled_rows},
        "settled.json": {"generated_at": generated, "count": len(settled), "matches": settled_rows},
        "strategies.json": strategy_payload,
        "betfan-upcoming.json": {"generated_at": generated, "count": len(upcoming_events), "events": upcoming_events},
    }
    for filename, payload in payloads.items():
        temp = WEB_DATA / (filename + ".tmp")
        temp.write_text(json.dumps(payload, ensure_ascii=False, indent=2, allow_nan=False, default=str), encoding="utf-8")
        temp.replace(WEB_DATA / filename)
    strategy_stats = strategy_payload.get("stats", {})
    return {
        "total": total,
        "pending": len(pending),
        "settled": len(settled),
        "unsettled": len(unresolved),
        "betfan_upcoming_events": len(upcoming_events),
        "betfan_upcoming_markets": sum(len(e.get("markets") or []) for e in upcoming_events),
        "mto_alerts": len(mto_alerts),
        "strategy_bankrolls": {
            key: value.get("bankroll", 1000)
            for key, value in strategy_stats.items()
        },
        "strategy_pending_bets": sum(
            int(value.get("pending", 0)) for value in strategy_stats.values()
        ),
        "strategy_unlimited_stakes": bool(strategy_payload.get("unlimited_stakes", True)),
    }


def main() -> int:
    database_url = env_required("NEON_DATABASE_URL")
    run_id = None
    with psycopg.connect(database_url, row_factory=dict_row, connect_timeout=30) as conn:
        try:
            ensure_schema(conn)
            with conn.cursor() as cur:
                cur.execute("INSERT INTO prediction_runs(status) VALUES ('running') RETURNING id")
                run_id = cur.fetchone()["id"]
            conn.commit()

            # The workflow refreshes and commits source archives before this job.
            warnings = []
            build_training_tables()
            indexes = {tour: build_player_index(tour) for tour in ("ATP", "WTA")}
            try:
                settled = settle_from_moviodds(conn)
                settlement_error = None
            except Exception as exc:
                settled = {"settled": 0, "error": str(exc)}
                settlement_error = str(exc)
                LOG.warning("MoviOdds results unavailable; settlement deferred: %s", exc)
            try:
                board = http_json("/odds", {"sport": "tennis"})
            except Exception as exc:
                try:
                    mto_alerts = refresh_mto_alerts(conn)
                except Exception as mto_exc:
                    mto_alerts = {}
                    LOG.warning("MTO source unavailable; strategy backfill will not apply MTO exclusions: %s", mto_exc)
                try:
                    betfan_catalog = sync_daily_catalog(conn)
                    betfan = sync_selected_predictions(conn, only_unmapped=True)
                except Exception as betfan_exc:
                    conn.rollback()
                    betfan_catalog = {"error": str(betfan_exc)}
                    betfan = {"error": str(betfan_exc)}
                    LOG.warning("BETFAN catalog/discovery failed; existing snapshots remain available: %s", betfan_exc)
                cleanup = cleanup_expired_predictions(conn)
                strategy = run_strategy_cycle(conn, mto_alerts)
                website = export_website_data(conn, mto_alerts)
                metrics = {"settlement": settled, "strategy": strategy, "cleanup": cleanup, "betfan_catalog": betfan_catalog, "betfan": betfan, "moviodds_error": str(exc), "website": website, "archive_warnings": warnings}
                with conn.cursor() as cur:
                    cur.execute("UPDATE prediction_runs SET status='partial',finished_at=now(),metrics=%s,error=%s WHERE id=%s",
                                (Jsonb(metrics), str(exc)[:4000], run_id))
                conn.commit()
                LOG.error("MoviOdds unavailable; existing data exported but pipeline cannot succeed: %s", exc)
                return 1
            prediction = create_predictions(conn, board, indexes)
            try:
                betfan_catalog = sync_daily_catalog(conn)
                betfan = sync_selected_predictions(conn)
            except Exception as betfan_exc:
                conn.rollback()
                betfan_catalog = {"error": str(betfan_exc)}
                betfan = {"error": str(betfan_exc)}
                LOG.warning("BETFAN catalog/discovery failed; strategy bets requiring new quotes will be skipped: %s", betfan_exc)
            try:
                mto_alerts = refresh_mto_alerts(conn)
            except Exception as exc:
                mto_alerts = {}
                LOG.warning("MTO source unavailable; predictions exported without medical flags: %s", exc)
            cleanup = cleanup_expired_predictions(conn)
            strategy = run_strategy_cycle(conn, mto_alerts)
            website = export_website_data(conn, mto_alerts)
            metrics = {"settlement": settled, "settlement_error": settlement_error, "prediction": prediction, "betfan_catalog": betfan_catalog, "betfan": betfan, "strategy": strategy, "cleanup": cleanup, "mto": {"matched_players": len(mto_alerts)}, "website": website, "archive_warnings": warnings}
            with conn.cursor() as cur:
                cur.execute("UPDATE prediction_runs SET status='succeeded',finished_at=now(),metrics=%s WHERE id=%s", (Jsonb(metrics),run_id))
            conn.commit()
            LOG.info("Pipeline succeeded: %s", json.dumps(metrics, ensure_ascii=False))
            return 0
        except Exception as exc:
            conn.rollback()
            if run_id is not None:
                with conn.cursor() as cur:
                    cur.execute("UPDATE prediction_runs SET status='failed',finished_at=now(),error=%s WHERE id=%s", (str(exc)[:4000],run_id))
                conn.commit()
            LOG.exception("Pipeline failed: %s", exc)
            return 1


if __name__ == "__main__":
    raise SystemExit(main())
