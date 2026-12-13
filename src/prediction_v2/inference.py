"""Read-only dry-run inference for upcoming canonical Neon tennis events."""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from src.prediction_v2.features import build_features, parse_date
from collections import defaultdict

from src.prediction_v2.identity import (
    load_neon_cold_start_identity_index,
    load_neon_identity_index,
    merge_identity_indexes,
)
from src.prediction_v2.normalize import load_aliases, norm_name, normalize_all, resolve
from src.prediction_v2.odds import build_prematch_market_snapshots

ROOT = Path(__file__).resolve().parents[2]

ODDS_SQL = """
SELECT e.id::text AS event_id, e.scheduled_at,
       pa.display_name AS player_a_name, pb.display_name AS player_b_name,
       COALESCE((
         SELECT array_agg(DISTINCT a.normalized_alias)
           FROM public.tennis_player_aliases a
          WHERE a.player_id=pa.id AND a.status='confirmed'
            AND NOT EXISTS (
              SELECT 1 FROM public.tennis_player_aliases ca
              JOIN public.tennis_players cp ON cp.id=ca.player_id
              WHERE ca.normalized_alias=a.normalized_alias AND ca.status='confirmed'
                AND ca.player_id<>a.player_id AND cp.merged_into_player_id IS NULL
            )
       ), ARRAY[]::text[]) AS player_a_aliases,
       COALESCE((
         SELECT array_agg(DISTINCT a.normalized_alias)
           FROM public.tennis_player_aliases a
          WHERE a.player_id=pb.id AND a.status='confirmed'
            AND NOT EXISTS (
              SELECT 1 FROM public.tennis_player_aliases ca
              JOIN public.tennis_players cp ON cp.id=ca.player_id
              WHERE ca.normalized_alias=a.normalized_alias AND ca.status='confirmed'
                AND ca.player_id<>a.player_id AND cp.merged_into_player_id IS NULL
            )
       ), ARRAY[]::text[]) AS player_b_aliases,
       ep.provider, m.id::text AS market_id, m.market_name,
       m.approved_market_kind, o.id::text AS outcome_id, o.outcome_name,
       o.raw_payload->>'longName' AS long_name,
       o.raw_payload->>'name' AS payload_name,
       h.observed_at, h.odds
FROM public.tennis_events e
JOIN public.tennis_players pa ON pa.id=e.player_a_id
JOIN public.tennis_players pb ON pb.id=e.player_b_id
JOIN public.tennis_event_provider_ids ep ON ep.event_id=e.id
JOIN public.tennis_event_markets m ON m.event_provider_id=ep.id
JOIN public.tennis_event_outcomes o ON o.market_id=m.id
JOIN public.tennis_event_odds_history h ON h.outcome_id=o.id
WHERE e.id = ANY(%s::uuid[])
  AND m.approved_market_kind='match_winner'
  AND (ep.provider <> 'efortuna' OR m.market_name ILIKE '%%krecz=zwrot%%')
ORDER BY e.id, ep.provider, m.id, h.observed_at
"""

