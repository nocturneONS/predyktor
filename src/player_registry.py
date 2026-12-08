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
    initials = [part for part in parts if len(part) == 1]
    full = [part for part in parts if len(part) > 1]
    if len(initials) != 1 or not full:
        return None
    return initials[0], " ".join(full)


def _full_name_token_signature(value: object) -> tuple[str, ...] | None:
    tokens = normalize_player_name(value).split()
    if len(tokens) < 2 or any(len(token) < 2 for token in tokens):
        return None
    return tuple(sorted(tokens))


def _same_full_name_token_set(left: object, right: object) -> bool:
    left_signature = _full_name_token_signature(left)
    right_signature = _full_name_token_signature(right)
    return bool(left_signature and left_signature == right_signature)


def _name_order_candidates(value: str) -> list[str]:
    parts = normalize_player_name(value).split()
    if not parts:
        return []
    return list(dict.fromkeys(
        " ".join(parts[index:] + parts[:index]) for index in range(len(parts))
    ))


def _player_name_match_score(observed: str, canonical: str) -> int:
    source = normalize_player_name(observed).split()
    target = normalize_player_name(canonical).split()
    full = [part for part in source if len(part) > 1]
    initials = [part for part in source if len(part) == 1]
    if not full or not target:
        return 0
    unmatched = list(target)
    for token in full:
        if token not in unmatched:
            return 0
        unmatched.remove(token)
    for initial in initials:
        match = next((token for token in unmatched if token.startswith(initial)), None)
        if match is None:
            return 0
        unmatched.remove(match)
    return int(len(full) + len(initials) == len(target))

