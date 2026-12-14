"""NeonDB-only upcoming tennis fixtures and immutable opening-odds selection."""
from __future__ import annotations

import logging
import re
import unicodedata
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any, Callable

from psycopg.types.json import Jsonb

LOG = logging.getLogger("predyktor.neon_events")
BOOKMAKER_PRIORITY = ("sts", "efortuna", "betclic")
OPEN_STATUSES = {"", "1", "active", "available", "open", "prematch", "true"}


def normalize_name(value: object) -> str:
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).casefold()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", text).split())


def full_name_key(value: object) -> tuple[str, ...] | None:
    """A strict full-name key; initials and one-token names are not identities."""
    tokens = normalize_name(value).split()
    if len(tokens) < 2 or any(len(token) < 2 for token in tokens):
        return None
    return tuple(sorted(tokens))


def is_full_player_name(value: object) -> bool:
    return full_name_key(value) is not None


def classification_league(event: dict) -> str:
    """Combine canonical and provider tournament metadata for reliable tour classification."""
    parts = [
        str(value).strip()
        for value in (event.get("competition_label"), event.get("tournament_name"))
        if value is not None and str(value).strip()
    ]
    hint_keys = (
        "categorySeoName", "tournamentSeoName", "category_name", "categoryName",
        "parentName", "parent_name", "competition_name", "competitionName",
        "tournament_name", "tournamentName", "location", "event_name", "eventName",
        "seoName",
    )

    def add_hints(payload: object) -> None:
        if not isinstance(payload, dict):
            return
        for key in hint_keys:
            value = payload.get(key)
            if isinstance(value, (str, int, float)) and str(value).strip():
                parts.append(str(value).strip())
        for nested_key in ("raw", "raw_payload", "competition", "tournament", "category"):
            nested = payload.get(nested_key)
            if isinstance(nested, dict):
                add_hints(nested)

    add_hints(event.get("event_metadata") or {})
    for provider in (event.get("providers") or {}).values():
        if isinstance(provider, dict):
            add_hints(provider.get("provider_payload") or {})
    # Treat provider category separators uniformly (e.g. WTA_125 -> WTA 125).
    return " ".join(parts).replace("_", " ")

def _is_open(status: object) -> bool:
    return str(status or "").strip().casefold() in OPEN_STATUSES


def _main_winner_market(provider: str, market: dict) -> bool:
    market_type_id = str(market.get("market_type_id") or "").strip().casefold()
    name = normalize_name(market.get("market_name") or market.get("market_type_name"))
    if market.get("approved_market_kind") != "match_winner":
        return False
    if provider == "sts":
        return market_type_id == "259"
    if provider == "efortuna":
        # Exclude the separate conditional market that refunds a 1:2 defeat.
        return market_type_id == "ufo:mtyp:0x-01"
    if provider == "betclic":
        if any(token in name for token in ("1 2", "zwrot jezeli", "dokladny wynik", "set handicap")):
            return False
        return any(token in name for token in ("zwyciezca meczu", "match winner", "winner"))
    return False


def _efortuna_outcome_side(event: dict, provider: dict, outcome: dict) -> str | None:
    raw = outcome.get("raw_payload") or {}
    option_type = str(raw.get("optionTypeId") or "").casefold()
    selection = str(outcome.get("outcome_name") or "").strip()
    if option_type.endswith("-03") or selection == "1":
        participant_type = "HOME"
    elif option_type.endswith("-04") or selection == "2":
        participant_type = "AWAY"
    else:
        return None

    participants = (provider.get("provider_payload") or {}).get("participants") or []
    participant_id = None
    for participant in participants:
        if isinstance(participant, dict) and str(participant.get("type") or "").upper() == participant_type:
            participant_id = str(participant.get("id") or "").strip()
            break
    if not participant_id:
        return None
    if participant_id == str(provider.get("provider_player_a_id") or ""):
        return "A"
    if participant_id == str(provider.get("provider_player_b_id") or ""):
        return "B"
    return None