EVENTS_SQL = """
SELECT e.id::text AS event_id, e.scheduled_at, e.tournament_name,
       e.competition_label, e.surface, e.metadata,
       v.calendar_tournament_id::text AS calendar_tournament_id,
       v.calendar_season, v.calendar_surface,
       vc.tournament_name AS calendar_tournament_name,
       vc.city AS calendar_city, vc.calendar_date AS calendar_date,
       v.all_aliases_approved AS calendar_mapping_approved,
       v.mapped_provider_count, v.matched_alias_count,
       exact_calendar.candidate_count AS calendar_exact_candidate_count,
       exact_calendar.surface AS calendar_exact_surface,
       exact_calendar.tournament_name AS calendar_exact_tournament_name,
       exact_calendar.city AS calendar_exact_city,
       exact_calendar.calendar_date AS calendar_exact_date,
       e.player_a_id::text AS event_player_a_id,
       e.player_b_id::text AS event_player_b_id,
       pa.display_name AS player_a_name, pb.display_name AS player_b_name,
       COALESCE((
         SELECT array_agg(DISTINCT a.normalized_alias)
           FROM public.tennis_player_aliases a
          WHERE a.player_id=pa.id AND a.status='confirmed'
            AND NOT EXISTS (
              SELECT 1
                FROM public.tennis_player_aliases ca
                JOIN public.tennis_players cp ON cp.id=ca.player_id
               WHERE ca.normalized_alias=a.normalized_alias
                 AND ca.status='confirmed' AND ca.player_id<>a.player_id
                 AND cp.merged_into_player_id IS NULL
            )
       ), ARRAY[]::text[]) AS player_a_aliases,
       COALESCE((
         SELECT array_agg(DISTINCT a.normalized_alias)
           FROM public.tennis_player_aliases a
          WHERE a.player_id=pb.id AND a.status='confirmed'
            AND NOT EXISTS (
              SELECT 1
                FROM public.tennis_player_aliases ca
                JOIN public.tennis_players cp ON cp.id=ca.player_id
               WHERE ca.normalized_alias=a.normalized_alias
                 AND ca.status='confirmed' AND ca.player_id<>a.player_id
                 AND cp.merged_into_player_id IS NULL
            )
       ), ARRAY[]::text[]) AS player_b_aliases,
       pa.active_ranking AS player_a_rank, pa.ranking_tour AS player_a_ranking_tour,
       pb.active_ranking AS player_b_rank, pb.ranking_tour AS player_b_ranking_tour,
       pia.provider_player_id AS player_a_archive_id,
       pib.provider_player_id AS player_b_archive_id,
       (SELECT jsonb_agg(ep.raw_payload) FROM public.tennis_event_provider_ids ep WHERE ep.event_id=e.id) AS provider_payloads
FROM public.tennis_events e
LEFT JOIN public.v_tennis_event_calendar_mapping v ON v.event_id=e.id
LEFT JOIN public.tennis_tournament_calendar vc ON vc.id = v.calendar_tournament_id
LEFT JOIN LATERAL (
    SELECT count(*)::int AS candidate_count,
           (array_agg(c.surface))[1] AS surface,
           (array_agg(c.tournament_name))[1] AS tournament_name,
           (array_agg(c.city))[1] AS city,
           (array_agg(c.calendar_date))[1] AS calendar_date
      FROM public.tennis_tournament_calendar c
     WHERE c.calendar_date >= date_trunc('week', e.scheduled_at)::date
       AND c.calendar_date <= date_trunc('week', e.scheduled_at)::date + 7
       AND c.surface IS NOT NULL
       AND c.tour = CASE
           WHEN (
             upper(COALESCE(e.competition_label,'') || ' ' || COALESCE(e.tournament_name,'')) LIKE '%%WTA%%'
             OR EXISTS (
                 SELECT 1
                   FROM public.tennis_event_provider_ids epw
                  WHERE epw.event_id=e.id
                    AND (
                        COALESCE(epw.raw_payload->>'categorySeoName','') ILIKE '%%wta%%'
                        OR COALESCE(epw.raw_payload->>'tournamentSeoName','') ILIKE '%%wta%%'
                    )
             )
           ) THEN 'WTA'
           WHEN upper(COALESCE(e.competition_label,'') || ' ' || COALESCE(e.tournament_name,'')) LIKE '%%CHALLENGER%%'
             THEN 'Challenger'
           ELSE 'ATP'
       END
       AND (
           position(lower(c.city) in lower(COALESCE(e.tournament_name,''))) > 0
           OR position(lower(c.tournament_name) in lower(COALESCE(e.tournament_name,''))) > 0
           OR EXISTS (
               SELECT 1
                 FROM public.tennis_event_provider_ids ep_hint
                WHERE ep_hint.event_id=e.id
                  AND (
                      position(lower(c.city) in lower(concat_ws(' ',
                          ep_hint.raw_payload->>'location',
                          ep_hint.raw_payload->>'categoryName',
                          ep_hint.raw_payload->>'category_name',
                          ep_hint.raw_payload->>'competition_name',
                          ep_hint.raw_payload->>'competitionName',
                          ep_hint.raw_payload->>'tournament_name',
                          ep_hint.raw_payload->>'tournamentName',
                          ep_hint.raw_payload->>'tournamentSeoName',
                          ep_hint.raw_payload->>'tournament_slug',
                          ep_hint.raw_payload->>'providerTournamentName',
                          ep_hint.raw_payload->>'seoName'
                      ))) > 0
                      OR position(lower(c.tournament_name) in lower(concat_ws(' ',
                          ep_hint.raw_payload->>'location',
                          ep_hint.raw_payload->>'categoryName',
                          ep_hint.raw_payload->>'category_name',
                          ep_hint.raw_payload->>'competition_name',
                          ep_hint.raw_payload->>'competitionName',
                          ep_hint.raw_payload->>'tournament_name',
                          ep_hint.raw_payload->>'tournamentName',
                          ep_hint.raw_payload->>'tournamentSeoName',
                          ep_hint.raw_payload->>'tournament_slug',
                          ep_hint.raw_payload->>'providerTournamentName',
                          ep_hint.raw_payload->>'seoName'
                      ))) > 0
                  )
           )
       )
) exact_calendar ON TRUE
JOIN public.tennis_players pa ON pa.id=e.player_a_id
JOIN public.tennis_players pb ON pb.id=e.player_b_id
LEFT JOIN LATERAL (
    SELECT pi.provider_player_id
      FROM public.tennis_player_provider_ids pi
     WHERE pi.player_id=pa.id
       AND lower(pi.provider) IN (
         CASE WHEN (
         upper(COALESCE(e.competition_label,'') || ' ' || COALESCE(e.tournament_name,'')) LIKE '%%WTA%%'
         OR EXISTS (
             SELECT 1
               FROM public.tennis_event_provider_ids epw
              WHERE epw.event_id=e.id
                AND (
                    COALESCE(epw.raw_payload->>'categorySeoName','') ILIKE '%%wta%%'
                    OR COALESCE(epw.raw_payload->>'tournamentSeoName','') ILIKE '%%wta%%'
                )
         )
       )
              THEN 'predyktor_archive:wta' ELSE 'predyktor_archive:atp' END,
         'predyktor_archive'
       )
     ORDER BY CASE
       WHEN lower(pi.provider) = CASE WHEN (
         upper(COALESCE(e.competition_label,'') || ' ' || COALESCE(e.tournament_name,'')) LIKE '%%WTA%%'
         OR EXISTS (
             SELECT 1
               FROM public.tennis_event_provider_ids epw
              WHERE epw.event_id=e.id
                AND (
                    COALESCE(epw.raw_payload->>'categorySeoName','') ILIKE '%%wta%%'
                    OR COALESCE(epw.raw_payload->>'tournamentSeoName','') ILIKE '%%wta%%'
                )
         )
       )
                                      THEN 'predyktor_archive:wta' ELSE 'predyktor_archive:atp' END THEN 0
       ELSE 1 END
     LIMIT 1
) pia ON TRUE
LEFT JOIN LATERAL (
    SELECT pi.provider_player_id
      FROM public.tennis_player_provider_ids pi
     WHERE pi.player_id=pb.id
       AND lower(pi.provider) IN (
         CASE WHEN (
         upper(COALESCE(e.competition_label,'') || ' ' || COALESCE(e.tournament_name,'')) LIKE '%%WTA%%'
         OR EXISTS (
             SELECT 1
               FROM public.tennis_event_provider_ids epw
              WHERE epw.event_id=e.id
                AND (
                    COALESCE(epw.raw_payload->>'categorySeoName','') ILIKE '%%wta%%'
                    OR COALESCE(epw.raw_payload->>'tournamentSeoName','') ILIKE '%%wta%%'
                )
         )
       )
              THEN 'predyktor_archive:wta' ELSE 'predyktor_archive:atp' END,
         'predyktor_archive'
       )
     ORDER BY CASE
       WHEN lower(pi.provider) = CASE WHEN (
         upper(COALESCE(e.competition_label,'') || ' ' || COALESCE(e.tournament_name,'')) LIKE '%%WTA%%'
         OR EXISTS (
             SELECT 1
               FROM public.tennis_event_provider_ids epw
              WHERE epw.event_id=e.id
                AND (
                    COALESCE(epw.raw_payload->>'categorySeoName','') ILIKE '%%wta%%'
                    OR COALESCE(epw.raw_payload->>'tournamentSeoName','') ILIKE '%%wta%%'
                )
         )
       )
                                      THEN 'predyktor_archive:wta' ELSE 'predyktor_archive:atp' END THEN 0
       ELSE 1 END
     LIMIT 1
) pib ON TRUE
WHERE e.status='scheduled' AND e.scheduled_at >= now()
  AND e.scheduled_at < now() + (%s * interval '1 day')
ORDER BY e.scheduled_at,e.id
"""