def _initial_surname_candidates(cur, name: str, *, archive_only: bool = False) -> list[str]:
    key = _initial_surname_key(name)
    if not key:
        return []
    initial, surname = key
    full_tokens = surname.split()
    cur.execute(
        """SELECT id, normalized_name FROM tennis_players
           WHERE to_jsonb(tennis_players)->>'merged_into_player_id' IS NULL
             AND ARRAY(
               SELECT token FROM unnest(string_to_array(normalized_name,' ')) AS t(token)
               ORDER BY token
             ) @> %s::text[]
             AND (NOT %s::boolean OR public.tennis_player_has_archive_identity(tennis_players.id))""",
        (full_tokens, archive_only),
    )
    candidates = []
    for row in cur.fetchall():
        parts = str(row["normalized_name"] or "").split()
        remaining = list(parts)
        for token in full_tokens:
            if token in remaining:
                remaining.remove(token)
            else:
                remaining = []
                break
        if remaining and any(token.startswith(initial) for token in remaining):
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
    allow_create: bool | None = None,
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
    archive_source = provider in ("predyktor_archive", "predyktor_archive:ATP", "predyktor_archive:WTA")
    if allow_create is None:
        allow_create = archive_source
    if allow_create and not archive_source:
        raise ValueError("Only historical archive sources may create canonical player profiles")

    # Transaction-scoped lock shared by every token rotation so concurrent
    # providers cannot create "First Last" and "Last First" as separate players.
    name_parts = normalized.split()
    lock_keys = sorted({
        *(" ".join(name_parts[index:] + name_parts[:index]) for index in range(len(name_parts))),
        " ".join(sorted(name_parts)),
    })
    for lock_key in lock_keys:
        cur.execute(
            "SELECT pg_advisory_xact_lock(hashtext(%s), hashtext(%s))",
            ("canonical-player-resolution", lock_key),
        )

    # Continuous exact-full-name reconciliation runs before provider IDs can
    # select one of several duplicate canonical profiles. The database function
    # performs an atomic, audited merge; without its migration we fail closed.
    auto_merged_id = None
    signature = _full_name_token_signature(display_name)
    if signature:
        cur.execute(
            """SELECT p.id
                   FROM tennis_players p
                  WHERE to_jsonb(p)->>'merged_into_player_id' IS NULL
                    AND (%s::boolean OR public.tennis_player_has_archive_identity(p.id))
                    AND ARRAY(
                      SELECT token
                        FROM unnest(string_to_array(p.normalized_name, ' ')) AS t(token)
                       ORDER BY token
                    ) = %s::text[]
                  ORDER BY p.created_at, p.id""",
            (allow_create, list(signature)),
        )
        exact_token_ids = sorted({str(row["id"]) for row in cur.fetchall()})
        if len(exact_token_ids) > 1 and not allow_create:
            cur.execute(
                """INSERT INTO tennis_player_identity_review
                   (observed_name, normalized_name, provider, provider_player_id,
                    candidate_player_ids, source_context)
                   VALUES (%s,%s,%s,%s,%s,%s)""",
                (display_name, normalized, provider, provider_player_id,
                 Jsonb(exact_token_ids), Jsonb({
                     **(metadata or {}),
                     "reason": "ambiguous_archive_backed_full_name_duplicates",
                 })),
            )
            return None
        if len(exact_token_ids) > 1:
            cur.execute(
                "SELECT to_regprocedure('public.merge_exact_name_player_duplicates(uuid[])') IS NOT NULL AS available"
            )
            merge_function = cur.fetchone()
            if not merge_function or not merge_function.get("available"):
                cur.execute(
                    """INSERT INTO tennis_player_identity_review
                       (observed_name, normalized_name, provider, provider_player_id,
                        candidate_player_ids, source_context)
                       VALUES (%s,%s,%s,%s,%s,%s)""",
                    (display_name, normalized, provider, provider_player_id,
                     Jsonb(exact_token_ids), Jsonb({
                         **(metadata or {}),
                         "reason": "exact_full_name_duplicates_waiting_for_merge_guard_migration",
                         "rule": "exact_full_name_token_set_v1",
                     })),
                )
                return None
            cur.execute(
                "SELECT public.merge_exact_name_player_duplicates(%s::uuid[]) AS player_id",
                (exact_token_ids,),
            )
            merged = cur.fetchone()
            if not merged or not merged.get("player_id"):
                cur.execute(
                    """INSERT INTO tennis_player_identity_review
                       (observed_name, normalized_name, provider, provider_player_id,
                        candidate_player_ids, source_context)
                       VALUES (%s,%s,%s,%s,%s,%s)""",
                    (display_name, normalized, provider, provider_player_id,
                     Jsonb(exact_token_ids), Jsonb({
                         **(metadata or {}),
                         "reason": "exact_full_name_merge_preflight_blocked",
                         "rule": "exact_full_name_token_set_v1",
                     })),
                )
                return None
            auto_merged_id = str(merged["player_id"])

    existing_id = None
    stale_existing_id = None
    has_initial_token = any(len(part) == 1 for part in normalized.split())
    if provider_player_id and not has_initial_token:
        cur.execute(
            """SELECT pi.player_id, p.normalized_name,
                      to_jsonb(p)->>'merged_into_player_id' AS merged_into_player_id
               FROM tennis_player_provider_ids pi
               JOIN tennis_players p ON p.id=pi.player_id
               WHERE pi.provider=%s AND pi.provider_player_id=%s
                 AND (%s::boolean OR public.tennis_player_has_archive_identity(p.id))""",
            (provider, str(provider_player_id), allow_create),
        )
        row = cur.fetchone()
        if row:
            linked_id = str(row["player_id"])
            merged_into = row.get("merged_into_player_id")
            if merged_into:
                cur.execute(
                    """SELECT id FROM tennis_players
                       WHERE id=%s::uuid
                         AND to_jsonb(tennis_players)->>'merged_into_player_id' IS NULL""",
                    (str(merged_into),),
                )
                canonical = cur.fetchone()
                if canonical:
                    existing_id = str(canonical["id"])
                    stale_existing_id = linked_id
            else:
                linked_name = str(row["normalized_name"] or "")
                if any(len(part) == 1 for part in linked_name.split()):
                    stale_existing_id = linked_id
                else:
                    existing_id = linked_id

        # Legacy archive IDs were stored without a tour namespace. Reuse one
        # only when the complete token set independently confirms the same
        # player; otherwise ignore it and resolve in the new tour namespace.
        if not existing_id and provider.startswith("predyktor_archive:"):
            cur.execute(
                """SELECT pi.player_id, p.normalized_name
                   FROM tennis_player_provider_ids pi
                   JOIN tennis_players p ON p.id=pi.player_id
                   WHERE pi.provider='predyktor_archive'
                     AND pi.provider_player_id=%s
                     AND to_jsonb(p)->>'merged_into_player_id' IS NULL""",
                (str(provider_player_id),),
            )
            legacy = cur.fetchone()
            if legacy and _same_full_name_token_set(display_name, legacy.get("normalized_name")):
                existing_id = str(legacy["player_id"])

    candidates: list[str] = []
    player_id = existing_id or auto_merged_id
    initial_key = _initial_surname_key(display_name)
    if not player_id and initial_key:
        candidates = _initial_surname_candidates(cur, display_name, archive_only=not allow_create)
        # Initial/surname evidence is candidate generation only. Even a single
        # result is not sufficient to auto-assign a canonical identity.

    if not player_id:
        signature = _full_name_token_signature(display_name)
        if signature:
            cur.execute(
                """SELECT p.id FROM tennis_players p
                   WHERE to_jsonb(p)->>'merged_into_player_id' IS NULL
                     AND (%s::boolean OR public.tennis_player_has_archive_identity(p.id))
                     AND ARRAY(
                       SELECT token FROM unnest(string_to_array(p.normalized_name,' ')) AS t(token)
                       ORDER BY token
                     ) = %s::text[]
                   UNION
                   SELECT a.player_id AS id
                   FROM tennis_player_aliases a
                   JOIN tennis_players p ON p.id=a.player_id
                   WHERE to_jsonb(p)->>'merged_into_player_id' IS NULL
                     AND (%s::boolean OR public.tennis_player_has_archive_identity(p.id))
                     AND a.status='confirmed'
                     AND ARRAY(
                       SELECT token FROM unnest(string_to_array(a.normalized_alias,' ')) AS t(token)
                       ORDER BY token
                     ) = %s::text[]""",
                (allow_create, list(signature), allow_create, list(signature)),
            )
            found = sorted({str(row["id"]) for row in cur.fetchall()})
            if len(found) == 1:
                player_id = found[0]
                candidates = []
            elif len(found) > 1:
                candidates = found

    if not player_id and not candidates and not initial_key:
        for candidate_name in _name_order_candidates(display_name):
            cur.execute(
                """SELECT DISTINCT a.player_id FROM tennis_player_aliases a
                   JOIN tennis_players p ON p.id=a.player_id
                   WHERE a.normalized_alias=%s AND a.status='confirmed'
                     AND to_jsonb(p)->>'merged_into_player_id' IS NULL
                     AND (%s::boolean OR public.tennis_player_has_archive_identity(p.id))
                     AND NOT EXISTS (
                       SELECT 1 FROM unnest(string_to_array(p.normalized_name,' ')) AS tokens(token)
                       WHERE length(token)=1
                     )""",
                (candidate_name, allow_create),
            )
            found = sorted({str(row["player_id"]) for row in cur.fetchall()})
            if len(found) == 1:
                player_id = found[0]
                candidates = []
                break
            if len(found) > 1 and not candidates:
                candidates = found

    if not player_id and not candidates:
        cur.execute(
            """SELECT id FROM tennis_players
               WHERE normalized_name=%s
                 AND to_jsonb(tennis_players)->>'merged_into_player_id' IS NULL
                 AND (%s::boolean OR public.tennis_player_has_archive_identity(tennis_players.id))
                 AND NOT EXISTS (
                   SELECT 1 FROM unnest(string_to_array(normalized_name,' ')) AS tokens(token)
                   WHERE length(token)=1
                 )""",
            (normalized, allow_create),
        )
        found = sorted({str(row["id"]) for row in cur.fetchall()})
        if len(found) == 1:
            player_id = found[0]
        elif len(found) > 1:
            candidates = found

    if not player_id and allow_create:
        cur.execute(
            """SELECT id FROM tennis_players
               WHERE normalized_name=%s
                 AND NOT EXISTS (
                   SELECT 1 FROM unnest(string_to_array(normalized_name,' ')) AS tokens(token)
                   WHERE length(token)=1
                 )
                 AND to_jsonb(tennis_players)->>'merged_into_player_id' IS NULL
                 AND metadata->>'source'=%s
                 AND metadata->>'provisional_identity'='true'
               ORDER BY created_at LIMIT 1""",
            (normalized, provider),
        )
        row = cur.fetchone()
        if row:
            player_id = str(row["id"])

    if not player_id and any(len(part) == 1 for part in normalized.split()):
        # Abbreviated provider names are not canonical identities. Keep them
        # reviewable, but never let them create a second player/event.
        cur.execute(
            """SELECT id FROM tennis_player_identity_review
               WHERE provider=%s AND normalized_name=%s AND status='pending'
               LIMIT 1""",
            (provider, normalized),
        )
        if not cur.fetchone():
            cur.execute(
                """INSERT INTO tennis_player_identity_review
                   (observed_name, normalized_name, provider, provider_player_id,
                    candidate_player_ids, source_context)
                   VALUES (%s,%s,%s,%s,%s,%s)""",
                (display_name, normalized, provider, provider_player_id,
                 Jsonb(candidates), Jsonb({**(metadata or {}), "reason": "abbreviated_name_unresolved"})),
            )
        return None

    if not player_id and not allow_create:
        cur.execute(
            """SELECT id FROM tennis_player_identity_review
               WHERE provider=%s AND normalized_name=%s AND status='pending'
               LIMIT 1""",
            (provider, normalized),
        )
        if not cur.fetchone():
            cur.execute(
                """INSERT INTO tennis_player_identity_review
                   (observed_name, normalized_name, provider, provider_player_id,
                    candidate_player_ids, source_context)
                   VALUES (%s,%s,%s,%s,%s,%s)""",
                (display_name, normalized, provider, provider_player_id,
                 Jsonb(candidates), Jsonb({
                     **(metadata or {}),
                     "reason": "no_archive_backed_match" if not candidates else "ambiguous_archive_backed_match",
                 })),
            )
        return None

    if not player_id:
        cur.execute(
            """INSERT INTO tennis_players(display_name, normalized_name, metadata)
               VALUES (%s,%s,%s) RETURNING id""",
            (display_name, normalized,
             Jsonb({"provisional_identity": bool(candidates), "source": provider})),
        )
        player_id = str(cur.fetchone()["id"])

    if stale_existing_id and player_id and stale_existing_id != player_id:
        # Move the old provider aliases to the full canonical identity before
        # repairing the provider-player mapping.
        cur.execute(
            """INSERT INTO tennis_player_aliases
               (player_id, alias, normalized_alias, provider, alias_type, confidence, status)
               SELECT %s, alias, normalized_alias, provider, alias_type, confidence, status
               FROM tennis_player_aliases
               WHERE player_id=%s AND provider=%s
               ON CONFLICT(player_id, provider, normalized_alias, alias_type) DO NOTHING""",
            (player_id, stale_existing_id, provider),
        )
        cur.execute(
            "DELETE FROM tennis_player_aliases WHERE player_id=%s AND provider=%s",
            (stale_existing_id, provider),
        )

    if candidates:
        cur.execute(
            """SELECT id FROM tennis_player_identity_review
               WHERE provider=%s AND normalized_name=%s AND status='pending'
               LIMIT 1""",
            (provider, normalized),
        )
        if not cur.fetchone():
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
                 player_id=CASE WHEN %s THEN EXCLUDED.player_id
                                ELSE tennis_player_provider_ids.player_id END,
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
             provider_slug, source_url, Jsonb(metadata or {}),
             bool(stale_existing_id and stale_existing_id != player_id)),
        )
        # In a concurrent first-seen race, preserve the identity already attached
        # to the provider ID rather than reassigning it to a second player.
        linked = cur.fetchone()
        if linked:
            player_id = str(linked["player_id"])

    if not has_initial_token:
        cur.execute(
            """INSERT INTO tennis_player_aliases
               (player_id, alias, normalized_alias, provider, alias_type, confidence, status)
               VALUES (%s,%s,%s,%s,'display_name',%s,'confirmed')
               ON CONFLICT(player_id, provider, normalized_alias, alias_type) DO NOTHING""",
            (player_id, display_name, normalized, provider, 0.99 if existing_id else 0.95),
        )
        if provider_slug:
            slug_norm = normalize_player_name(provider_slug.replace("-", " "))
            if slug_norm and all(len(part) > 1 for part in slug_norm.split()):
                cur.execute(
                    """INSERT INTO tennis_player_aliases
                       (player_id, alias, normalized_alias, provider, alias_type, confidence, status)
                       VALUES (%s,%s,%s,%s,'slug',0.95,'confirmed')
                       ON CONFLICT(player_id, provider, normalized_alias, alias_type) DO NOTHING""",
                    (player_id, provider_slug, slug_norm, provider),
                )
    return player_id


