"""Production prediction pipeline: NeonDB fixtures and first odds -> frozen model -> public dashboard."""
from __future__ import annotations

import csv
import json
import logging
import os
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from src.strategy_ledger import export_strategy_data
from src.neon_events import create_predictions_from_neondb
from src.settlement import settle_predictions
from src.user_coupons import settle_user_coupons

ROOT = Path(__file__).resolve().parents[1]
WEB_DATA = Path(os.environ.get("PREDYKTOR_EXPORT_DIR", str(ROOT / "dist" / "data")))
ARCHIVE = ROOT / "archiwum"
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


def resolve_player(index: dict[str, set[str]], name: str) -> str | None:
    candidates = index.get(normalize_name(name), set())
    return next(iter(candidates)) if len(candidates) == 1 else None


def exact_name_token_signature(value: object) -> str | None:
    """Return a sorted, full-token signature; reject initials and one-token names."""
    tokens = normalize_name(value).split()
    if len(tokens) < 2 or any(len(token) < 2 for token in tokens):
        return None
    return " ".join(sorted(tokens))


def build_archive_identity_candidate_indexes(
    index: dict[str, set[str]],
) -> tuple[dict[str, set[str]], dict[str, set[str]]]:
    """Build token-order suggestions without weakening exact identity matching."""
    token_index: dict[str, set[str]] = defaultdict(set)
    id_names: dict[str, set[str]] = defaultdict(set)
    for archive_name, archive_ids in index.items():
        signature = exact_name_token_signature(archive_name)
        for archive_id in archive_ids:
            id_names[archive_id].add(archive_name)
            if signature:
                token_index[signature].add(archive_id)
    return dict(token_index), dict(id_names)


def suggest_archive_identity_candidates(
    name: object,
    index: dict[str, set[str]],
    token_index: dict[str, set[str]],
    id_names: dict[str, set[str]],
) -> tuple[list[dict], str]:
    """Suggest exact or full-token archive IDs for admin review; never auto-approve."""
    candidates = set(index.get(normalize_name(name), set()))
    if not candidates:
        signature = exact_name_token_signature(name)
        if signature:
            candidates.update(token_index.get(signature, set()))

    details = [
        {
            "archive_player_id": archive_id,
            "archive_names": sorted(id_names.get(archive_id, set()))[:5],
        }
        for archive_id in sorted(candidates)
    ]
    if not candidates:
        reason = "no_archive_match"
    elif len(candidates) == 1:
        reason = "unique_candidate_requires_review"
    else:
        reason = "ambiguous_archive_match"
    return details, reason