def segment_for_event(
    label: object, tournament_name: object = None, provider_payloads: object = None
) -> str:
    value = str(label or "").strip().casefold()
    context = " ".join((
        value,
        str(tournament_name or "").casefold(),
        json.dumps(provider_payloads or [], ensure_ascii=False).casefold(),
    ))
    # Canonical event labels may say only CHALLENGER for WTA 125 events.
    # Prefer explicit WTA evidence from the tournament/provider metadata so
    # WTA archive IDs are resolved in the WTA namespace, not ATP.
    if "wta" in context:
        return "WTA"
    if "challenger" in context:
        return "CHALLENGER"
    if "atp" in context or not value:
        return "ATP"
    raise ValueError(f"Unsupported competition label: {label!r}")


def competition_level_for_event(event: dict, segment: str) -> str:
    # Some feeds still use the legacy "WTA Challenger" label for WTA 125.
    # "Challenger" is not a tour identifier: only after the event has been
    # classified as WTA may it map to WTA_125. An ATP Challenger remains
    # CHALLENGER and must never enter the WTA model/archive namespace.
    context = " ".join((
        str(event.get("competition_label") or "").casefold(),
        str(event.get("tournament_name") or "").casefold(),
        json.dumps(event.get("provider_payloads") or [], ensure_ascii=False).casefold(),
    ))
    if segment == "CHALLENGER":
        return "CHALLENGER"
    if segment == "WTA":
        return "WTA_125" if ("125" in context or "challenger" in context) else "WTA_TOUR"
    return "ATP_TOUR"


