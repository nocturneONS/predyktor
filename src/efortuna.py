"""eFortuna prematch adapter using the public web offer API.

Provider IDs are stored as opaque strings. The adapter does not assume that
fixture, tournament, player, market, or outcome IDs overlap with other sources.
"""
from __future__ import annotations

import json
import logging
import re
import time
import unicodedata
from datetime import datetime, timezone
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request, urlopen

from psycopg.types.json import Jsonb

from src.player_registry import register_event_players

LOG = logging.getLogger("predyktor.efortuna")
BASE = "https://api.efortuna.pl"
SPORT_ID = "ufo:sprt:0x"
USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130 Safari/537.36"

_EVENT_IGNORED_TOURNAMENT_TOKENS = {
    "atp", "wta", "itf", "challenger", "chall", "tour", "tennis", "men",
    "women", "singles", "singiel", "court", "hard", "clay", "grass",
    "indoor", "outdoor", "twarde", "ziemne", "trawiaste", "live", "watch",
}


def _normalize_event_text(value: object) -> str:
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).casefold()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", text).split())


def _tournament_tokens(value: object) -> set[str]:
    normalized = _normalize_event_text(value)
    normalized = re.sub(r"\bfrench open\b", "roland garros", normalized)
    return {
        token for token in normalized.split()
        if len(token) > 1 and token not in _EVENT_IGNORED_TOURNAMENT_TOKENS
    }


def _tournament_compatible(left: object, right: object) -> bool:
    a, b = _tournament_tokens(left), _tournament_tokens(right)
    if not a or not b:
        return False
    overlap = len(a & b)
    return overlap > 0 and overlap / max(len(a), len(b)) >= 0.5


def _category_family(value: object) -> str | None:
    normalized = _normalize_event_text(value)
    if "wta" in normalized:
        return "wta_125" if "125" in normalized else "wta"
    if "challenger" in normalized or "chall" in normalized:
        return "challenger"
    if "itf" in normalized:
        return "itf"
    if "atp" in normalized:
        return "atp"
    return None



def _request_json(path: str, *, timeout: float = 15.0, retries: int = 1):
    request = Request(BASE + path, headers={
        "Accept": "application/json",
        "User-Agent": USER_AGENT,
        "Origin": "https://www.efortuna.pl",
        "Referer": "https://www.efortuna.pl/",
    })
    for attempt in range(retries + 1):
        try:
            with urlopen(request, timeout=timeout) as response:
                payload = json.loads(response.read().decode("utf-8"))
            return payload
        except HTTPError as exc:
            detail = exc.read(500).decode("utf-8", "replace")
            raise RuntimeError(f"eFortuna HTTP {exc.code} for {path}: {detail}") from exc
        except (URLError, TimeoutError, OSError) as exc:
            if attempt >= retries:
                raise RuntimeError(f"eFortuna request failed for {path}: {exc}") from exc
            time.sleep(1.0)
    raise RuntimeError(f"eFortuna request failed for {path}")


def resolve_seo_id(entity: str, slug: str) -> str:
    allowed = {"sport", "category", "tournament", "fixture"}
    if entity not in allowed:
        raise ValueError(f"Unsupported eFortuna SEO entity: {entity}")
    payload = _request_json(
        f"/offer/seo/api/v1_0/{entity}/{quote(slug, safe='')}/id"
    )
    if isinstance(payload, dict):
        value = payload.get("id") or payload.get("entityId") or payload.get("value")
    else:
        value = payload
    if not isinstance(value, str) or not value.startswith("ufo:"):
        raise RuntimeError(f"Unexpected eFortuna SEO ID response for {entity}/{slug}: {payload!r}")
    return value


def fetch_fixture(fixture_id: str) -> dict:
    payload = _request_json(
        f"/offer/structure/api/v1_0/fixture/{quote(str(fixture_id), safe=':')}"
    )
    if not isinstance(payload, dict) or not payload.get("id"):
        raise RuntimeError(f"Invalid eFortuna fixture response for {fixture_id}")
    return payload


def fetch_fixture_by_slug(slug: str) -> dict:
    return fetch_fixture(resolve_seo_id("fixture", slug))


def fetch_markets(fixture_id: str) -> list[dict]:
    payload = _request_json(
        f"/offer/markets/api/v1_0/fixture/{quote(str(fixture_id), safe=':')}/markets"
    )
    if isinstance(payload, list):
        return [row for row in payload if isinstance(row, dict)]
    if isinstance(payload, dict):
        for key in ("markets", "items", "data"):
            value = payload.get(key)
            if isinstance(value, list):
                return [row for row in value if isinstance(row, dict)]
    raise RuntimeError(f"Unexpected eFortuna markets response for {fixture_id}")