def build_canonical_archive_player_index_from_rows(
    rows: list[dict],
    indexes: dict[str, dict[str, set[str]]],
) -> dict[str, dict[str, str]]:
    """Resolve canonical registry players to archive IDs conservatively.

    Resolution order:
      1. authoritative provider archive ID;
      2. unique exact normalized confirmed alias;
      3. unique exact full-token match independent of token order.

    Token-order matching preserves every token (including duplicates), rejects
    initials, is tour-scoped, and only resolves a single archive ID. An archive
    ID already owned by another canonical profile is never assigned again.
    Competing alias proposals also fail closed.
    """
    result: dict[str, dict[str, str]] = {}
    archive_id_tours: dict[str, set[str]] = defaultdict(set)
    for index_tour, index in indexes.items():
        for candidates in index.values():
            for archive_id in candidates:
                archive_id_tours[str(archive_id)].add(index_tour)

    profile_tours: dict[str, set[str]] = defaultdict(set)
    for row in rows:
        canonical_id = str(row.get("canonical_player_id") or "").strip()
        model_tour = str(row.get("model_tour") or "").strip().upper()
        archive_provider = str(row.get("archive_provider") or "").strip().lower()
        provider_tour = archive_provider.split(":", 1)[1].upper() if archive_provider.startswith("predyktor_archive:") else ""
        for observed_tour in (model_tour, provider_tour):
            if canonical_id and observed_tour in ("ATP", "WTA"):
                profile_tours[canonical_id].add(observed_tour)

    for tour, index in indexes.items():
        archive_ids = {player_id for candidates in index.values() for player_id in candidates}
        token_index: dict[str, set[str]] = defaultdict(set)
        for archive_name, candidates in index.items():
            signature = exact_name_token_signature(archive_name)
            if signature:
                token_index[signature].update(candidates)

        direct_ids: dict[str, set[str]] = defaultdict(set)
        alias_ids: dict[str, set[str]] = defaultdict(set)
        token_alias_ids: dict[str, set[str]] = defaultdict(set)
        for row in rows:
            canonical_id = str(row.get("canonical_player_id") or "").strip()
            if not canonical_id:
                continue
            model_tour = str(row.get("model_tour") or "").strip().upper()
            archive_id = str(row.get("archive_player_id") or "").strip()
            archive_provider = str(row.get("archive_provider") or "").strip().lower()
            provider_tour = archive_provider.split(":", 1)[1].upper() if archive_provider.startswith("predyktor_archive:") else ""
            effective_tour = model_tour or provider_tour
            if effective_tour and effective_tour != tour:
                continue
            if profile_tours.get(canonical_id) and profile_tours[canonical_id] != {tour}:
                continue

            if not provider_tour and archive_id_tours.get(archive_id, set()) != {tour}:
                # Legacy unscoped IDs are authoritative only when the ID is unique
                # across all archive tours. Otherwise use the event's tour-scoped
                # full-name evidence below, or leave the identity unresolved.
                archive_id = ""
            if archive_id and archive_id in archive_ids:
                direct_ids[canonical_id].add(archive_id)

            for alias in (row.get("normalized_name"), row.get("normalized_alias")):
                key = normalize_name(alias)
                if key:
                    alias_ids[canonical_id].update(index.get(key, set()))
                signature = exact_name_token_signature(alias)
                if signature:
                    token_alias_ids[canonical_id].update(token_index.get(signature, set()))

        # Direct IDs are authoritative, but duplicate ownership is a registry conflict.
        direct_owners: dict[str, set[str]] = defaultdict(set)
        for canonical_id, candidates in direct_ids.items():
            if len(candidates) == 1:
                direct_owners[next(iter(candidates))].add(canonical_id)

        resolved: dict[str, str] = {}
        for canonical_id, candidates in direct_ids.items():
            if len(candidates) == 1:
                archive_id = next(iter(candidates))
                if len(direct_owners[archive_id]) == 1:
                    resolved[canonical_id] = archive_id

        # Propose one alias-based ID per profile, preferring ordered exact matches.
        proposals: dict[str, str] = {}
        for canonical_id in set(alias_ids) | set(token_alias_ids):
            if direct_ids.get(canonical_id):
                continue
            exact_candidates = alias_ids.get(canonical_id, set())
            if len(exact_candidates) == 1:
                proposals[canonical_id] = next(iter(exact_candidates))
                continue
            if exact_candidates:
                continue
            token_candidates = token_alias_ids.get(canonical_id, set())
            if len(token_candidates) == 1:
                proposals[canonical_id] = next(iter(token_candidates))

        proposal_owners: dict[str, set[str]] = defaultdict(set)
        for canonical_id, archive_id in proposals.items():
            proposal_owners[archive_id].add(canonical_id)

        for canonical_id, archive_id in proposals.items():
            # Never duplicate an archive ID already linked to another profile.
            if direct_owners.get(archive_id) and direct_owners[archive_id] != {canonical_id}:
                continue
            # Multiple canonical profiles claiming the same alias candidate are ambiguous.
            if len(proposal_owners[archive_id]) != 1:
                continue
            resolved[canonical_id] = archive_id

        result[tour] = resolved
    return result