def _player_side_from_provider_name(
    value: object, event: dict, provider: dict, provider_name: str
) -> str | None:
    """Resolve provider labels conservatively, allowing only exact full-token matches."""
    candidate = full_name_key(value)
    player_a = full_name_key(event.get("player_a"))
    player_b = full_name_key(event.get("player_b"))
    if not candidate:
        return None

    # Most source feeds use first-name/surname while the canonical registry
    # stores surname/first-name. Sorting *all* full tokens handles this exact
    # permutation without fuzzy surname or initial matching.
    candidate_tokens = tuple(sorted(candidate))
    if candidate_tokens == player_a:
        return "A"
    if candidate_tokens == player_b:
        return "B"

    # STS can supply participant objects in its event payload. Prefer those
    # provider-side labels as a cross-check if their complete token sets match.
    if provider_name == "sts":
        payload = provider.get("provider_payload") or {}
        for side, key in (("A", "A"), ("B", "H")):
            participant = (payload.get(key) or {}).get("n")
            participant_key = full_name_key(participant)
            if candidate_tokens == participant_key:
                return side
    return None


def _outcome_side(provider_name: str, event: dict, provider: dict, outcome: dict) -> str | None:
    if provider_name == "efortuna":
        return _efortuna_outcome_side(event, provider, outcome)

    raw = outcome.get("raw_payload") or {}
    candidates = [
        outcome.get("outcome_name"),
        raw.get("longName"),
        raw.get("participantName"),
    ]
    if provider_name == "betclic":
        candidates.append(raw.get("name"))

    sides = {
        side
        for value in candidates
        if (side := _player_side_from_provider_name(value, event, provider, provider_name))
    }
    if len(sides) == 1:
        return next(iter(sides))

    # Some Betclic feeds use numeric labels ("1"/"2") instead of player
    # names. Resolve only the corresponding participant, not both sides.
    if provider_name == "betclic":
        selection = str(outcome.get("outcome_name") or "").strip()
        participant_key = {"1": "home", "2": "away"}.get(selection)
        if participant_key:
            participant_name = (provider.get("provider_payload") or {}).get(participant_key)
            return _player_side_from_provider_name(
                participant_name, event, provider, provider_name
            )
    return None


def _provider_home_side(event: dict, provider_name: str, provider: dict) -> str | None:
    payload = provider.get("provider_payload") or {}
    if provider_name == "efortuna":
        participants = payload.get("participants") or []
        home = next(
            (item for item in participants
             if isinstance(item, dict) and str(item.get("type") or "").upper() == "HOME"),
            None,
        )
        participant_id = str((home or {}).get("id") or "")
        if participant_id and participant_id == str(provider.get("provider_player_a_id") or ""):
            return "A"
        if participant_id and participant_id == str(provider.get("provider_player_b_id") or ""):
            return "B"
        return None

    if provider_name == "sts":
        home_name = (payload.get("H") or {}).get("n")
    else:
        participants = payload.get("participants") or []
        home = next(
            (item for item in participants
             if isinstance(item, dict) and str(item.get("type") or "").upper() == "HOME"),
            None,
        )
        home_name = (home or {}).get("name") if isinstance(home, dict) else None

    return _player_side_from_provider_name(home_name, event, provider, provider_name)


