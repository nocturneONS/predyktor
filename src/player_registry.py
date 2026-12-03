"""Canonical tennis-player identity registry shared by all data providers.

The registry deliberately has no tour, competition-level, or gender attribute.
Those describe an event/competition context, not a person's identity.
"""
from __future__ import annotations

import re
import unicodedata
from typing import Any

from psycopg.types.json import Jsonb


def normalize_player_name(value: object) -> str:
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).casefold()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", text).split())


def _participant_fields(participant: Any) -> tuple[str, str | None, str | None]:
    if isinstance(participant, str):
        return participant.strip(), None, None
    if not isinstance(participant, dict):
        return "", None, None
    name = str(
        participant.get("participantName") or participant.get("name")
        or participant.get("displayName") or participant.get("title") or ""
    ).strip()
    raw_id = (
        participant.get("participantId") or participant.get("playerId")
        or participant.get("competitorId") or participant.get("id")
    )
    player_id = str(raw_id).strip() if raw_id is not None and str(raw_id).strip() else None
    slug = participant.get("slug") or participant.get("seoName") or participant.get("urlSlug")
    return name, player_id, str(slug).strip() if slug else None


def _initial_surname_key(value: str) -> tuple[str, str] | None:
    parts = normalize_player_name(value).split()
    if len(parts) != 2:
        return None
    # Provider formats include both "C. Gauff" and "Gauff C.".
    if len(parts[0]) == 1:
        return parts[0], parts[1]
    if len(parts[1]) == 1:
        return parts[1], parts[0]
    return None


def _initial_surname_candidates(cur, name: str) -> list[str]:
    key = _initial_surname_key(name)
    if not key:
        return []
    initial, surname = key
    cur.execute(
        """SELECT id, normalized_name FROM tennis_players
           WHERE split_part(normalized_name, ' ',
                 array_length(string_to_array(normalized_name, ' '), 1))=%s""",
        (surname,),
    )
    candidates = []
    for row in cur.fetchall():
        parts = str(row["normalized_name"] or "").split()
        if len(parts) >= 2 and parts[0][:1] == initial:
            candidates.append(str(row["id"]))
    return sorted(set(candidates))