def build_canonical_archive_player_index(
    conn,
    indexes: dict[str, dict[str, set[str]]],
) -> dict[str, dict[str, str]]:
    """Build the active-event canonical UUID -> model archive ID bridge from Neon."""
    sql = """
        SELECT DISTINCT
            p.id::text AS canonical_player_id,
            p.normalized_name,
            pi.provider AS archive_provider,
            pi.provider_player_id AS archive_player_id,
            a.normalized_alias,
            active_tours.model_tour
        FROM tennis_players p
        JOIN LATERAL (
            SELECT DISTINCT CASE
                WHEN upper(COALESCE(e.competition_label, '') || ' ' || COALESCE(e.tournament_name, '')) LIKE '%WTA%'
                    THEN 'WTA'
                WHEN upper(COALESCE(e.competition_label, '') || ' ' || COALESCE(e.tournament_name, '')) LIKE '%ATP%'
                  OR upper(COALESCE(e.competition_label, '') || ' ' || COALESCE(e.tournament_name, '')) LIKE '%CHALLENGER%'
                    THEN 'ATP'
                ELSE NULL
            END AS model_tour
            FROM tennis_events e
            WHERE e.scheduled_at > now()
              AND lower(COALESCE(e.status, '')) IN ('scheduled', 'upcoming', 'not_started', 'prematch')
              AND (e.player_a_id = p.id OR e.player_b_id = p.id)
        ) active_tours ON active_tours.model_tour IS NOT NULL
        LEFT JOIN tennis_player_provider_ids pi
          ON pi.player_id = p.id
         AND (pi.provider = 'predyktor_archive' OR pi.provider LIKE 'predyktor_archive:%')
        LEFT JOIN tennis_player_aliases a
          ON a.player_id = p.id
         AND a.status = 'confirmed'
         AND a.alias_type = 'display_name'
         AND COALESCE(a.confidence, 0) >= 0.90
        WHERE p.merged_into_player_id IS NULL
          AND COALESCE(p.metadata->>'provisional_identity', 'false') <> 'true'
          AND (pi.id IS NOT NULL OR a.id IS NOT NULL)
    """
    with conn.cursor() as cur:
        cur.execute(sql)
        rows = cur.fetchall()
    resolved = build_canonical_archive_player_index_from_rows(rows, indexes)

    # Record every active canonical player that the archive bridge could not resolve.
    # Suggestions are deliberately non-authoritative; only an admin decision writes
    # the predyktor_archive provider ID used by the next workflow run.
    token_indexes: dict[str, dict[str, set[str]]] = {}
    id_names_by_tour: dict[str, dict[str, set[str]]] = {}
    for tour, index in indexes.items():
        token_indexes[tour], id_names_by_tour[tour] = build_archive_identity_candidate_indexes(index)

    active_sql = """
        SELECT e.id::text AS event_id, e.competition_label, e.tournament_name,
               e.scheduled_at, p.id::text AS player_id, p.display_name,
               op.display_name AS opponent_name
        FROM tennis_events e
        JOIN LATERAL (VALUES (e.player_a_id, e.player_b_id),
                             (e.player_b_id, e.player_a_id)) pair(player_id, opponent_id) ON TRUE
        JOIN tennis_players p ON p.id=pair.player_id
        JOIN tennis_players op ON op.id=pair.opponent_id
        WHERE e.scheduled_at > now()
          AND lower(COALESCE(e.status, '')) IN ('scheduled','upcoming','not_started','prematch')
        ORDER BY e.scheduled_at
    """
    with conn.cursor() as cur:
        cur.execute(active_sql)
        active_players = cur.fetchall()

    queued = 0
    for player in active_players:
        label = str(player.get("competition_label") or "").upper()
        tour = "WTA" if "WTA" in label else ("CHALLENGER" if "CHALLENGER" in label else "ATP")
        archive_tour = "WTA" if tour == "WTA" else "ATP"
        if player["player_id"] in resolved.get(archive_tour, {}):
            continue
        name = str(player.get("display_name") or "").strip()
        candidate_details, candidate_reason = suggest_archive_identity_candidates(
            name,
            indexes.get(archive_tour, {}),
            token_indexes.get(archive_tour, {}),
            id_names_by_tour.get(archive_tour, {}),
        )
        context = {
            "event_id": player["event_id"],
            "tournament": player.get("tournament_name"),
            "scheduled_at": player["scheduled_at"].isoformat() if player.get("scheduled_at") else None,
            "opponent_name": player.get("opponent_name"),
            "reason": candidate_reason,
        }
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO prediction_archive_identity_reviews
                  (event_id, player_id, tour, observed_name, candidate_archive_ids, source_context)
                VALUES (%s::uuid, %s::uuid, %s, %s, %s, %s)
                ON CONFLICT (event_id, player_id) DO UPDATE
                  SET observed_name=EXCLUDED.observed_name,
                      candidate_archive_ids=EXCLUDED.candidate_archive_ids,
                      source_context=EXCLUDED.source_context,
                      updated_at=now()
                WHERE prediction_archive_identity_reviews.status='pending'
                """,
                (player["event_id"], player["player_id"], tour, name,
                 Jsonb(candidate_details), Jsonb(context)),
            )
            queued += cur.rowcount

    LOG.info("Archive identity review queue: %s active player records refreshed", queued)
    LOG.info(
        "Canonical archive identity bridge: %s",
        {tour: len(players) for tour, players in resolved.items()},
    )
    return resolved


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


def split_sql_statements(script: str) -> list[str]:
    """Split SQL at top-level semicolons without breaking dollar-quoted functions."""
    statements: list[str] = []
    current: list[str] = []
    index = 0
    single_quoted = False
    double_quoted = False
    line_comment = False
    block_depth = 0
    dollar_tag: str | None = None

    while index < len(script):
        if line_comment:
            char = script[index]
            current.append(char)
            index += 1
            if char == "\n":
                line_comment = False
            continue
        if block_depth:
            if script.startswith("/*", index):
                current.append("/*")
                index += 2
                block_depth += 1
            elif script.startswith("*/", index):
                current.append("*/")
                index += 2
                block_depth -= 1
            else:
                current.append(script[index])
                index += 1
            continue
        if dollar_tag:
            if script.startswith(dollar_tag, index):
                current.append(dollar_tag)
                index += len(dollar_tag)
                dollar_tag = None
            else:
                current.append(script[index])
                index += 1
            continue

        char = script[index]
        next_char = script[index + 1] if index + 1 < len(script) else ""
        if single_quoted:
            current.append(char)
            index += 1
            if char == "'" and next_char == "'":
                current.append(next_char)
                index += 1
            elif char == "'":
                single_quoted = False
            continue
        if double_quoted:
            current.append(char)
            index += 1
            if char == '"' and next_char == '"':
                current.append(next_char)
                index += 1
            elif char == '"':
                double_quoted = False
            continue

        if char == "-" and next_char == "-":
            current.append("--")
            index += 2
            line_comment = True
            continue
        if char == "/" and next_char == "*":
            current.append("/*")
            index += 2
            block_depth = 1
            continue
        if char == "'":
            current.append(char)
            index += 1
            single_quoted = True
            continue
        if char == '"':
            current.append(char)
            index += 1
            double_quoted = True
            continue
        if char == "$":
            match = re.match(r"\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$", script[index:])
            if match:
                dollar_tag = match.group(0)
                current.append(dollar_tag)
                index += len(dollar_tag)
                continue
        if char == ";":
            statement = "".join(current).strip()
            if statement:
                statements.append(statement)
            current = []
            index += 1
            continue
        current.append(char)
        index += 1

    tail = "".join(current).strip()
    if tail:
        statements.append(tail)
    return statements


def ensure_schema(conn) -> None:
    schema = ROOT / "db" / "schema.sql"
    if not schema.exists():
        raise RuntimeError("db/schema.sql is missing")
    statements = split_sql_statements(schema.read_text(encoding="utf-8"))
    with conn.cursor() as cur:
        for statement in statements:
            cur.execute(statement)


def create_predictions(conn, indexes: dict[str, dict[str, set[str]]]) -> dict:
    """Create one prediction per canonical NeonDB event using immutable first odds."""
    canonical_archive_ids = build_canonical_archive_player_index(conn, indexes)
    return create_predictions_from_neondb(
        conn,
        indexes,
        classify_match=classify_match,
        resolve_surface=resolve_surface,
        resolve_player=resolve_player,
        canonical_archive_ids=canonical_archive_ids,
        now=utc_now(),
    )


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


def parse_kickoff(value: object) -> datetime | None:
    if isinstance(value, datetime):
        return value
    if value in (None, ""):
        return None
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None


def should_delete_prediction(row: dict, now: datetime | None = None) -> bool:
    """Keep unsettled fixtures for a 14-day official-results backfill and voids for 30 days."""
    kickoff = parse_kickoff(row.get("kickoff_utc"))
    if kickoff is None:
        return False
    current = now or utc_now()
    if current.tzinfo is None:
        current = current.replace(tzinfo=timezone.utc)
    current = current.astimezone(timezone.utc)
    kickoff = kickoff.astimezone(timezone.utc) if kickoff.tzinfo else kickoff.replace(tzinfo=timezone.utc)
    if row.get("status") == "void":
        return kickoff < current - timedelta(days=30)
    return kickoff < current - timedelta(days=14) and not is_regular_completed_prediction(row)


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


def cleanup_expired_predictions(conn) -> dict[str, int]:
    """Retain unresolved fixtures for 14 days and void classifications for 30 days.

    Historical settled predictions remain available; unresolved fixtures expire after 14 days.
    """
    with conn.cursor() as cur:
        cur.execute(
            """SELECT p.id
               FROM predictions p
               WHERE (p.status='void' AND p.kickoff_utc < now() - interval '30 days')
                  OR (
                    p.status <> 'void'
                    AND p.kickoff_utc < now() - interval '14 days'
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
            return {"expired_deleted": 0}

        cur.execute("DELETE FROM predictions WHERE id = ANY(%s)", (expired_ids,))
        deleted = max(0, cur.rowcount)
    conn.commit()
    LOG.info(
        "Prediction cleanup: deleted=%d (unresolved expire after 14d; void after 30d)",
        deleted,
    )
    return {"expired_deleted": deleted}


def brier(rows: list[dict], probability_key: str, outcome_key: str) -> float | None:
    if not rows:
        return None
    return sum((float(r[probability_key]) - float(r[outcome_key])) ** 2 for r in rows) / len(rows)


def summarize(rows: list[dict]) -> dict:
    regular = [r for r in rows if r.get("result_type") == "regular" and r.get("winner_side") in ("A", "B") and is_completed_match_score(r.get("set_score_a"), r.get("set_score_b"), r.get("best_of", 3))]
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
        and is_completed_match_score(r.get("set_score_a"), r.get("set_score_b"), r.get("best_of", 3))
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
    unresolved = [r for r in rows if r["status"] == "unresolved"]
    void_rows = [r for r in rows if r["status"] == "void"]
    unsettled_all = unresolved + void_rows
    for row in rows:
        if row.get("set_score_a") is not None and row.get("set_score_b") is not None:
            row["outcome_a"] = 1.0 if row.get("winner_side") == "A" else 0.0
    stats = summarize(settled)
    match_intelligence = build_match_intelligence(settled)
    reason_counts = Counter(r.get("settlement_reason") or "awaiting_result" for r in unsettled_all)
    def iso(value):
        return value.isoformat() if hasattr(value, "isoformat") else value
    def clean(row):
        item = {key: iso(value) for key, value in row.items() if key not in ("source_payload", "features")}
        source = row.get("source_payload") or {}
        item["odds_bookmaker"] = source.get("odds_bookmaker")
        item["first_odds_observed_at"] = source.get("first_odds_observed_at")
        return item
    unsettled_rows = []
    for row in unsettled_all:
        item = clean(row)
        item["hours_since_kickoff"] = round((utc_now() - row["kickoff_utc"]).total_seconds() / 3600, 1)
        unsettled_rows.append(item)
    # Keep a rolling history of recent predictions in the primary dashboard
    # feed. The frontend needs these rows to render yesterday's completed and
    # unresolved tips even after the live fixture catalogue drops finished events.
    history_cutoff = utc_now() - timedelta(days=14)
    # Keep only the rolling dashboard window plus future fixtures. This makes
    # yesterday's tips available without leaking arbitrarily old unresolved
    # records into the live frontend feed.
    dashboard_rows = [
        row for row in rows
        if row["status"] in ("pending", "unresolved", "settled", "void")
        and row["kickoff_utc"] >= history_cutoff
    ]
    pending_rows = []
    for row in sorted(dashboard_rows, key=lambda x: x["kickoff_utc"], reverse=True):
        item = clean(row)
        if row["status"] == "pending":
            item["mto_a_days_ago"] = mto_by_name.get(normalize_name(row.get("player_a")))
            item["mto_b_days_ago"] = mto_by_name.get(normalize_name(row.get("player_b")))
        pending_rows.append(item)
    settled_rows = [clean(r) for r in sorted(settled, key=lambda x: x["kickoff_utc"], reverse=True)]
    strategy_payload = export_strategy_data(conn, mto_alerts)
    # Canonical fixtures and live bookmaker odds are served directly from
    # NeonDB by predyktor-public-api; prediction exports do not carry a BETFAN feed.
    generated = utc_now().isoformat()
    total = len(rows)
    stats_payload = {
        "generated_at": generated, "total_predictions": total, "pending_count": len(pending),
        "overall": stats["overall"], "by_tour": {k: stats[k] for k in ("ATP", "WTA", "CHALLENGER")},
        "match_intelligence": match_intelligence,
        "unsettled": {"count": len(unsettled_all), "by_reason": dict(reason_counts)},
    }
    payloads = {
        "predictions.json": {"generated_at": generated, "predictions": pending_rows},
        "stats.json": stats_payload,
        "unsettled.json": {"generated_at": generated, "count": len(unsettled_all), "by_reason": dict(reason_counts), "predictions": unsettled_rows},
        "settled.json": {"generated_at": generated, "count": len(settled), "matches": settled_rows},
        "strategies.json": strategy_payload,
    }
    for filename, payload in payloads.items():
        temp = WEB_DATA / (filename + ".tmp")
        temp.write_text(json.dumps(payload, ensure_ascii=False, indent=2, allow_nan=False, default=str), encoding="utf-8")
        temp.replace(WEB_DATA / filename)
    return {
        "total": total,
        "pending": len(pending),
        "settled": len(settled),
        "unsettled": len(unsettled_all),
        "mto_alerts": len(mto_alerts),
        "strategy_picks": sum(len(items) for items in strategy_payload.get("allocations", {}).values()),
    }

def archive_recent_results() -> dict:
    """Refresh yesterday and today into annual ATP/WTA CSVs within the main pipeline."""
    import subprocess
    from zoneinfo import ZoneInfo

    today = datetime.now(ZoneInfo("Europe/Warsaw")).date()
    targets = (today - timedelta(days=1), today)
    output_dir = ROOT / "data" / "archives"
    output_dir.mkdir(parents=True, exist_ok=True)
    results = []
    errors = []

    for match_day in targets:
        commands = (
            ("ATP", [sys.executable, str(ROOT / "scripts" / "archive_atp_results_tdi.py"),
                     "--date", match_day.isoformat(), "--output-dir", str(output_dir), "--include-adjacent"]),
            ("WTA", [sys.executable, str(ROOT / "scripts" / "archive_wta_results_api.py"),
                     "--date", match_day.isoformat(), "--output-dir", str(output_dir)]),
        )
        for tour, command in commands:
            try:
                completed = subprocess.run(command, cwd=ROOT, check=False, capture_output=True,
                                           text=True, timeout=18 * 60)
                if completed.stdout:
                    LOG.info("%s archive %s: %s", tour, match_day, completed.stdout.strip()[-6000:])
                if completed.stderr:
                    LOG.info("%s archive %s diagnostics: %s", tour, match_day, completed.stderr.strip()[-3000:])
                if completed.returncode != 0:
                    detail = (completed.stderr or completed.stdout or "no diagnostic output").strip()
                    errors.append({"tour": tour, "date": match_day.isoformat(),
                                   "return_code": completed.returncode, "error": detail[-3000:]})
                    LOG.warning("%s archive failed for %s (exit %s): %s",
                                tour, match_day, completed.returncode, detail[-1500:])
                else:
                    results.append({"tour": tour, "date": match_day.isoformat(), "status": "succeeded"})
            except Exception as exc:
                errors.append({"tour": tour, "date": match_day.isoformat(), "error": str(exc)})
                LOG.warning("%s archive failed for %s: %s", tour, match_day, exc)

    years = sorted({match_day.year for match_day in targets})
    annual_files = [
        str(output_dir / (tour + "-" + str(year) + ".csv"))
        for year in years for tour in ("atp", "wta")
    ]
    return {"status": "partial" if errors else "succeeded",
            "annual_files": annual_files, "runs": results, "errors": errors}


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

            archive = archive_recent_results()
            build_training_tables()
            indexes = {tour: build_player_index(tour) for tour in ("ATP", "WTA")}
            prediction = create_predictions(conn, indexes)
            conn.commit()

            try:
                settlement = settle_predictions(conn)
            except Exception as exc:
                conn.rollback()
                settlement = {"checked": 0, "settled": 0, "void": 0, "unresolved": 0, "error": str(exc)}
                LOG.warning("Official result settlement failed; prediction generation continues: %s", exc)

            try:
                coupon_settlement = settle_user_coupons(conn)
            except Exception as exc:
                conn.rollback()
                coupon_settlement = {"checked": 0, "settled_legs": 0, "ambiguous": 0, "coupons_updated": 0, "error": str(exc)}
                LOG.warning("User coupon settlement failed; prediction pipeline continues: %s", exc)

            try:
                mto_alerts = refresh_mto_alerts(conn)
            except Exception as exc:
                mto_alerts = {}
                LOG.warning("MTO source unavailable; predictions exported without medical flags: %s", exc)

            cleanup = cleanup_expired_predictions(conn)
            website = export_website_data(conn, mto_alerts)
            metrics = {
                "archive": archive,
                "prediction": prediction,
                "settlement": settlement,
                "coupon_settlement": coupon_settlement,
                "cleanup": cleanup,
                "mto": {"matched_players": len(mto_alerts)},
                "website": website,
            }
            with conn.cursor() as cur:
                run_status = "partial" if (archive.get("errors") or settlement.get("error") or settlement.get("source_errors") or coupon_settlement.get("error") or coupon_settlement.get("source_errors")) else "succeeded"
                cur.execute(
                    "UPDATE prediction_runs SET status=%s,finished_at=now(),metrics=%s WHERE id=%s",
                    (run_status, Jsonb(metrics), run_id),
                )
            conn.commit()
            LOG.info("Pipeline %s: %s", run_status, json.dumps(metrics, ensure_ascii=False))
            return 0
        except Exception as exc:
            conn.rollback()
            if run_id is not None:
                with conn.cursor() as cur:
                    cur.execute(
                        "UPDATE prediction_runs SET status='failed',finished_at=now(),error=%s WHERE id=%s",
                        (str(exc)[:4000], run_id),
                    )
                conn.commit()
            LOG.exception("Pipeline failed: %s", exc)
            return 1


if __name__ == "__main__":
    raise SystemExit(main())