def select_first_odds(event: dict) -> dict | None:
    """Select one complete two-way opening-price pair, never mixing bookmakers."""
    providers = event.get("providers") or {}
    for provider_name in BOOKMAKER_PRIORITY:
        provider = providers.get(provider_name)
        if not provider:
            continue
        valid_markets = []
        for market in provider.get("markets") or []:
            if not _main_winner_market(provider_name, market):
                continue
            outcomes = market.get("outcomes") or []
            if len(outcomes) != 2:
                continue
            mapped: dict[str, dict] = {}
            valid = True
            for outcome in outcomes:
                if outcome.get("approved_selection") is not True:
                    valid = False
                    break
                if not _is_open(outcome.get("display_status")):
                    valid = False
                    break
                try:
                    opening = float(outcome.get("first_odds"))
                except (TypeError, ValueError):
                    valid = False
                    break
                if opening <= 1:
                    valid = False
                    break
                side = _outcome_side(provider_name, event, provider, outcome)
                if side not in ("A", "B") or side in mapped:
                    valid = False
                    break
                mapped[side] = outcome
            if valid and set(mapped) == {"A", "B"}:
                valid_markets.append((market, mapped))

        # More than one eligible main market is ambiguous; try the next bookmaker.
        if len(valid_markets) != 1:
            continue

        market, mapped = valid_markets[0]
        first_stamps = [
            value.get("first_observed_at")
            for value in mapped.values()
            if value.get("first_observed_at") is not None
        ]
        if len(first_stamps) != 2:
            continue
        observed_at = max(first_stamps)
        provider_home_side = _provider_home_side(event, provider_name, provider)
        provider_home_name = (
            event.get("player_a") if provider_home_side == "A"
            else event.get("player_b") if provider_home_side == "B"
            else None
        )
        return {
            "bookmaker": provider_name,
            "provider_home_side": provider_home_side,
            "provider_home_player_name": provider_home_name,
            "provider_link_id": provider.get("provider_link_id"),
            "provider_event_id": provider.get("provider_event_id"),
            "market_id": market.get("market_id"),
            "outcome_id_a": mapped["A"].get("outcome_id"),
            "outcome_id_b": mapped["B"].get("outcome_id"),
            "odds_a": float(mapped["A"]["first_odds"]),
            "odds_b": float(mapped["B"]["first_odds"]),
            "first_odds_observed_at": observed_at,
        }
    return None


def load_upcoming_events(conn) -> list[dict]:
    """Read every scheduled canonical event and its approved winner markets from NeonDB."""
    sql = """
        SELECT
            e.id::text AS canonical_event_id,
            e.scheduled_at AS kickoff_utc,
            e.tournament_name,
            e.competition_label,
            e.surface,
            e.round_name,
            e.status AS event_status,
            e.metadata AS event_metadata,
            pa.id::text AS canonical_player_a_id,
            pa.display_name AS player_a,
            pb.id::text AS canonical_player_b_id,
            pb.display_name AS player_b,
            pi.provider,
            pi.id AS provider_link_id,
            pi.provider_event_id,
            pi.raw_payload AS provider_payload,
            ppa.provider_player_id AS provider_player_a_id,
            ppb.provider_player_id AS provider_player_b_id,
            m.id AS market_id,
            m.market_type_id,
            m.market_name,
            m.market_type_name,
            m.approved_market_kind,
            COALESCE(
                jsonb_agg(
                    jsonb_build_object(
                        'outcome_id', o.id,
                        'provider_outcome_id', o.provider_outcome_id,
                        'outcome_name', o.outcome_name,
                        'current_odds', o.odds,
                        'display_status', o.display_status,
                        'approved_selection', o.approved_selection,
                        'raw_payload', o.raw_payload,
                        'first_odds', first_price.odds,
                        'first_observed_at', first_price.observed_at
                    ) ORDER BY o.id
                ) FILTER (WHERE o.id IS NOT NULL),
                '[]'::jsonb
            ) AS outcomes
        FROM tennis_events e
        JOIN tennis_players pa ON pa.id = e.player_a_id
        JOIN tennis_players pb ON pb.id = e.player_b_id
        LEFT JOIN tennis_event_provider_ids pi
          ON pi.event_id = e.id AND pi.provider = ANY(%s)
        LEFT JOIN LATERAL (
            SELECT provider_player_id
            FROM tennis_player_provider_ids
            WHERE player_id = e.player_a_id AND provider = pi.provider
            ORDER BY id LIMIT 1
        ) ppa ON TRUE
        LEFT JOIN LATERAL (
            SELECT provider_player_id
            FROM tennis_player_provider_ids
            WHERE player_id = e.player_b_id AND provider = pi.provider
            ORDER BY id LIMIT 1
        ) ppb ON TRUE
        LEFT JOIN tennis_event_markets m
          ON m.event_provider_id = pi.id AND m.approved_market_kind = 'match_winner'
        LEFT JOIN tennis_event_outcomes o ON o.market_id = m.id
        LEFT JOIN LATERAL (
            SELECT h.odds, h.observed_at
            FROM tennis_event_odds_history h
            WHERE h.outcome_id = o.id
            ORDER BY h.observed_at ASC, h.id ASC
            LIMIT 1
        ) first_price ON TRUE
        WHERE e.scheduled_at > now()
          AND lower(COALESCE(e.status, '')) IN ('scheduled', 'upcoming', 'not_started', 'prematch')
        GROUP BY
            e.id, pa.id, pb.id, pi.id, ppa.provider_player_id, ppb.provider_player_id,
            m.id
        ORDER BY e.scheduled_at, e.id, pi.provider, m.id
    """
    with conn.cursor() as cur:
        cur.execute(sql, (list(BOOKMAKER_PRIORITY),))
        rows = cur.fetchall()

    events: dict[str, dict] = {}
    for row in rows:
        event_id = str(row["canonical_event_id"])
        event = events.setdefault(event_id, {
            "canonical_event_id": event_id,
            "kickoff_utc": row["kickoff_utc"],
            "tournament_name": row.get("tournament_name"),
            "competition_label": row.get("competition_label"),
            "surface": row.get("surface"),
            "round_name": row.get("round_name"),
            "event_status": row.get("event_status"),
            "event_metadata": row.get("event_metadata") or {},
            "canonical_player_a_id": row.get("canonical_player_a_id"),
            "canonical_player_b_id": row.get("canonical_player_b_id"),
            "player_a": row.get("player_a"),
            "player_b": row.get("player_b"),
            "providers": {},
        })
        provider_name = row.get("provider")
        if not provider_name:
            continue
        provider = event["providers"].setdefault(provider_name, {
            "provider_link_id": row.get("provider_link_id"),
            "provider_event_id": row.get("provider_event_id"),
            "provider_payload": row.get("provider_payload") or {},
            "provider_player_a_id": row.get("provider_player_a_id"),
            "provider_player_b_id": row.get("provider_player_b_id"),
            "markets": [],
        })
        if row.get("market_id") is not None:
            provider["markets"].append({
                "market_id": row["market_id"],
                "market_type_id": row.get("market_type_id"),
                "market_name": row.get("market_name"),
                "market_type_name": row.get("market_type_name"),
                "approved_market_kind": row.get("approved_market_kind"),
                "outcomes": row.get("outcomes") or [],
            })
    return list(events.values())


