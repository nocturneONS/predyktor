"""Read-only bridge from ML v2 to the canonical NeonDB player registry.

Only confirmed aliases and archive-scoped provider IDs can resolve identities.
Initials and fuzzy similarity are never accepted as automatic matches.
"""
from __future__ import annotations

from collections import defaultdict
from typing import Any

from src.player_registry import normalize_player_name

ARCHIVE_PROVIDERS = {
    "ATP": {"predyktor_archive", "predyktor_archive:atp"},
    "WTA": {"predyktor_archive", "predyktor_archive:wta"},
}


def load_neon_identity_index(connection: Any, tour: str) -> dict[str, set[str]]:
    """Return normalized alias/name -> archive player IDs for one tour.

    The query is read-only. Alias rows must be confirmed and the canonical
    player must be active. A mapping is useful only when its alias resolves to
    exactly one archive ID; ambiguity is retained for the caller to reject.
    """
    allowed = ARCHIVE_PROVIDERS.get(str(tour).upper())
    if not allowed:
        raise ValueError(f"Unsupported tour: {tour!r}")

    sql = """
        SELECT DISTINCT x.normalized_name, pi.provider_player_id, pi.provider
        FROM (
            SELECT a.player_id, a.normalized_alias AS normalized_name
              FROM public.tennis_player_aliases a
             WHERE a.status = 'confirmed'
            UNION
            SELECT p.id AS player_id, p.normalized_name
              FROM public.tennis_players p
        ) x
        JOIN public.tennis_players p ON p.id = x.player_id
        JOIN public.tennis_player_provider_ids pi ON pi.player_id = p.id
        WHERE p.merged_into_player_id IS NULL
          AND lower(pi.provider) IN ('predyktor_archive', 'predyktor_archive:atp',
                                    'predyktor_archive:wta')
          AND x.normalized_name IS NOT NULL
          AND pi.provider_player_id IS NOT NULL
    """
    result: dict[str, set[str]] = defaultdict(set)
    with connection.cursor() as cur:
        cur.execute(sql)
        rows = cur.fetchall()
    for row in rows:
        alias = normalize_player_name(row["normalized_name"])
        provider = str(row["provider"]).lower()
        if provider not in allowed:
            continue
        player_id = str(row["provider_player_id"]).strip()
        if alias and player_id:
            result[alias].add(player_id)
    return dict(result)


def load_neon_cold_start_identity_index(connection: Any, tour: str) -> dict[str, set[str]]:
    """Load verified ITF identities for players with no archive history.

    ITF IDs are kept in a separate namespace and are used only as cold-start
    identifiers. They never override an archive ID or resolve an ambiguous
    archive-name match.
    """
    normalized_tour = str(tour).upper()
    if normalized_tour not in {"ATP", "WTA"}:
        raise ValueError(f"Unsupported tour: {tour!r}")

    sql = """
        SELECT DISTINCT x.normalized_name, pi.provider_player_id
          FROM (
              SELECT a.player_id, a.normalized_alias AS normalized_name
                FROM public.tennis_player_aliases a
               WHERE a.status = 'confirmed'
              UNION
              SELECT p.id AS player_id, p.normalized_name
                FROM public.tennis_players p
          ) x
          JOIN public.tennis_players p ON p.id = x.player_id
          JOIN public.tennis_player_provider_ids pi ON pi.player_id = p.id
         WHERE p.merged_into_player_id IS NULL
           AND lower(pi.provider) = 'itf'
           AND upper(COALESCE(pi.metadata->>'tour', '')) = %s
           AND COALESCE(pi.metadata->>'identity_verified', 'false') = 'true'
           AND x.normalized_name IS NOT NULL
           AND pi.provider_player_id IS NOT NULL
    """
    result: dict[str, set[str]] = defaultdict(set)
    with connection.cursor() as cur:
        cur.execute(sql, (normalized_tour,))
        rows = cur.fetchall()
    for row in rows:
        alias = normalize_player_name(row["normalized_name"])
        player_id = str(row["provider_player_id"]).strip()
        if alias and player_id:
            result[alias].add(f"itf:{player_id}")
    return dict(result)


def merge_identity_indexes(
    local_index: dict[str, set[str]],
    neon_index: dict[str, set[str]],
) -> dict[str, set[str]]:
    merged: dict[str, set[str]] = defaultdict(set)
    for source in (local_index, neon_index):
        for name, ids in source.items():
            merged[normalize_player_name(name)].update(str(value) for value in ids if value)
    return dict(merged)