def fetch_tournaments(time_filter: str = "today") -> dict:
    allowed = {"today", "tomorrow", "tomorrow_1", "tomorrow_2", "all", "live", "3h", "1h"}
    if time_filter not in allowed:
        raise ValueError(f"Unsupported eFortuna time filter: {time_filter}")
    return _request_json(
        f"/offer/structure/api/v1_0/sport/{quote(SPORT_ID, safe=':')}/tournaments"
        f"?categories=true&timeFilter={quote(time_filter)}"
    )



MATCH_CATEGORY_SLUGS = {"atp", "wta", "wta-125-x", "atp-challenger"}


def fetch_tournament_matches(tournament_id: str, time_filter: str = "today") -> dict:
    """Fetch the fixture list for one tournament and one supported date filter."""
    allowed = {"today", "tomorrow"}
    if time_filter not in allowed:
        raise ValueError(f"Unsupported eFortuna match time filter: {time_filter}")
    payload = _request_json(
        f"/offer/structure/api/v1_0/tournament/{quote(str(tournament_id), safe=':')}/matches"
        f"?timeFilter={quote(time_filter)}"
    )
    if not isinstance(payload, dict) or not isinstance(payload.get("fixtures"), list):
        raise RuntimeError(
            f"Unexpected eFortuna tournament matches response for {tournament_id}/{time_filter}"
        )
    return payload


def discover_fixtures(
    time_filters: tuple[str, ...] = ("today", "tomorrow"),
    category_slugs: set[str] | None = None,
) -> dict:
    """Discover active prematch singles fixtures from the requested tennis categories.

    The catalogue is fetched separately for each date filter. Each tournament's
    matches endpoint is then queried using the same filter. Provider fixture IDs
    are deduplicated across filters before any market requests are made.
    """
    categories = category_slugs or MATCH_CATEGORY_SLUGS
    discovered: dict[str, dict] = {}
    stats = {
        "catalogues": 0,
        "tournaments_seen": 0,
        "tournaments_queried": 0,
        "tournaments_without_match_feature": 0,
        "doubles_tournaments_skipped": 0,
        "fixtures_seen": 0,
        "fixtures_skipped": 0,
    }

    for time_filter in time_filters:
        if time_filter not in {"today", "tomorrow"}:
            raise ValueError(f"Unsupported eFortuna match time filter: {time_filter}")
        catalogue = fetch_tournaments(time_filter)
        stats["catalogues"] += 1
        tournaments = catalogue.get("tournaments") or []
        for tournament in tournaments:
            if not isinstance(tournament, dict):
                continue
            stats["tournaments_seen"] += 1
            if tournament.get("categorySeoName") not in categories:
                continue
            if "MATCHES" not in (tournament.get("features") or []):
                stats["tournaments_without_match_feature"] += 1
                continue
            if time_filter not in (tournament.get("filters") or []):
                continue
            slug = str(tournament.get("seoName") or "").casefold()
            name = str(tournament.get("name") or "").casefold()
            if "debel" in slug or "doubles" in slug or "debel" in name or "doubles" in name:
                stats["doubles_tournaments_skipped"] += 1
                continue
            tournament_id = tournament.get("id")
            if not tournament_id:
                continue

            stats["tournaments_queried"] += 1
            match_payload = fetch_tournament_matches(str(tournament_id), time_filter)
            for fixture in match_payload.get("fixtures") or []:
                stats["fixtures_seen"] += 1
                if not isinstance(fixture, dict) or not fixture.get("id"):
                    stats["fixtures_skipped"] += 1
                    continue
                participants = fixture.get("participants") or []
                fixture_name = str(fixture.get("name") or "")
                if (
                    fixture.get("kind") != "PREMATCH"
                    or fixture.get("status") != "ACTIVE"
                    or fixture.get("hasMarkets") is not True
                    or len(participants) != 2
                    or "/" in fixture_name
                ):
                    stats["fixtures_skipped"] += 1
                    continue
                discovered.setdefault(str(fixture["id"]), fixture)

    return {"fixtures": list(discovered.values()), "stats": stats}


def _start_datetime(value) -> datetime | None:
    if value is None:
        return None
    try:
        stamp = float(value)
        if abs(stamp) > 10_000_000_000:
            stamp /= 1000
        return datetime.fromtimestamp(stamp, tz=timezone.utc)
    except (TypeError, ValueError, OSError, OverflowError):
        return None