def orient_model_pair(event_a: str, event_b: str) -> tuple[str, str, bool]:
    a, b = str(event_a or ""), str(event_b or "")
    if not a or not b or a == b:
        raise ValueError("Missing or identical archive player IDs")
    model_a, model_b = sorted((a, b))
    return model_a, model_b, model_a == a


def event_a_probability(model_a_probability: float, model_a_is_event_a: bool) -> float:
    return float(model_a_probability if model_a_is_event_a else 1.0 - model_a_probability)


def resolve_event_archive_id(
    provider_id: object, player_name: str, index: dict, aliases: dict,
    cold_start_index: dict | None = None,
) -> tuple[str | None, str]:
    """Trust a tour-scoped canonical archive ID before considering display names.

    Provider/archive IDs are the identity key. Names are a fallback for records
    without an ID, not a second veto over an already linked canonical profile.
    """
    direct = str(provider_id or "").strip()
    if direct:
        known_ids = {str(value) for values in index.values() for value in values}
        if direct in known_ids:
            return direct, "provider_id"
    resolved, method = resolve(player_name, index, aliases)
    if resolved:
        return resolved, method
    # ITF identity is a last-resort cold-start path only. Never bypass an
    # ambiguous/conflicting archive match with an external ID.
    if method == "unmapped_name" and cold_start_index:
        cold_id, _ = resolve(player_name, cold_start_index, {})
        if cold_id:
            return cold_id, "itf_cold_start"
    return None, method


def _calendar_edition_matches(event: dict, prefix: str) -> bool:
    """Accept calendar surfaces only when edition date and tournament/city agree."""
    scheduled = event.get("scheduled_at")
    scheduled_date = scheduled.date() if isinstance(scheduled, datetime) else (
        scheduled if isinstance(scheduled, date) else parse_date(scheduled)
    )
    calendar_value = event.get(f"{prefix}_date")
    calendar_date = calendar_value if isinstance(calendar_value, date) else parse_date(calendar_value)
    if not scheduled_date or not calendar_date:
        return False

    week_start = scheduled_date - timedelta(days=scheduled_date.weekday())
    if not week_start <= calendar_date <= week_start + timedelta(days=7):
        return False

    event_names = {norm_name(event.get("tournament_name"))}
    hint_keys = {
        "location", "categoryname", "category_name", "competition_name",
        "competitionname", "tournament_name", "tournamentname",
        "tournamentseoname", "tournament_slug", "providertournamentname",
        "seo_name", "seoname",
    }

    def collect_hints(payload: object) -> None:
        if isinstance(payload, str):
            try:
                payload = json.loads(payload)
            except ValueError:
                return
        if isinstance(payload, dict):
            for key, value in payload.items():
                key_norm = str(key).casefold().replace("-", "_").replace(" ", "_")
                compact_key = key_norm.replace("_", "")
                if (key_norm in hint_keys or compact_key in hint_keys) and isinstance(value, str):
                    hint = norm_name(value)
                    if hint:
                        event_names.add(hint)
                elif isinstance(value, (dict, list, str)):
                    collect_hints(value)
        elif isinstance(payload, list):
            for value in payload:
                collect_hints(value)

    collect_hints(event.get("metadata") or {})
    collect_hints(event.get("provider_payloads") or [])
    event_names.discard("")
    if not event_names:
        return False
    calendar_names = (
        norm_name(event.get(f"{prefix}_tournament_name")),
        norm_name(event.get(f"{prefix}_city")),
    )
    return any(
        name and any(name in event_name for event_name in event_names)
        for name in calendar_names
    )