def upsert_player(
    cur,
    name: str,
    *,
    provider: str,
    provider_player_id: str | None = None,
    provider_name: str | None = None,
    provider_slug: str | None = None,
    source_url: str | None = None,
    metadata: dict | None = None,
) -> str | None:
    """Resolve/create one canonical player and attach this provider's identity.

    Exact normalized names may reuse a single existing identity. Ambiguous names
    are never merged: a separate provisional player is created and a review row
    records the possible matches.
    """
    display_name = str(name or "").strip()
    normalized = normalize_player_name(display_name)
    provider = str(provider or "").strip().lower()
    if not display_name or not normalized or not provider:
        return None

    existing_id = None
    if provider_player_id:
        cur.execute(
            """SELECT player_id FROM tennis_player_provider_ids
               WHERE provider=%s AND provider_player_id=%s""",
            (provider, str(provider_player_id)),
        )
        row = cur.fetchone()
        if row:
            existing_id = str(row["player_id"])

    candidates: list[str] = []
    if existing_id:
        player_id = existing_id
    else:
        cur.execute(
            """SELECT DISTINCT player_id FROM tennis_player_aliases
               WHERE normalized_alias=%s AND status='confirmed'""",
            (normalized,),
        )
        candidates = sorted({str(row["player_id"]) for row in cur.fetchall()})
        if len(candidates) == 1:
            player_id = candidates[0]
        elif not candidates:
            initial_candidates = _initial_surname_candidates(cur, display_name)
            if len(initial_candidates) == 1:
                player_id = initial_candidates[0]
            else:
                candidates = initial_candidates
                cur.execute(
                """INSERT INTO tennis_players(display_name, normalized_name, metadata)
                   VALUES (%s,%s,%s) RETURNING id""",
                (display_name, normalized, Jsonb({})),
            )
                player_id = str(cur.fetchone()["id"])
                if len(candidates) > 1:
                cur.execute(
                    """INSERT INTO tennis_player_identity_review
                       (observed_name, normalized_name, provider, provider_player_id,
                        candidate_player_ids, source_context)
                       VALUES (%s,%s,%s,%s,%s,%s)""",
                    (display_name, normalized, provider, provider_player_id,
                     Jsonb(candidates), Jsonb(metadata or {})),
                )

    if provider_player_id:
        cur.execute(
            """INSERT INTO tennis_player_provider_ids
               (player_id, provider, provider_player_id, provider_name, provider_slug,
                source_url, metadata, first_seen_at, last_seen_at)
               VALUES (%s,%s,%s,%s,%s,%s,%s,now(),now())
               ON CONFLICT(provider, provider_player_id) DO UPDATE SET
                 last_seen_at=now(),
                 provider_name=COALESCE(EXCLUDED.provider_name,
                                        tennis_player_provider_ids.provider_name),
                 provider_slug=COALESCE(EXCLUDED.provider_slug,
                                        tennis_player_provider_ids.provider_slug),
                 source_url=COALESCE(EXCLUDED.source_url,
                                     tennis_player_provider_ids.source_url),
                 metadata=CASE WHEN EXCLUDED.metadata='{}'::jsonb
                               THEN tennis_player_provider_ids.metadata
                               ELSE EXCLUDED.metadata END
               RETURNING player_id""",
            (player_id, provider, str(provider_player_id), provider_name or display_name,
             provider_slug, source_url, Jsonb(metadata or {})),
        )
        # In a concurrent first-seen race, preserve the identity already attached
        # to the provider ID rather than reassigning it to a second player.
        linked = cur.fetchone()
        if linked:
            player_id = str(linked["player_id"])

    cur.execute(
        """INSERT INTO tennis_player_aliases
           (player_id, alias, normalized_alias, provider, alias_type, confidence, status)
           VALUES (%s,%s,%s,%s,'display_name',%s,'confirmed')
           ON CONFLICT(player_id, provider, normalized_alias, alias_type) DO NOTHING""",
        (player_id, display_name, normalized, provider, 0.99 if existing_id else 0.95),
    )
    if provider_slug:
        slug_norm = normalize_player_name(provider_slug.replace("-", " "))
        if slug_norm:
            cur.execute(
                """INSERT INTO tennis_player_aliases
                   (player_id, alias, normalized_alias, provider, alias_type, confidence, status)
                   VALUES (%s,%s,%s,%s,'slug',0.95,'confirmed')
                   ON CONFLICT(player_id, provider, normalized_alias, alias_type) DO NOTHING""",
                (player_id, provider_slug, slug_norm, provider),
            )
    return player_id


def register_event_players(cur, event: dict, *, provider: str) -> list[str]:
    """Register every participant in a provider event without relying on list order."""
    participants = event.get("participants") or []
    if not isinstance(participants, list):
        return []
    registered: list[str] = []
    for participant in participants:
        name, provider_id, slug = _participant_fields(participant)
        if not name:
            continue
        player_id = upsert_player(
            cur, name, provider=provider, provider_player_id=provider_id,
            provider_name=name, provider_slug=slug,
            metadata=participant if isinstance(participant, dict) else {},
        )
        if player_id:
            registered.append(player_id)
    return registered


def sync_prediction_players(cur) -> int:
    """Seed/update identities already present in active prediction rows.

    player_a_id/player_b_id are legacy canonical source IDs, not tour labels.
    They are retained as provider IDs under a stable internal source namespace.
    """
    cur.execute(
        """SELECT player_a AS name, player_a_id AS player_id FROM predictions
           WHERE player_a IS NOT NULL AND player_a_id IS NOT NULL
           UNION
           SELECT player_b AS name, player_b_id AS player_id FROM predictions
           WHERE player_b IS NOT NULL AND player_b_id IS NOT NULL"""
    )
    rows = cur.fetchall()
    count = 0
    for row in rows:
        if upsert_player(
            cur, row["name"], provider="predyktor_legacy",
            provider_player_id=str(row["player_id"]),
            provider_name=row["name"],
            metadata={"origin": "predictions"},
        ):
            count += 1
    return count


def sync_existing_betfan_catalog_players(cur) -> int:
    """Backfill provider player IDs from already persisted BETFAN event payloads."""
    cur.execute("SELECT raw_payload FROM betfan_catalog_events")
    rows = cur.fetchall()
    count = 0
    for row in rows:
        payload = row.get("raw_payload") or {}
        if isinstance(payload, dict):
            count += len(register_event_players(cur, payload, provider="betfan"))
    return count