def _market_odds(value):
    if value is None:
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def sync_fixture(
    conn, fixture: dict, markets: list[dict], *,
    source_url: str | None = None, commit: bool = True,
) -> dict:
    """Persist a single eFortuna fixture and all returned prematch markets.

    Event matching follows the shared resolver contract: both canonical
    players, a start time within 35 minutes, compatible tournament/category
    context, and exactly one candidate. Ambiguous matches fail closed.
    """
    participants = fixture.get("participants") or []
    if not isinstance(participants, list) or len(participants) != 2:
        raise ValueError("Only two-participant singles fixtures are supported")
    if any(not isinstance(p, dict) for p in participants):
        raise ValueError("eFortuna fixture participants must be objects")

    start = _start_datetime(fixture.get("startDatetime"))
    if start is None:
        raise ValueError("eFortuna fixture has no valid startDatetime")

    participant_names = [
        str(participant.get("participantName") or participant.get("name")
            or participant.get("displayName") or participant.get("title") or "").strip()
        for participant in participants
    ]
    fixture_identity_context = {
        "provider_event_id": str(fixture.get("id") or ""),
        "participant_a_name": participant_names[0],
        "participant_b_name": participant_names[1],
        "scheduled_at": start.isoformat(),
        "tournament_name": fixture.get("tournamentSeoName"),
        "competition_label": fixture.get("categorySeoName"),
        "fixture_name": fixture.get("name"),
    }
    with conn.cursor() as cur:
        player_ids = register_event_players(
            cur, fixture, provider="efortuna",
            source_context=fixture_identity_context,
        )
        unresolved_names = [
            participant_names[index] or f"Participant {index + 1}"
            for index, player_id in enumerate(player_ids)
            if not player_id
        ]
        if len(player_ids) != 2 or unresolved_names:
            if commit:
                conn.commit()
            return {
                "provider": "efortuna",
                "provider_event_id": str(fixture.get("id") or ""),
                "event_id": None,
                "status": "unresolved_player_identity",
                "unresolved_players": unresolved_names,
                "markets_saved": 0,
                "outcomes_saved": 0,
                "odds_changed": 0,
            }
        if player_ids[0] == player_ids[1]:
            raise ValueError("eFortuna fixture resolves to the same canonical player twice")
        player_a, player_b = sorted(player_ids)

        # Match resolver lock: all provider workers serialize event resolution
        # for either known player, regardless of which bookmaker runs first.
        for player_id in sorted((player_a, player_b)):
            cur.execute(
                "SELECT pg_advisory_xact_lock(hashtext(%s), hashtext(%s))",
                ("canonical-event-resolution", player_id),
            )

        cur.execute(
            """SELECT p.event_id,e.player_a_id,e.player_b_id
               FROM tennis_event_provider_ids p
               JOIN tennis_events e ON e.id=p.event_id
               WHERE p.provider='efortuna' AND p.provider_event_id=%s""",
            (str(fixture["id"]),),
        )
        existing_provider_event = cur.fetchone()
        if existing_provider_event:
            linked_pair = {
                str(existing_provider_event["player_a_id"]),
                str(existing_provider_event["player_b_id"]),
            }
            if linked_pair != {player_a, player_b}:
                raise ValueError(
                    "eFortuna provider fixture ID is already linked to a different canonical player pair"
                )
            event_id = str(existing_provider_event["event_id"])
        else:
            cur.execute(
                """SELECT id,player_a_id,player_b_id,scheduled_at,
                          tournament_name,competition_label
                   FROM tennis_events
                   WHERE ((player_a_id=%s AND player_b_id=%s)
                       OR (player_a_id=%s AND player_b_id=%s))
                     AND scheduled_at BETWEEN %s::timestamptz - interval '35 minutes'
                                           AND %s::timestamptz + interval '35 minutes'
                   ORDER BY abs(extract(epoch FROM (scheduled_at - %s::timestamptz)))""",
                (player_a, player_b, player_b, player_a, start, start, start),
            )
            rows = cur.fetchall()
            viable = []
            for row in rows:
                existing_tournament = row.get("tournament_name")
                incoming_category = _category_family(fixture.get("categorySeoName"))
                existing_category = _category_family(row.get("competition_label"))
                if incoming_category and existing_category and incoming_category != existing_category:
                    continue
                viable.append(row)

            if len(viable) > 1:
                tournament_matches = [
                    row for row in viable
                    if fixture.get("tournamentSeoName") and row.get("tournament_name")
                    and _tournament_compatible(fixture.get("tournamentSeoName"), row.get("tournament_name"))
                ]
                if tournament_matches:
                    viable = tournament_matches

            if len(viable) > 1:
                raise ValueError(
                    "Ambiguous eFortuna canonical event match: multiple events share player pair, time and tournament context"
                )
            if len(viable) == 1:
                event_id = str(viable[0]["id"])
            else:
                cur.execute(
                    """INSERT INTO tennis_events
                       (player_a_id,player_b_id,scheduled_at,tournament_name,
                        competition_label,status,metadata)
                       VALUES (%s,%s,%s,%s,%s,'scheduled',%s)
                       RETURNING id""",
                    (player_a, player_b, start, fixture.get("tournamentSeoName"),
                     fixture.get("categorySeoName"), Jsonb({
                         "source": "efortuna", "fixture_name": fixture.get("name")
                     })),
                )
                event_id = str(cur.fetchone()["id"])

        cur.execute(
            """INSERT INTO tennis_event_provider_ids
               (event_id,provider,provider_event_id,provider_category_id,
                provider_tournament_id,provider_slug,source_url,mapping_method,
                confidence,is_verified,raw_payload,last_seen_at)
               VALUES (%s,'efortuna',%s,%s,%s,%s,%s,'player_pair_time',1.0,false,%s,now())
               ON CONFLICT(provider,provider_event_id) DO UPDATE SET
                 last_seen_at=now(),provider_category_id=EXCLUDED.provider_category_id,
                 provider_tournament_id=EXCLUDED.provider_tournament_id,
                 provider_slug=EXCLUDED.provider_slug,source_url=EXCLUDED.source_url,
                 raw_payload=EXCLUDED.raw_payload
               RETURNING id""",
            (event_id, str(fixture["id"]), str(fixture.get("categoryId") or ""),
             str(fixture.get("tournamentId") or ""), fixture.get("seoName"),
             source_url, Jsonb(fixture)),
        )
        event_provider_id = int(cur.fetchone()["id"])
        cur.execute(
            """UPDATE tennis_events SET scheduled_at=%s,
                 tournament_name=COALESCE(%s,tournament_name),
                 competition_label=COALESCE(%s,competition_label),updated_at=now()
               WHERE id=%s""",
            (start, fixture.get("tournamentSeoName"), fixture.get("categorySeoName"), event_id),
        )

        markets_saved = outcomes_saved = odds_changed = 0

        # Build one multi-row UPSERT per entity type instead of one network
        # round-trip per market/outcome. Provider IDs are unique within a
        # fixture response; reject malformed duplicates rather than relying
        # on PostgreSQL's "cannot affect row a second time" ON CONFLICT rule.
        market_rows = []
        market_ids_seen = set()
        outcomes_by_market_id = {}
        for market in markets:
            market_id = market.get("id")
            if market_id is None:
                continue
            provider_market_id = str(market_id)
            if provider_market_id in market_ids_seen:
                raise ValueError(
                    f"Duplicate eFortuna market ID in fixture {fixture['id']}: {provider_market_id}"
                )
            market_ids_seen.add(provider_market_id)
            market_rows.append((
                event_provider_id, provider_market_id,
                str(market.get("marketTypeId") or ""), market.get("name"),
                market.get("marketTypeName"), market.get("kind"),
                Jsonb(market.get("specifiers") or {}), Jsonb(market),
            ))
            outcome_rows = []
            outcome_ids_seen = set()
            for outcome in market.get("outcomes") or []:
                outcome_id = outcome.get("id")
                if outcome_id is None:
                    continue
                provider_outcome_id = str(outcome_id)
                if provider_outcome_id in outcome_ids_seen:
                    raise ValueError(
                        f"Duplicate eFortuna outcome ID in market {provider_market_id}: {provider_outcome_id}"
                    )
                outcome_ids_seen.add(provider_outcome_id)
                outcome_rows.append((
                    provider_outcome_id, str(outcome.get("name") or ""),
                    _market_odds(outcome.get("odds")),
                    _market_odds(outcome.get("previousOdds")),
                    outcome.get("displayType"), Jsonb(outcome),
                ))
            outcomes_by_market_id[provider_market_id] = outcome_rows

        market_pk_by_provider_id = {}
        if market_rows:
            values_sql = ", ".join(["(" + ",".join(["%s"] * 8) + ")"] * len(market_rows))
            market_params = [value for row in market_rows for value in row]
            cur.execute(
                f"""INSERT INTO tennis_event_markets
                    (event_provider_id,provider_market_id,market_type_id,market_name,
                     market_type_name,market_kind,specifiers,raw_payload)
                    VALUES {values_sql}
                    ON CONFLICT(event_provider_id,provider_market_id) DO UPDATE SET
                      market_type_id=EXCLUDED.market_type_id,market_name=EXCLUDED.market_name,
                      market_type_name=EXCLUDED.market_type_name,market_kind=EXCLUDED.market_kind,
                      specifiers=EXCLUDED.specifiers,raw_payload=EXCLUDED.raw_payload,updated_at=now()
                    RETURNING provider_market_id,id""",
                market_params,
            )
            market_pk_by_provider_id = {
                str(row["provider_market_id"]): int(row["id"])
                for row in cur.fetchall()
            }
            markets_saved = len(market_rows)

        outcome_records = []
        for provider_market_id, market_outcomes in outcomes_by_market_id.items():
            market_pk = market_pk_by_provider_id.get(provider_market_id)
            if market_pk is None:
                raise RuntimeError(f"Missing persisted market ID for {provider_market_id}")
            for outcome in market_outcomes:
                provider_outcome_id, name, odds, previous_odds, display_status, raw_payload = outcome
                outcome_records.append((
                    market_pk, provider_outcome_id, name, odds, previous_odds,
                    display_status, raw_payload,
                ))

        previous_odds_by_key = {}
        if outcome_records:
            pair_values = ", ".join(["(%s,%s)"] * len(outcome_records))
            pair_params = [
                value
                for market_pk, provider_outcome_id, *_ in outcome_records
                for value in (market_pk, provider_outcome_id)
            ]
            cur.execute(
                f"""SELECT o.market_id,o.provider_outcome_id,o.odds
                    FROM tennis_event_outcomes AS o
                    JOIN (VALUES {pair_values}) AS incoming(market_id,provider_outcome_id)
                      ON incoming.market_id=o.market_id
                     AND incoming.provider_outcome_id=o.provider_outcome_id""",
                pair_params,
            )
            previous_odds_by_key = {
                (int(row["market_id"]), str(row["provider_outcome_id"])): row["odds"]
                for row in cur.fetchall()
            }

            outcome_values = ", ".join(["(" + ",".join(["%s"] * 7) + ")"] * len(outcome_records))
            outcome_params = [value for row in outcome_records for value in row]
            cur.execute(
                f"""INSERT INTO tennis_event_outcomes
                    (market_id,provider_outcome_id,outcome_name,odds,previous_odds,
                     display_status,raw_payload)
                    VALUES {outcome_values}
                    ON CONFLICT(market_id,provider_outcome_id) DO UPDATE SET
                      outcome_name=EXCLUDED.outcome_name,odds=EXCLUDED.odds,
                      previous_odds=EXCLUDED.previous_odds,display_status=EXCLUDED.display_status,
                      raw_payload=EXCLUDED.raw_payload,updated_at=now()
                    RETURNING id,market_id,provider_outcome_id,odds""",
                outcome_params,
            )
            persisted_outcomes = cur.fetchall()
            outcomes_saved = len(persisted_outcomes)

            history_rows = []
            for row in persisted_outcomes:
                odds = _market_odds(row["odds"])
                key = (int(row["market_id"]), str(row["provider_outcome_id"]))
                previous = previous_odds_by_key.get(key)
                if odds is not None and odds > 1 and (
                    key not in previous_odds_by_key or previous is None
                    or float(previous) != odds
                ):
                    history_rows.append((int(row["id"]), odds))
            if history_rows:
                history_values = ", ".join(["(%s,%s)"] * len(history_rows))
                history_params = [value for row in history_rows for value in row]
                cur.execute(
                    f"""INSERT INTO tennis_event_odds_history(outcome_id,odds)
                        VALUES {history_values}""",
                    history_params,
                )
                odds_changed = len(history_rows)
    if commit:
        conn.commit()
    return {
        "provider": "efortuna", "provider_event_id": str(fixture["id"]),
        "event_id": event_id, "markets_saved": markets_saved,
        "outcomes_saved": outcomes_saved, "odds_changed": odds_changed,
    }


def sync_fixture_slug(conn, slug: str, *, source_url: str | None = None) -> dict:
    fixture = fetch_fixture_by_slug(slug)
    markets = fetch_markets(str(fixture["id"]))
    return sync_fixture(conn, fixture, markets, source_url=source_url)