def _surface(event: dict, historical: list[dict] | None = None) -> str | None:
    """Resolve surface from event/provider data, a verified same-edition calendar match, then history."""
    values = []

    def normalize(value: object) -> str | None:
        raw = str(value or "").strip().casefold()
        if not raw:
            return None
        if "hard" in raw:
            return "Hard"
        if "clay" in raw:
            return "Clay"
        if "grass" in raw:
            return "Grass"
        if "carpet" in raw:
            return "Carpet"
        return None

    def walk(payload: object) -> None:
        if isinstance(payload, str):
            try:
                payload = json.loads(payload)
            except ValueError:
                return
        if isinstance(payload, dict):
            for key, value in payload.items():
                key_norm = str(key).casefold().replace("-", "_").replace(" ", "_")
                if key_norm in {"surface", "surface_name", "court_surface", "playing_surface"}:
                    surface = normalize(value)
                    if surface:
                        values.append(surface)
                elif isinstance(value, (dict, list, str)):
                    walk(value)
        elif isinstance(payload, list):
            for value in payload:
                walk(value)

    direct = normalize(event.get("surface"))
    if direct:
        values.append(direct)
    walk(event.get("metadata") or {})
    walk(event.get("provider_payloads") or [])

    # Prefer an exact calendar city/name match in the same tournament week.
    # This avoids reusing provider tournament IDs that feeds recycle between
    # editions (e.g. Nonthaburi 3 -> Nonthaburi 4).
    if (event.get("calendar_exact_candidate_count") == 1
            and _calendar_edition_matches(event, "calendar_exact")):
        exact_surface = normalize(event.get("calendar_exact_surface"))
        if exact_surface:
            values.append(exact_surface)

    # Legacy provider-alias mappings are only trusted if both the edition date
    # and tournament/city agree with the canonical event. Approval alone is
    # insufficient when a provider key has been reused across editions.
    if (event.get("calendar_tournament_id")
            and event.get("calendar_mapping_approved") is True
            and _calendar_edition_matches(event, "calendar")):
        calendar_surface = normalize(event.get("calendar_surface"))
        if calendar_surface:
            values.append(calendar_surface)

    unique = set(values)
    if len(unique) == 1:
        return next(iter(unique))
    if len(unique) > 1:
        return None

    # The calendar event may not carry a surface. Reuse the archived tournament
    # surface only for an exact normalized tournament name and a single value
    # within the same competition tier. Never infer from a partial name.
    tournament_key = norm_name(event.get("tournament_name"))
    if not tournament_key or not historical:
        return None
    try:
        segment = segment_for_event(event.get("competition_label"), event.get("tournament_name"), event.get("provider_payloads"))
    except ValueError:
        return None
    expected_levels = {
        "ATP": {"ATP_TOUR", "QUALIFYING"},
        "CHALLENGER": {"CHALLENGER"},
        "WTA": {"WTA_TOUR", "WTA_125"},
    }[segment]
    archived_surfaces = set()
    for record in historical:
        if str(record.get("competition_level") or "").upper() not in expected_levels:
            continue
        if norm_name(record.get("tournament_name")) != tournament_key:
            continue
        archived_surface = normalize(record.get("surface"))
        if archived_surface:
            archived_surfaces.add(archived_surface)
    return next(iter(archived_surfaces)) if len(archived_surfaces) == 1 else None


def _write_dict_rows(path: Path, rows: list[dict], empty_fields: list[str]) -> None:
    """Write heterogeneous dictionaries using the union of keys in stable first-seen order."""
    fields = list(dict.fromkeys(
        key for row in rows for key in row
    )) or list(empty_fields)
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)


def _write_outputs(out: Path, predictions: list[dict], skipped: list[dict], report: dict) -> None:
    out.mkdir(parents=True, exist_ok=True)
    fields = list(predictions[0]) if predictions else [
        "event_id", "scheduled_at", "predicted_at", "segment", "player_a_id",
        "player_b_id", "player_a_name", "player_b_name", "probability_a",
        "probability_b", "model_version",
    ]
    with (out / "predictions_dry_run.csv").open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        writer.writerows(predictions)
    skip_fields = sorted({key for row in skipped for key in row}) or ["event_id", "reason"]
    with (out / "skipped_events.csv").open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=skip_fields)
        writer.writeheader()
        writer.writerows(skipped)
    (out / "inference_report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")