def create_predictions_from_neondb(
    conn,
    indexes: dict[str, dict[str, set[str]]],
    *,
    classify_match: Callable[[dict], tuple[str, str] | None],
    resolve_surface: Callable[[dict, str, str], str | None],
    resolve_player: Callable[[dict[str, set[str]], str], str | None],
    canonical_archive_ids: dict[str, dict[str, str]] | None = None,
    predict_match: Callable[..., dict] | None = None,
    now: datetime | None = None,
) -> dict:
    """Create one immutable prediction per canonical NeonDB event using first odds only."""
    if predict_match is None:
        from src.prediction.engine import predict_match as engine_predict_match
        predict_match = engine_predict_match

    current = now or datetime.now(timezone.utc)
    if current.tzinfo is None:
        current = current.replace(tzinfo=timezone.utc)

    events = load_upcoming_events(conn)
    with conn.cursor() as cur:
        cur.execute(
            """SELECT canonical_event_id::text AS event_id FROM prediction_event_locks
               UNION
               SELECT provider_match_id AS event_id FROM predictions
               WHERE provider='tennis_events'"""
        )
        existing = {str(row["event_id"]) for row in cur.fetchall()}

    counts: dict[str, int] = defaultdict(int)
    archive_resolution_misses: list[dict] = []
    inserted = 0
    for event in events:
        event_id = str(event["canonical_event_id"])
        if event_id in existing:
            counts["already_predicted"] += 1
            continue

        kickoff = event.get("kickoff_utc")
        if isinstance(kickoff, str):
            try:
                kickoff = datetime.fromisoformat(kickoff.replace("Z", "+00:00"))
            except ValueError:
                kickoff = None
        if not kickoff or kickoff <= current:
            counts["invalid_or_started_event"] += 1
            continue
        if not is_full_player_name(event.get("player_a")) or not is_full_player_name(event.get("player_b")):
            counts["abbreviated_or_invalid_player_name"] += 1
            continue

        league = classification_league(event)
        classification = classify_match({
            "league": league,
            "home": event.get("player_a"),
            "away": event.get("player_b"),
        })
        if not classification:
            counts["excluded_competition_or_doubles"] += 1
            continue
        tour, level = classification
        selected = select_first_odds(event)
        if not selected:
            counts["no_complete_first_odds_pair"] += 1
            continue

        player_index_tour = "ATP" if tour == "CHALLENGER" else tour
        canonical_index = (canonical_archive_ids or {}).get(player_index_tour, {})
        canonical_a_id = str(event.get("canonical_player_a_id") or "")
        canonical_b_id = str(event.get("canonical_player_b_id") or "")
        player_a_id = canonical_index.get(canonical_a_id) or resolve_player(
            indexes[player_index_tour], event["player_a"]
        )
        player_b_id = canonical_index.get(canonical_b_id) or resolve_player(
            indexes[player_index_tour], event["player_b"]
        )
        if canonical_index.get(canonical_a_id):
            counts["canonical_registry_archive_id_match"] += 1
        if canonical_index.get(canonical_b_id):
            counts["canonical_registry_archive_id_match"] += 1
        if not player_a_id or not player_b_id or player_a_id == player_b_id:
            missing_players = []
            if not player_a_id:
                missing_players.append({
                    "canonical_player_id": canonical_a_id or None,
                    "name": event.get("player_a"),
                })
            if not player_b_id:
                missing_players.append({
                    "canonical_player_id": canonical_b_id or None,
                    "name": event.get("player_b"),
                })
            if player_a_id and player_b_id and player_a_id == player_b_id:
                missing_players.extend([
                    {"canonical_player_id": canonical_a_id or None, "name": event.get("player_a")},
                    {"canonical_player_id": canonical_b_id or None, "name": event.get("player_b")},
                ])
            archive_resolution_misses.append({
                "event_id": event_id,
                "tour": tour,
                "players": missing_players,
            })
            counts["full_name_not_found_exactly_in_archive"] += 1
            continue

        surface = resolve_surface(
            {"surface": event.get("surface")},
            tour,
            str(event.get("tournament_name") or league),
        )
        tournament_label = (str(event.get("tournament_name") or "") + " " + league).casefold()
        best_of = 5 if tour == "ATP" and any(
            name in tournament_label
            for name in ("australian open", "roland garros", "wimbledon", "us open", "next gen")
        ) else 3

        observed_at = selected["first_odds_observed_at"]
        if isinstance(observed_at, str):
            observed_at = datetime.fromisoformat(observed_at.replace("Z", "+00:00"))
        with conn.cursor() as cur:
            cur.execute(
                """INSERT INTO prediction_event_locks (
                       canonical_event_id,odds_bookmaker,first_odds_market_id,
                       outcome_id_a,outcome_id_b,first_odds_a,first_odds_b,first_odds_observed_at
                   ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)
                   ON CONFLICT(canonical_event_id) DO NOTHING
                   RETURNING canonical_event_id""",
                (
                    event_id, selected["bookmaker"], selected["market_id"],
                    selected["outcome_id_a"], selected["outcome_id_b"],
                    selected["odds_a"], selected["odds_b"], observed_at,
                ),
            )
            lock_acquired = cur.fetchone() is not None
        if not lock_acquired:
            conn.commit()
            existing.add(event_id)
            counts["already_predicted"] += 1
            continue

        try:
            result = predict_match(
                tour="ATP" if tour == "CHALLENGER" else tour,
                player_a_id=player_a_id,
                player_b_id=player_b_id,
                player_a=event["player_a"],
                player_b=event["player_b"],
                surface=surface,
                level=level,
                match_date=kickoff.date().isoformat(),
                odds_a=selected["odds_a"],
                odds_b=selected["odds_b"],
                best_of=best_of,
                round_name=str(event.get("round_name") or ""),
                indoor=str((event.get("event_metadata") or {}).get("indoor") or ""),
            )
        except Exception as exc:
            conn.rollback()
            counts["prediction_error"] += 1
            LOG.exception("Prediction failed for canonical event %s: %s", event_id, exc)
            continue

        # predict_match sorts archive IDs into its stable A/B orientation. Keep
        # opening outcome IDs aligned to that exact orientation for current-odds reads.
        selected_outcome_ids = {
            "A": selected["outcome_id_a"],
            "B": selected["outcome_id_b"],
        }
        if str(result["player_a_id"]) != str(player_a_id):
            selected_outcome_ids = {
                "A": selected["outcome_id_b"],
                "B": selected["outcome_id_a"],
            }

        analysis = result.get("market_analysis") or {}
        model_fav = "A" if result["model_probability_a"] >= result["model_probability_b"] else "B"
        market_fav = analysis.get("market_favorite_side") or (
            "A" if result["market_probability_a"] >= result["market_probability_b"] else "B"
        )
        observed_at = selected["first_odds_observed_at"]
        source_payload = {
            "canonical_event_id": event_id,
            "odds_bookmaker": selected["bookmaker"],
            "provider_link_id": selected["provider_link_id"],
            "provider_event_id": selected["provider_event_id"],
            "first_odds_market_id": selected["market_id"],
            "outcome_id_a": selected_outcome_ids["A"],
            "outcome_id_b": selected_outcome_ids["B"],
            "first_odds_a": result["odds_a"],
            "first_odds_b": result["odds_b"],
            "first_odds_observed_at": observed_at.isoformat() if hasattr(observed_at, "isoformat") else str(observed_at),
            "provider_home_player_name": selected.get("provider_home_player_name"),
        }
        with conn.cursor() as cur:
            cur.execute(
                """INSERT INTO predictions (
                    provider,provider_match_id,tour,competition_level,league,tourney_name,kickoff_utc,
                    player_a,player_b,player_a_id,player_b_id,surface,round,best_of,odds_a,odds_b,
                    model_probability_a,model_probability_b,market_probability_a,market_probability_b,
                    edge_a,edge_b,model_favorite_side,market_favorite_side,market_analysis,features,source_payload
                ) VALUES (
                    'tennis_events',%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s
                ) ON CONFLICT(provider,provider_match_id) DO NOTHING RETURNING id""",
                (
                    event_id, tour, level, league, event.get("tournament_name") or league, kickoff,
                    result["player_a"], result["player_b"], result["player_a_id"], result["player_b_id"],
                    surface, event.get("round_name"), best_of, result["odds_a"], result["odds_b"],
                    result["model_probability_a"], result["model_probability_b"],
                    result["market_probability_a"], result["market_probability_b"],
                    result["edge_a"], result["edge_b"], model_fav, market_fav,
                    Jsonb(result.get("market_analysis") or {}), Jsonb(result.get("features") or {}),
                    Jsonb(source_payload),
                ),
            )
            prediction_row = cur.fetchone()
            if prediction_row:
                cur.execute(
                    "UPDATE prediction_event_locks SET prediction_id=%s WHERE canonical_event_id=%s",
                    (prediction_row["id"], event_id),
                )
                inserted += 1
                existing.add(event_id)
                counts["analyzed"] += 1
            else:
                conn.rollback()
                counts["duplicate_race"] += 1
                existing.add(event_id)
                continue
        conn.commit()

    counts["upcoming_events"] = len(events)
    counts["inserted"] = inserted
    counts["already_predicted"] += 0
    LOG.info("NeonDB prediction ingestion: %s", dict(counts))
    return {
        "upcoming_events": len(events),
        "inserted": inserted,
        "counts": dict(counts),
        "archive_resolution_misses": archive_resolution_misses,
    }

# Production smoke-run marker: prediction INSERT parameter count verified.