def register_event_players(
    cur,
    event: dict,
    *,
    provider: str,
    source_context: dict | None = None,
) -> list[str | None]:
    """Resolve provider participants only to historical archive-backed identities.

    Bookmaker feeds may attach aliases and provider IDs to an existing archive
    player, but they must never create canonical player profiles.
    """
    participants = event.get("participants") or []
    if not isinstance(participants, list):
        return []
    registered: list[str | None] = []
    for participant in participants:
        name, provider_id, slug = _participant_fields(participant)
        if not name:
            registered.append(None)
            continue
        metadata = dict(participant) if isinstance(participant, dict) else {}
        if source_context:
            metadata["fixture"] = source_context
            metadata["provider_event_id"] = source_context.get("provider_event_id")
        player_id = upsert_player(
            cur, name, provider=provider, provider_player_id=provider_id,
            provider_name=name, provider_slug=slug,
            metadata=metadata, allow_create=False,
        )
        registered.append(player_id)
    return registered


def _archive_tour_namespace(value: object) -> str | None:
    tour = str(value or "").casefold()
    if "wta" in tour:
        return "WTA"
    if "atp" in tour or "challenger" in tour or "qualify" in tour:
        return "ATP"
    return None


def sync_prediction_players(cur) -> int:
    """Seed/update prediction identities under stable source-and-tour namespaces.

    Legacy unscoped provider IDs are reused only after exact full-token identity
    confirmation; new mappings are always written to ATP or WTA namespaces.
    """
    cur.execute(
        """SELECT player_a AS name, player_a_id AS player_id, tour FROM predictions
           WHERE player_a IS NOT NULL AND player_a_id IS NOT NULL
           UNION
           SELECT player_b AS name, player_b_id AS player_id, tour FROM predictions
           WHERE player_b IS NOT NULL AND player_b_id IS NOT NULL"""
    )
    rows = cur.fetchall()
    count = 0
    for row in rows:
        archive_tour = _archive_tour_namespace(row.get("tour"))
        if not archive_tour:
            continue
        if upsert_player(
            cur, row["name"], provider=f"predyktor_archive:{archive_tour}",
            provider_player_id=str(row["player_id"]),
            provider_name=row["name"],
            metadata={"origin": "predictions", "archive_tour": archive_tour},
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
            count += sum(bool(player_id) for player_id in register_event_players(cur, payload, provider="betfan"))
    return count