def run_dry_run(connection: Any, artifact_dir: str | Path, output_dir: str | Path,
                max_days: int = 7, now: datetime | None = None) -> dict:
    if not 1 <= max_days <= 30:
        raise ValueError("max_days must be between 1 and 30")
    current = now or datetime.now(timezone.utc)
    out, artifact_root = Path(output_dir), Path(artifact_dir)

    # Read-only transaction guard: this runner cannot mutate Neon.
    with connection.cursor() as cur:
        cur.execute("SET TRANSACTION READ ONLY")
        cur.execute(EVENTS_SQL, (max_days,))
        events = [dict(row) for row in cur.fetchall()]
        odds_rows = []
        if events:
            cur.execute(ODDS_SQL, ([str(event["event_id"]) for event in events],))
            odds_rows = [dict(row) for row in cur.fetchall()]

    normalized_path = ROOT / "training" / "ml_v2" / "unified_matches.csv"
    if normalized_path.exists():
        # The validation workflow has just built this exact normalized dataset;
        # reuse it instead of rescanning every source CSV a second time.
        with normalized_path.open(encoding="utf-8", newline="") as handle:
            historical = list(csv.DictReader(handle))
    else:
        historical, _, _ = normalize_all(identity_connection=connection)
    historical = [
        row for row in historical
        if parse_date(row.get("match_date")) is not None
        and parse_date(row.get("match_date")) <= current.date()
    ]

    # Build an exact archive-name index from the already normalized history,
    # then enrich it with confirmed Neon aliases/provider IDs. No similarity
    # matching or initials are accepted.
    local_indexes = {"ATP": defaultdict(set), "WTA": defaultdict(set)}
    for record in historical:
        tour = str(record.get("tour") or "").upper()
        if tour not in local_indexes:
            continue
        for side in ("a", "b"):
            name = norm_name(record.get(f"player_{side}_name"))
            player_id = str(record.get(f"player_{side}_id") or "").strip()
            if name and player_id:
                local_indexes[tour][name].add(player_id)
    aliases = load_aliases()
    identity_indexes = {
        tour: merge_identity_indexes(dict(local_indexes[tour]), load_neon_identity_index(connection, tour))
        for tour in ("ATP", "WTA")
    }
    # Official ITF profile IDs are an isolated fallback for players with no
    # archive-backed history. They cannot overwrite or resolve archive conflicts.
    cold_start_indexes = {
        tour: load_neon_cold_start_identity_index(connection, tour)
        for tour in ("ATP", "WTA")
    }

    event_by_id, upcoming, skipped = {}, [], []
    for event in events:
        event_id = str(event["event_id"])
        try:
            segment = segment_for_event(event.get("competition_label"), event.get("tournament_name"), event.get("provider_payloads"))
        except ValueError as exc:
            skipped.append({"event_id": event_id, "reason": str(exc)})
            continue
        tour_for_identity = "WTA" if segment == "WTA" else "ATP"
        archive_a, method_a = resolve_event_archive_id(
            event.get("player_a_archive_id"), event.get("player_a_name"),
            identity_indexes[tour_for_identity], aliases,
            cold_start_indexes[tour_for_identity],
        )
        archive_b, method_b = resolve_event_archive_id(
            event.get("player_b_archive_id"), event.get("player_b_name"),
            identity_indexes[tour_for_identity], aliases,
            cold_start_indexes[tour_for_identity],
        )
        if not archive_a or not archive_b or str(archive_a) == str(archive_b):
            skipped.append({
                "event_id": event_id,
                "reason": "unresolved_or_conflicting_archive_identity",
                "player_a": event.get("player_a_name"), "player_b": event.get("player_b_name"),
                "player_a_resolution": method_a, "player_b_resolution": method_b,
            })
            continue
        scheduled = event.get("scheduled_at")
        if not scheduled:
            skipped.append({"event_id": event_id, "reason": "missing_scheduled_at"})
            continue
        scheduled_date = scheduled.date() if isinstance(scheduled, datetime) else parse_date(scheduled)
        if scheduled_date is None:
            skipped.append({"event_id": event_id, "reason": "invalid_scheduled_at"})
            continue

        model_a, model_b, model_a_is_event_a = orient_model_pair(str(archive_a), str(archive_b))
        event.update({
            "segment": segment, "player_a_archive_id": archive_a, "player_b_archive_id": archive_b,
            "player_a_identity_resolution": method_a, "player_b_identity_resolution": method_b,
            "model_a_archive_id": model_a,
            "model_b_archive_id": model_b, "model_a_is_event_a": model_a_is_event_a,
        })
        event_by_id[event_id] = event
        tour = "WTA" if segment == "WTA" else "ATP"
        competition = competition_level_for_event(event, segment)
        rank_a = event.get("player_a_rank") if event.get("player_a_ranking_tour") == tour else None
        rank_b = event.get("player_b_rank") if event.get("player_b_ranking_tour") == tour else None
        if not model_a_is_event_a:
            rank_a, rank_b = rank_b, rank_a
        upcoming.append({
            "event_id": event_id, "tour": tour, "competition_level": competition,
            "match_date": scheduled_date.isoformat(),
            "tournament_name": event.get("tournament_name") or "",
            "surface": _surface(event, historical), "player_a_id": model_a, "player_b_id": model_b,
            "a_rank_pre": rank_a, "b_rank_pre": rank_b, "target_a_win": None,
            "result_type": "scheduled", "source_file": "neon:tennis_events",
            "source_row": len(upcoming) + 1,
        })

    if not upcoming:
        report = {
            "status": "no_eligible_events", "queried_events": len(events),
            "predictions": 0, "skipped_events": len(skipped),
            "history_rows": len(historical), "read_only": True, "database_writes": 0,
        }
        _write_outputs(out, [], skipped, report)
        return report

        # ML dependencies are loaded only for the inference path so production test discovery
    # can import this module without requiring scikit-learn/joblib.
    import joblib
    import numpy as np
    from src.prediction_v2.train import FEATURE_COLUMNS, _float, apply_temperature

    features, feature_report = build_features(historical + upcoming)
    predictions = []
    for row in features:
        event_id = row.get("event_id")
        if not event_id or event_id not in event_by_id:
            continue
        event = event_by_id[event_id]
        segment = event["segment"]
        artifact_path = artifact_root / f"{segment.lower()}_candidate.joblib"
        if not artifact_path.exists():
            skipped.append({"event_id": event_id, "reason": f"missing_model_artifact:{segment}"})
            continue
        artifact = joblib.load(artifact_path)
        if artifact.get("segment") != segment:
            skipped.append({"event_id": event_id, "reason": "model_segment_mismatch"})
            continue
        columns = list(artifact.get("feature_columns") or FEATURE_COLUMNS)
        if columns != FEATURE_COLUMNS:
            skipped.append({"event_id": event_id, "reason": "feature_schema_mismatch"})
            continue
        matrix = [[_float(row.get(column)) for column in columns]]
        raw_p = float(artifact["model"].predict_proba(matrix)[0][1])
        calibrated = float(apply_temperature(np.asarray([raw_p]), float(artifact["temperature"]))[0])
        probability_a = min(max(event_a_probability(calibrated, event["model_a_is_event_a"]), 1e-7), 1 - 1e-7)

        artifact_sha = hashlib.sha256(artifact_path.read_bytes()).hexdigest()
        model_version = ":".join((
            str(artifact.get("artifact_version", "unknown")),
            segment.lower(), str(artifact.get("train_through", "unknown")), artifact_sha[:12],
        ))
        snapshot = {
            "feature_schema_version": "1.0.0",
            "feature_columns": columns,
            "features": {column: row.get(column) for column in columns},
            "model_order_archive_ids": [event["model_a_archive_id"], event["model_b_archive_id"]],
            "event_order_archive_ids": [event["player_a_archive_id"], event["player_b_archive_id"]],
            "model_a_is_event_a": bool(event["model_a_is_event_a"]),
            "player_a_identity_resolution": event["player_a_identity_resolution"],
            "player_b_identity_resolution": event["player_b_identity_resolution"],
            "cold_start": (
                event["player_a_identity_resolution"] == "itf_cold_start"
                or event["player_b_identity_resolution"] == "itf_cold_start"
            ),
            "cold_start_players": [
                name for name, method in (
                    (event.get("player_a_name"), event["player_a_identity_resolution"]),
                    (event.get("player_b_name"), event["player_b_identity_resolution"]),
                ) if method == "itf_cold_start"
            ],
            "prediction_quality": (
                "research_only_cold_start"
                if (
                    event["player_a_identity_resolution"] == "itf_cold_start"
                    or event["player_b_identity_resolution"] == "itf_cold_start"
                )
                else "standard"
            ),
            "surface_missing": row.get("surface") in (None, ""),
            "temperature": float(artifact["temperature"]),
        }
        snapshot_json = json.dumps(snapshot, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
        feature_hash = hashlib.sha256(snapshot_json.encode("utf-8")).hexdigest()
        scheduled = event["scheduled_at"]
        predictions.append({
            "event_id": event_id,
            "scheduled_at": scheduled.isoformat() if hasattr(scheduled, "isoformat") else str(scheduled),
            "predicted_at": current.isoformat(),
            "segment": segment,
            "player_a_id": event["event_player_a_id"],
            "player_b_id": event["event_player_b_id"],
            "player_a_name": event["player_a_name"],
            "player_b_name": event["player_b_name"],
            "probability_a": probability_a, "probability_b": 1.0 - probability_a,
            "cold_start": snapshot["cold_start"],
            "recommendation_eligible": not snapshot["cold_start"],
            "model_version": model_version, "model_artifact_sha256": artifact_sha,
            "model_trained_at": artifact.get("trained_at"),
            "training_dataset_sha256": artifact.get("dataset_sha256"),
            "train_through": artifact.get("train_through"),
            "feature_snapshot_sha256": feature_hash, "feature_snapshot": snapshot_json,
            "surface_missing": snapshot["surface_missing"],
            "history_matches_a": row.get("a_matches_prior"),
            "history_matches_b": row.get("b_matches_prior"),
        })

    odds_snapshots, odds_report = build_prematch_market_snapshots(odds_rows, cutoff_minutes=5, max_pair_skew_minutes=15)
    predictions_by_event = {row["event_id"]: row for row in predictions}
    for odds_snapshot in odds_snapshots:
        prediction = predictions_by_event.get(odds_snapshot["event_id"])
        if prediction:
            odds_snapshot["model_probability_a"] = prediction["probability_a"]
            odds_snapshot["model_probability_b"] = prediction["probability_b"]
            odds_snapshot["model_version"] = prediction["model_version"]
            odds_snapshot["model_cold_start"] = prediction["cold_start"]
            odds_snapshot["recommendation_eligible"] = prediction["recommendation_eligible"]
    odds_out = out / "prematch_odds_snapshots.csv"
    odds_out.parent.mkdir(parents=True, exist_ok=True)
    _write_dict_rows(
        odds_out, odds_snapshots,
        ["event_id", "provider", "market_id", "odds_a", "odds_b"],
    )

    report = {
        "status": "dry_run_complete", "queried_events": len(events),
        "eligible_events": len(upcoming), "predictions": len(predictions),
        "skipped_events": len(skipped), "history_rows": len(historical),
        "feature_report": feature_report, "read_only": True, "database_writes": 0,
        "identity_policy": "trusted predyktor_archive provider ID or exact normalized/full-token archive-name match with unique identity; no fuzzy/initial matching",
        "cold_start_identity_policy": "verified official ITF profile ID may resolve only an otherwise-unmapped name; it receives a separate itf:<id> identity with zero assumed archive history; ambiguous archive identities remain skipped",
        "cold_start_predictions": sum(1 for row in predictions if row.get("cold_start")),
        "surface_policy": "combine explicit canonical/provider surface with a unique same-week calendar city/name match; legacy provider-alias mappings require approved status plus matching edition date and tournament/city; conflicts remain missing; historical exact-name fallback is last resort",
        "calendar_surface_predictions": sum(
            1 for event in event_by_id.values()
            if (
                event.get("calendar_exact_candidate_count") == 1
                and _calendar_edition_matches(event, "calendar_exact")
                and _surface(event, historical) == event.get("calendar_exact_surface")
            ) or (
                event.get("calendar_tournament_id")
                and event.get("calendar_mapping_approved") is True
                and _calendar_edition_matches(event, "calendar")
                and _surface(event, historical) == event.get("calendar_surface")
            )
        ),
        "odds_used": bool(odds_snapshots),
        "odds_snapshot_report": odds_report,
        "odds_snapshot_file": "prematch_odds_snapshots.csv",
        "odds_policy": "approved match_winner markets only; observations at least 5 minutes before scheduled start; paired sides no more than 15 minutes apart; exact full-name token matching; two-way proportional de-vig; read-only",
        "surface_missing_predictions": [row["event_id"] for row in predictions if row["surface_missing"]],
    }
    _write_outputs(out, predictions, skipped, report)
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="Run read-only ML v2 upcoming-event inference dry-run.")
    parser.add_argument("--artifact-dir", default=str(ROOT / "training" / "ml_v2" / "models"))
    parser.add_argument("--output-dir", default=str(ROOT / "training" / "ml_v2" / "inference"))
    parser.add_argument("--max-days", type=int, default=7)
    args = parser.parse_args()
    import psycopg
    from psycopg.rows import dict_row

    database_url = os.environ.get("NEON_DATABASE_URL")
    if not database_url:
        raise RuntimeError("NEON_DATABASE_URL is required for upcoming-event inference.")
    connection = psycopg.connect(database_url, row_factory=dict_row, connect_timeout=15)
    try:
        report = run_dry_run(connection, args.artifact_dir, args.output_dir, args.max_days)
        print(json.dumps(report, indent=2, ensure_ascii=False))
    finally:
        connection.close()


if __name__ == "__main__":
    main()
