from __future__ import annotations

import argparse
import csv
import json
import hashlib
import logging
import os
import re
import sys
import unicodedata
from collections import defaultdict
from datetime import date, datetime
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import psycopg
from psycopg.rows import dict_row

from src.player_registry import upsert_player
from src.archive_presence_audit import audit_player_presence, scan_archive_csvs

ARCHIVE_DIRS = ("ATP", "WTA", "Challanger", "Qualify")
LOG = logging.getLogger("predyktor.player_registry.backfill")


def normalize_name(value: object) -> str:
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).casefold()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", text).split())

def exact_name_token_signature(value: object) -> str | None:
    """Return a sorted full-token signature; reject initials and one-token names."""
    tokens = normalize_name(value).split()
    if len(tokens) < 2 or any(len(token) < 2 for token in tokens):
        return None
    return " ".join(sorted(tokens))


def _first(record: dict, *keys: str) -> str | None:
    for key in keys:
        value = str(record.get(key) or "").strip()
        if value:
            return value
    return None


def collect_archive_players() -> tuple[dict[str, dict], dict[str, dict[str, set[str]]]]:
    players: dict[str, dict] = {}
    indexes: dict[str, dict[str, set[str]]] = {
        "ATP": defaultdict(set),
        "WTA": defaultdict(set),
    }
    files_seen = 0
    rows_seen = 0
    for folder in ARCHIVE_DIRS:
        directory = ROOT / "archiwum" / folder
        if not directory.exists():
            continue
        tours = ("WTA",) if folder == "WTA" else ("ATP",)
        for path in sorted(directory.glob("*.csv")):
            files_seen += 1
            try:
                with path.open(encoding="utf-8-sig", newline="") as handle:
                    for row in csv.DictReader(handle):
                        rows_seen += 1
                        for prefix in ("winner", "loser"):
                            player_id = _first(row, f"{prefix}_id")
                            name = _first(row, f"{prefix}_name")
                            if not player_id or not name:
                                continue
                            normalized = normalize_name(name)
                            archive_key = f"{tours[0]}:{player_id}"
                            item = players.setdefault(archive_key, {
                                "archive_player_id": player_id,
                                "tour": tours[0],
                                "name": name, "normalized_names": set(),
                                "country_code": None, "handedness": None,
                                "height_cm": None, "sources": set(),
                            })
                            item["normalized_names"].add(normalized)
                            item["sources"].add(folder)
                            item["country_code"] = item["country_code"] or _first(row, f"{prefix}_ioc")
                            hand = _first(row, f"{prefix}_hand")
                            if hand in ("R", "L", "A"):
                                item["handedness"] = item["handedness"] or hand
                            height = _first(row, f"{prefix}_ht")
                            if height and height.isdigit():
                                item["height_cm"] = item["height_cm"] or int(height)
                            for tour in tours:
                                indexes[tour][normalized].add(player_id)
            except (OSError, UnicodeError, csv.Error) as exc:
                LOG.warning("Skipping archive file %s: %s", path, exc)
    LOG.info("Archive scan: files=%d rows=%d unique_players=%d",
             files_seen, rows_seen, len(players))
    return players, indexes


def _name_order_candidates(value: str) -> list[str]:
    parts = normalize_name(value).split()
    if not parts:
        return []
    return list(dict.fromkeys(
        " ".join(parts[index:] + parts[:index]) for index in range(len(parts))
    ))


def _initial_surname_key(value: str) -> tuple[str, str] | None:
    parts = normalize_name(value).split()
    initials = [part for part in parts if len(part) == 1]
    full = [part for part in parts if len(part) > 1]
    if len(initials) != 1 or not full:
        return None
    return initials[0], " ".join(full)


def _player_name_match_score(observed: str, canonical: str) -> bool:
    source = normalize_name(observed).split()
    target = normalize_name(canonical).split()
    full = [part for part in source if len(part) > 1]
    initials = [part for part in source if len(part) == 1]
    if not full or not target:
        return False
    unmatched = list(target)
    for token in full:
        if token not in unmatched:
            return False
        unmatched.remove(token)
    for initial in initials:
        match = next((token for token in unmatched if token.startswith(initial)), None)
        if match is None:
            return False
        unmatched.remove(match)
    return len(full) + len(initials) == len(target)


def _has_initial(value: str) -> bool:
    return any(len(part) == 1 for part in normalize_name(value).split())


def _safe_json(value: Any) -> Any:
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, set):
        return sorted(value)
    return str(value)


def archive_manifest_fingerprint(players: dict[str, dict]) -> str:
    """Stable fingerprint: checkpoints are reusable only for the same archive input."""
    manifest = []
    for archive_key, item in sorted(players.items()):
        manifest.append({
            "archive_key": archive_key,
            "tour": item.get("tour"),
            "archive_player_id": item.get("archive_player_id"),
            "name": item.get("name"),
            "country_code": item.get("country_code"),
            "handedness": item.get("handedness"),
            "height_cm": item.get("height_cm"),
            "sources": sorted(item.get("sources") or []),
            "normalized_names": sorted(item.get("normalized_names") or []),
        })
    payload = json.dumps(manifest, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def ensure_backfill_checkpoint_table(conn) -> None:
    conn.execute("""
        CREATE TABLE IF NOT EXISTS tennis_player_registry_backfill_checkpoints (
            job_key text PRIMARY KEY,
            archive_fingerprint text NOT NULL,
            next_index integer NOT NULL DEFAULT 0,
            total_records integer NOT NULL,
            registered_count integer NOT NULL DEFAULT 0,
            updated_at timestamptz NOT NULL DEFAULT now()
        )
    """)
    conn.commit()


def load_backfill_checkpoint(conn, fingerprint: str, total_records: int) -> tuple[int, int]:
    job_key = "archive-player-registry-v1"
    with conn.cursor() as cur:
        cur.execute("""
            SELECT archive_fingerprint, next_index, registered_count
            FROM tennis_player_registry_backfill_checkpoints
            WHERE job_key=%s
        """, (job_key,))
        row = cur.fetchone()
        if row and row["archive_fingerprint"] == fingerprint and row["total_records"] if False else False:
            pass
    # Fetch total_records separately to keep compatibility with older checkpoint rows.
    with conn.cursor() as cur:
        cur.execute("""
            SELECT archive_fingerprint, next_index, registered_count, total_records
            FROM tennis_player_registry_backfill_checkpoints
            WHERE job_key=%s
        """, (job_key,))
        row = cur.fetchone()
        if row and row["archive_fingerprint"] == fingerprint and int(row["total_records"]) == total_records:
            next_index = max(0, min(int(row["next_index"]), total_records))
            registered_count = max(0, int(row["registered_count"]))
            LOG.info("Resuming backfill from checkpoint %d/%d (previously registered=%d)",
                     next_index, total_records, registered_count)
            return next_index, registered_count
        if row:
            LOG.warning("Archive manifest changed; resetting checkpoint to 0/%d", total_records)
        cur.execute("""
            INSERT INTO tennis_player_registry_backfill_checkpoints
                (job_key, archive_fingerprint, next_index, total_records, registered_count, updated_at)
            VALUES (%s, %s, 0, %s, 0, now())
            ON CONFLICT (job_key) DO UPDATE SET
                archive_fingerprint=EXCLUDED.archive_fingerprint,
                next_index=0,
                total_records=EXCLUDED.total_records,
                registered_count=0,
                updated_at=now()
        """, (job_key, fingerprint, total_records))
    conn.commit()
    return 0, 0


def save_backfill_checkpoint(conn, fingerprint: str, next_index: int,
                             total_records: int, registered_count: int) -> None:
    conn.execute("""
        INSERT INTO tennis_player_registry_backfill_checkpoints
            (job_key, archive_fingerprint, next_index, total_records, registered_count, updated_at)
        VALUES ('archive-player-registry-v1', %s, %s, %s, %s, now())
        ON CONFLICT (job_key) DO UPDATE SET
            archive_fingerprint=EXCLUDED.archive_fingerprint,
            next_index=EXCLUDED.next_index,
            total_records=EXCLUDED.total_records,
            registered_count=EXCLUDED.registered_count,
            updated_at=now()
    """, (fingerprint, next_index, total_records, registered_count))


def load_registry_snapshot(conn) -> dict:
    with conn.cursor() as cur:
        cur.execute("""
            SELECT id::text AS id, display_name, normalized_name,
                   birth_date::text AS birth_date, country_code, handedness,
                   height_cm, profile_url, is_verified, metadata
            FROM tennis_players
            WHERE to_jsonb(tennis_players)->>'merged_into_player_id' IS NULL
        """)
        players = cur.fetchall()
        cur.execute("""
            SELECT pi.player_id::text AS player_id, pi.provider,
                   pi.provider_player_id
            FROM tennis_player_provider_ids pi
            JOIN tennis_players p ON p.id=pi.player_id
            WHERE (pi.provider='predyktor_archive'
                   OR pi.provider LIKE 'predyktor_archive:%')
              AND to_jsonb(p)->>'merged_into_player_id' IS NULL
        """)
        provider_ids = cur.fetchall()
        cur.execute("""
            SELECT a.player_id::text AS player_id, a.alias, a.normalized_alias,
                   a.alias_type, a.confidence, a.status
            FROM tennis_player_aliases a
            JOIN tennis_players p ON p.id=a.player_id
            WHERE to_jsonb(p)->>'merged_into_player_id' IS NULL
        """)
        aliases = cur.fetchall()
        cur.execute("""
            SELECT e.id::text AS event_id, e.scheduled_at, e.tournament_name,
                   e.competition_label, e.status, e.player_a_id::text AS player_a_id,
                   e.player_b_id::text AS player_b_id,
                   pa.display_name AS player_a, pb.display_name AS player_b
            FROM tennis_events e
            LEFT JOIN tennis_players pa ON pa.id=e.player_a_id
            LEFT JOIN tennis_players pb ON pb.id=e.player_b_id
            WHERE e.scheduled_at > now()
              AND lower(COALESCE(e.status,'')) IN
                  ('scheduled','upcoming','not_started','prematch')
            ORDER BY e.scheduled_at
        """)
        active_events = cur.fetchall()

    player_by_id = {row["id"]: row for row in players}
    provider_by_id: dict[str, set[tuple[str, str]]] = defaultdict(set)
    archive_id_to_players: dict[tuple[str, str], set[str]] = defaultdict(set)
    for row in provider_ids:
        provider = str(row["provider"])
        provider_id = str(row["provider_player_id"])
        provider_by_id[row["player_id"]].add((provider, provider_id))
        archive_id_to_players[(provider, provider_id)].add(row["player_id"])

    aliases_by_player: dict[str, list[dict]] = defaultdict(list)
    for row in aliases:
        aliases_by_player[row["player_id"]].append(row)

    return {
        "players": players,
        "player_by_id": player_by_id,
        "provider_by_id": provider_by_id,
        "archive_id_to_players": archive_id_to_players,
        "aliases_by_player": aliases_by_player,
        "active_events": active_events,
    }


def classify_archive_record(archive_id: str, item: dict, snapshot: dict) -> dict:
    name = item["name"]
    normalized = normalize_name(name)
    players_by_id = snapshot["player_by_id"]
    aliases_by_player = snapshot["aliases_by_player"]

    tour = str(item.get("tour") or "ATP")
    archive_id = str(item.get("archive_player_id") or archive_id)
    namespace = f"predyktor_archive:{tour}"
    direct = sorted(snapshot["archive_id_to_players"].get((namespace, archive_id), set()))
    legacy_direct = snapshot["archive_id_to_players"].get(("predyktor_archive", archive_id), set())
    signature = exact_name_token_signature(name)
    verified_legacy = {
        owner_id for owner_id in legacy_direct
        if signature and exact_name_token_signature(
            players_by_id.get(owner_id, {}).get("normalized_name") or ""
        ) == signature
    }
    direct = sorted(set(direct) | verified_legacy)
    if len(direct) == 1:
        linked_player = players_by_id.get(direct[0])
        if linked_player and not _has_initial(linked_player.get("normalized_name") or ""):
            return {"status": "already_linked", "method": "provider_id",
                    "canonical_player_id": direct[0],
                    "canonical_name": linked_player.get("display_name")}
    elif len(direct) > 1:
        return {"status": "ambiguous", "method": "provider_id_conflict",
                "candidate_player_ids": direct}

    candidates: set[str] = set()
    initial_key = _initial_surname_key(name)
    if initial_key:
        initial, surname = initial_key
        full_tokens = surname.split()
        for player in snapshot["players"]:
            parts = normalize_name(player.get("normalized_name") or "").split()
            remaining = list(parts)
            for token in full_tokens:
                if token in remaining:
                    remaining.remove(token)
                else:
                    remaining = []
                    break
            if remaining and any(token.startswith(initial) for token in remaining):
                candidates.add(player["id"])
        # Initials remain review-only even when there is a single candidate.

    # Initials are review-only even if a short alias happens to exist.
    if not _has_initial(name):
        for candidate_name in _name_order_candidates(name):
            found = set()
            for player_id, aliases in aliases_by_player.items():
                canonical = players_by_id.get(player_id, {})
                if _has_initial(canonical.get("normalized_name") or ""):
                    continue
                if any(a.get("status") == "confirmed"
                       and a.get("normalized_alias") == candidate_name
                       for a in aliases):
                    found.add(player_id)
            if len(found) == 1:
                player_id = next(iter(found))
                return {"status": "would_link", "method": "confirmed_alias",
                        "canonical_player_id": player_id,
                        "canonical_name": players_by_id[player_id].get("display_name")}
            if len(found) > 1 and not candidates:
                candidates.update(found)

    if not candidates:
        signature = exact_name_token_signature(normalized)
        if signature:
            for player in snapshot["players"]:
                canonical = player.get("normalized_name") or ""
                if not _has_initial(canonical) and exact_name_token_signature(canonical) == signature:
                    candidates.add(player["id"])
            if len(candidates) == 1:
                player_id = next(iter(candidates))
                return {"status": "would_link", "method": "token_set_exact",
                        "canonical_player_id": player_id,
                        "canonical_name": players_by_id[player_id].get("display_name")}

    if not candidates:
        exact = [
            p["id"] for p in snapshot["players"]
            if p.get("normalized_name") == normalized and not _has_initial(p.get("normalized_name") or "")
        ]
        if len(exact) == 1:
            player_id = exact[0]
            return {"status": "would_link", "method": "exact_normalized_name",
                    "canonical_player_id": player_id,
                    "canonical_name": players_by_id[player_id].get("display_name")}
        candidates.update(exact)

    if not candidates:
        provisional = [
            p["id"] for p in snapshot["players"]
            if p.get("normalized_name") == normalized
            and (p.get("metadata") or {}).get("source") in ("predyktor_archive", f"predyktor_archive:{tour}")
            and str((p.get("metadata") or {}).get("provisional_identity", "")).lower() == "true"
        ]
        if provisional:
            player_id = provisional[0]
            return {"status": "already_linked", "method": "existing_provisional",
                    "canonical_player_id": player_id,
                    "canonical_name": players_by_id[player_id].get("display_name")}

    if candidates:
        return {"status": "ambiguous", "method": "candidate_collision",
                "candidate_player_ids": sorted(candidates),
                "candidate_names": [players_by_id[x].get("display_name") for x in sorted(candidates)]}
    if _has_initial(name):
        return {"status": "unresolved", "method": "abbreviated_name"}
    return {"status": "would_create", "method": "no_existing_identity"}


def build_archive_backfill_report(players: dict[str, dict], snapshot: dict) -> dict:
    classifications = []
    totals: dict[str, int] = defaultdict(int)
    method_counts: dict[str, int] = defaultdict(int)
    for archive_id, item in sorted(players.items()):
        resolution = classify_archive_record(archive_id, item, snapshot)
        totals[resolution["status"]] += 1
        method_counts[resolution["method"]] += 1
        classifications.append({
            "archive_player_id": item.get("archive_player_id", archive_id),
            "archive_tour": item.get("tour"),
            "archive_name": item["name"],
            "archive_sources": sorted(item["sources"]),
            "observed_name_variants": sorted(item["normalized_names"]),
            "resolution": resolution,
        })

    name_conflicts = [
        row for row in classifications
        if len(row["observed_name_variants"]) > 1
    ]
    return {
        "summary": {
            "archive_unique_players": len(players),
            "archive_unique_player_tour_ids": len(players),
            "already_linked": totals["already_linked"],
            "would_link": totals["would_link"],
            "would_create": totals["would_create"],
            "ambiguous": totals["ambiguous"],
            "unresolved": totals["unresolved"],
            "name_variant_conflicts": len(name_conflicts),
            "methods": dict(sorted(method_counts.items())),
        },
        "records": classifications,
        "name_variant_conflicts": name_conflicts,
    }


def _event_tour(label: str | None, tournament_name: str | None = None) -> str | None:
    # Provider competition_label may contain only a country/region. The
    # tournament name is the fallback source for the actual tennis tour.
    value = f"{label or ''} {tournament_name or ''}".casefold()
    if "wta" in value:
        return "WTA"
    if "challenger" in value or "atp" in value:
        return "ATP"
    return None


def build_active_event_coverage_report(snapshot: dict, indexes: dict, presence_scan: dict | None = None) -> dict:
    players_by_id = snapshot["player_by_id"]
    provider_by_id = snapshot["provider_by_id"]
    archive_id_to_players = snapshot["archive_id_to_players"]
    aliases_by_player = snapshot["aliases_by_player"]
    active_players: dict[str, dict] = {}
    for event in snapshot["active_events"]:
        for side in ("a", "b"):
            player_id = event.get(f"player_{side}_id")
            if not player_id or player_id not in players_by_id:
                continue
            active_players.setdefault(player_id, {
                "player_id": player_id,
                "display_name": players_by_id[player_id].get("display_name"),
                "events": [],
            })["events"].append({
                "event_id": event["event_id"],
                "scheduled_at": event["scheduled_at"],
                "tournament": event.get("tournament_name"),
                "competition_label": event.get("competition_label"),
            })

    player_results = []
    for player_id, active in active_players.items():
        player = players_by_id[player_id]
        metadata = player.get("metadata") or {}
        status = "missing_archive_mapping"
        method = "no_unique_archive_id"
        candidates: set[str] = set()
        identity_owner_candidates: list[dict] = []
        tours = {_event_tour(e.get("competition_label"), e.get("tournament")) for e in active["events"]}
        tours.discard(None)

        if str(metadata.get("provisional_identity", "false")).lower() == "true":
            status, method = "excluded_provisional", "provisional_identity"
        else:
            direct_provider_ids = set(provider_by_id.get(player_id, set()))
            tours = {_event_tour(e.get("competition_label"), e.get("tournament")) for e in active["events"]}
            tours.discard(None)
            selected_direct: set[str] = set()
            selected_exact: set[str] = set()
            selected_token: set[str] = set()
            identity_conflicts: dict[str, set[str]] = defaultdict(set)
            ambiguous = False

            current_signature = exact_name_token_signature(player.get("normalized_name") or "")
            def archive_owners_for(archive_id: str, tour: str) -> set[str]:
                scoped = archive_id_to_players.get((f"predyktor_archive:{tour}", archive_id), set())
                legacy = archive_id_to_players.get(("predyktor_archive", archive_id), set())
                verified_legacy = {
                    owner_id for owner_id in legacy
                    if current_signature and exact_name_token_signature(
                        players_by_id.get(owner_id, {}).get("normalized_name") or ""
                    ) == current_signature
                }
                return set(scoped) | verified_legacy

            alias_values = [player.get("normalized_name")]
            alias_values.extend(
                a.get("normalized_alias") for a in aliases_by_player.get(player_id, [])
                if a.get("status") == "confirmed"
                and a.get("alias_type") == "display_name"
                and float(a.get("confidence") or 0) >= 0.90
            )

            for tour in tours:
                index = indexes.get(tour, {})
                archive_ids = {value for values in index.values() for value in values}
                direct_ids = {
                    provider_id for provider, provider_id in direct_provider_ids
                    if provider == f"predyktor_archive:{tour}"
                }
                for provider, provider_id in direct_provider_ids:
                    if provider == "predyktor_archive":
                        legacy_owners = archive_id_to_players.get(("predyktor_archive", provider_id), set())
                        if any(
                            current_signature and exact_name_token_signature(
                                players_by_id.get(owner_id, {}).get("normalized_name") or ""
                            ) == current_signature
                            for owner_id in legacy_owners
                        ):
                            direct_ids.add(provider_id)
                direct = direct_ids.intersection(archive_ids)
                exact_alias_ids: set[str] = set()
                token_alias_ids: set[str] = set()
                token_index: dict[str, set[str]] = defaultdict(set)
                for archive_name, values in index.items():
                    signature = exact_name_token_signature(archive_name)
                    if signature:
                        token_index[signature].update(values)
                for alias in alias_values:
                    key = normalize_name(alias)
                    if key:
                        exact_alias_ids.update(index.get(key, set()))
                    signature = exact_name_token_signature(alias)
                    if signature:
                        token_alias_ids.update(token_index.get(signature, set()))

                if direct:
                    if len(direct) != 1:
                        ambiguous = True
                        candidates.update(direct)
                        continue
                    archive_id = next(iter(direct))
                    owners = archive_owners_for(archive_id, tour)
                    if owners and owners != {player_id}:
                        identity_conflicts[archive_id].update(owners)
                    else:
                        selected_direct.add(archive_id)
                    continue

                if exact_alias_ids:
                    if len(exact_alias_ids) != 1:
                        ambiguous = True
                        candidates.update(exact_alias_ids)
                        continue
                    archive_id = next(iter(exact_alias_ids))
                    owners = archive_owners_for(archive_id, tour)
                    if owners and owners != {player_id}:
                        identity_conflicts[archive_id].update(owners)
                    else:
                        selected_exact.add(archive_id)
                    continue

                if token_alias_ids:
                    if len(token_alias_ids) != 1:
                        ambiguous = True
                        candidates.update(token_alias_ids)
                        continue
                    archive_id = next(iter(token_alias_ids))
                    owners = archive_owners_for(archive_id, tour)
                    if owners and owners != {player_id}:
                        identity_conflicts[archive_id].update(owners)
                    else:
                        selected_token.add(archive_id)

            selected = selected_direct | selected_exact | selected_token
            if identity_conflicts:
                status, method, candidates = (
                    "identity_conflict",
                    "archive_id_claimed_by_other_canonical_profile",
                    set(identity_conflicts),
                )
                current_signature = exact_name_token_signature(player.get("normalized_name") or "")
                if current_signature:
                    for archive_id in sorted(identity_conflicts):
                        for owner_id in sorted(identity_conflicts[archive_id]):
                            owner = players_by_id.get(owner_id) or {}
                            owner_signature = exact_name_token_signature(owner.get("normalized_name") or "")
                            if owner_id != player_id and owner_signature == current_signature:
                                identity_owner_candidates.append({
                                    "archive_player_id": archive_id,
                                    "canonical_player_id": owner_id,
                                    "canonical_name": owner.get("display_name"),
                                    "match_rule": "exact_full_token_set",
                                })
                if len(identity_owner_candidates) == 1:
                    method = "duplicate_canonical_profile_exact_token_order"
                    for candidate in identity_owner_candidates:
                        owner = players_by_id.get(candidate["canonical_player_id"]) or {}
                        candidate["active_profile_evidence"] = {
                            "player_id": player_id,
                            "display_name": player.get("display_name"),
                            "birth_date": player.get("birth_date"),
                            "country_code": player.get("country_code"),
                            "handedness": player.get("handedness"),
                            "height_cm": player.get("height_cm"),
                            "profile_url": player.get("profile_url"),
                            "is_verified": player.get("is_verified"),
                            "provider_ids": sorted(
                                f"{provider}:{provider_id}"
                                for provider, provider_id in provider_by_id.get(player_id, set())
                            ),
                        }
                        candidate["canonical_profile_evidence"] = {
                            "player_id": owner.get("id"),
                            "display_name": owner.get("display_name"),
                            "birth_date": owner.get("birth_date"),
                            "country_code": owner.get("country_code"),
                            "handedness": owner.get("handedness"),
                            "height_cm": owner.get("height_cm"),
                            "profile_url": owner.get("profile_url"),
                            "is_verified": owner.get("is_verified"),
                            "provider_ids": sorted(
                                f"{provider}:{provider_id}"
                                for provider, provider_id in provider_by_id.get(candidate["canonical_player_id"], set())
                            ),
                        }
            elif ambiguous or len(selected) > 1:
                status, method = "ambiguous", "tour_scoped_archive_alias"
                candidates.update(selected)
            elif len(selected) == 1:
                status = "resolved"
                if selected_direct:
                    method = "direct_provider_id"
                elif selected_exact:
                    method = "exact_confirmed_alias"
                else:
                    method = "exact_token_order_alias"
                candidates = selected
            elif not ambiguous:
                status, method = "missing_archive_mapping", "no_unique_archive_id"

        presence = None
        if presence_scan is not None:
            names = [player.get("display_name"), player.get("normalized_name")]
            names.extend(
                a.get("alias") or a.get("normalized_alias")
                for a in aliases_by_player.get(player_id, [])
                if a.get("status") == "confirmed"
            )
            presence = audit_player_presence(presence_scan, names, tours)
            if presence["status"] == "POSSIBLE_ARCHIVE_MATCH":
                candidates.update(presence.get("candidate_archive_ids", []))
            if status == "resolved":
                status = "FOUND_AND_MATCHED"
            elif status in ("identity_conflict", "ambiguous"):
                # Preserve the stronger identity safety classification.
                pass
            elif presence["status"] == "FOUND_IN_ARCHIVE":
                status = "FOUND_BUT_UNMATCHED"
            elif presence["status"] == "POSSIBLE_ARCHIVE_MATCH":
                status = "ambiguous"
                method = "possible_archive_name_variant_requires_review"
                candidates.update(presence.get("candidate_archive_ids", []))
            elif presence["status"] == "INSUFFICIENT_NAME_SIGNAL":
                status = "ambiguous"
                method = "insufficient_name_signal_requires_review"
            elif presence["status"] == "NOT_FOUND_IN_ARCHIVE":
                status = "NOT_FOUND_IN_ARCHIVE"
            elif presence["status"] == "INSUFFICIENT_NAME_SIGNAL":
                status = "INSUFFICIENT_NAME_SIGNAL"
            else:
                status = "ARCHIVE_SCAN_INCOMPLETE"

        player_results.append({
            **active,
            "status": status,
            "presence_audit": presence,
            "candidate_canonical_profiles": identity_owner_candidates,
            "method": method,
            "candidate_archive_ids": sorted(candidates),
        })

    # Two canonical profiles must not resolve to the same archive ID through aliases.
    alias_owners: dict[str, set[str]] = defaultdict(set)
    for player in player_results:
        if player["status"] in ("resolved", "FOUND_AND_MATCHED") and player["method"] != "direct_provider_id":
            for archive_id in player["candidate_archive_ids"]:
                alias_owners[archive_id].add(player["player_id"])
    for player in player_results:
        if player["status"] not in ("resolved", "FOUND_AND_MATCHED") or player["method"] == "direct_provider_id":
            continue
        archive_id = player["candidate_archive_ids"][0]
        if len(alias_owners[archive_id]) > 1:
            player["status"] = "ambiguous"
            player["method"] = "duplicate_canonical_alias_claim"
            current = players_by_id.get(player["player_id"], {})
            signature = exact_name_token_signature(current.get("normalized_name") or "")
            if signature:
                duplicate_profiles = []
                for owner_id in sorted(alias_owners[archive_id] - {player["player_id"]}):
                    owner = players_by_id.get(owner_id) or {}
                    if exact_name_token_signature(owner.get("normalized_name") or "") == signature:
                        duplicate_profiles.append({
                            "archive_player_id": archive_id,
                            "canonical_player_id": owner_id,
                            "canonical_name": owner.get("display_name"),
                            "match_rule": "exact_full_token_set",
                        })
                if len(duplicate_profiles) == 1:
                    player["method"] = "duplicate_canonical_profile_exact_token_order"
                    player["candidate_canonical_profiles"] = duplicate_profiles

    result_by_id = {p["player_id"]: p for p in player_results}
    missing = [p for p in player_results if p["status"] not in ("resolved", "FOUND_AND_MATCHED")]
    missing_events = []
    for event in snapshot["active_events"]:
        a = result_by_id.get(event.get("player_a_id"))
        b = result_by_id.get(event.get("player_b_id"))
        if not a or not b or a["status"] not in ("resolved", "FOUND_AND_MATCHED") or b["status"] not in ("resolved", "FOUND_AND_MATCHED"):
            missing_events.append({
                "event_id": event["event_id"],
                "scheduled_at": event["scheduled_at"],
                "tournament": event.get("tournament_name"),
                "competition_label": event.get("competition_label"),
                "player_a": event.get("player_a"),
                "player_b": event.get("player_b"),
                "player_a_resolution": a["status"] if a else "missing_profile",
                "player_b_resolution": b["status"] if b else "missing_profile",
            })

    return {
        "summary": {
            "upcoming_events": len(snapshot["active_events"]),
            "unique_active_players": len(active_players),
            "resolved_active_players": len(player_results) - len(missing),
            "missing_or_ambiguous_active_players": len(missing),
            "events_with_at_least_one_unresolved_player": len(missing_events),
            "active_players_by_status": {
                status: sum(1 for p in player_results if p["status"] == status)
                for status in sorted({p["status"] for p in player_results})
            },
        },
        "players": player_results,
        "events_with_unresolved_players": missing_events,
    }


def build_merge_candidate_evidence_report(snapshot: dict, candidate_path: Path) -> dict:
    """Expose profile-level facts for human review; never approve or merge."""
    if not candidate_path.exists():
        return {"status": "candidate_file_missing", "candidates": []}
    source = json.loads(candidate_path.read_text(encoding="utf-8"))
    players_by_id = snapshot["player_by_id"]
    provider_by_id = snapshot["provider_by_id"]
    aliases_by_player = snapshot["aliases_by_player"]
    active_event_counts: dict[str, int] = defaultdict(int)
    active_event_details: dict[str, list[dict]] = defaultdict(list)
    for event in snapshot["active_events"]:
        player_a_id = str(event.get("player_a_id") or "")
        player_b_id = str(event.get("player_b_id") or "")
        if player_a_id:
            active_event_counts[player_a_id] += 1
            active_event_details[player_a_id].append({
                "event_id": event.get("event_id"),
                "scheduled_at": event.get("scheduled_at"),
                "tournament": event.get("tournament_name") or event.get("tournament"),
                "competition_label": event.get("competition_label"),
                "opponent": event.get("player_b"),
                "opponent_player_id": player_b_id or None,
            })
        if player_b_id:
            active_event_counts[player_b_id] += 1
            active_event_details[player_b_id].append({
                "event_id": event.get("event_id"),
                "scheduled_at": event.get("scheduled_at"),
                "tournament": event.get("tournament_name") or event.get("tournament"),
                "competition_label": event.get("competition_label"),
                "opponent": event.get("player_a"),
                "opponent_player_id": player_a_id or None,
            })

    def profile_evidence(player_id: str) -> dict | None:
        player = players_by_id.get(player_id)
        if not player:
            return None
        return {
            "player_id": player_id,
            "display_name": player.get("display_name"),
            "normalized_name": player.get("normalized_name"),
            "birth_date": player.get("birth_date"),
            "country_code": player.get("country_code"),
            "handedness": player.get("handedness"),
            "height_cm": player.get("height_cm"),
            "profile_url": player.get("profile_url"),
            "is_verified": player.get("is_verified"),
            "metadata": player.get("metadata") or {},
            "provider_ids": sorted(
                f"{provider}:{provider_id}"
                for provider, provider_id in provider_by_id.get(player_id, set())
            ),
            "aliases": sorted(
                [{
                    "alias": alias.get("alias"),
                    "normalized_alias": alias.get("normalized_alias"),
                    "alias_type": alias.get("alias_type"),
                    "status": alias.get("status"),
                } for alias in aliases_by_player.get(player_id, [])],
                key=lambda item: (item["normalized_alias"] or "", item["alias_type"] or ""),
            ),
            "upcoming_event_references": active_event_counts.get(player_id, 0),
            "upcoming_events": active_event_details.get(player_id, []),
        }

    output = []
    for candidate in source.get("candidates", []):
        survivor = profile_evidence(candidate["survivor_player_id"])
        duplicate = profile_evidence(candidate["duplicate_player_id"])
        event_correlations = []
        if survivor and duplicate:
            for survivor_event in survivor["upcoming_events"]:
                for duplicate_event in duplicate["upcoming_events"]:
                    survivor_opponent_id = survivor_event.get("opponent_player_id")
                    duplicate_opponent_id = duplicate_event.get("opponent_player_id")
                    survivor_tournament = normalize_name(survivor_event.get("tournament") or "")
                    duplicate_tournament = normalize_name(duplicate_event.get("tournament") or "")
                    shared_tournament_tokens = sorted(
                        set(survivor_tournament.split()) & set(duplicate_tournament.split())
                    )
                    survivor_date = str(survivor_event.get("scheduled_at") or "")[:10]
                    duplicate_date = str(duplicate_event.get("scheduled_at") or "")[:10]
                    survivor_source = (survivor.get("metadata") or {}).get("source")
                    duplicate_source = (duplicate.get("metadata") or {}).get("source")
                    if (
                        survivor_source and duplicate_source
                        and survivor_source != duplicate_source
                        and survivor_opponent_id
                        and survivor_opponent_id == duplicate_opponent_id
                        and survivor_date and duplicate_date
                        and shared_tournament_tokens
                        and abs(
                            (date.fromisoformat(survivor_date) - date.fromisoformat(duplicate_date)).days
                        ) <= 1
                    ):
                        event_correlations.append({
                            "survivor_event_id": survivor_event.get("event_id"),
                            "duplicate_event_id": duplicate_event.get("event_id"),
                            "shared_opponent_player_id": survivor_opponent_id,
                            "opponent": survivor_event.get("opponent"),
                            "survivor_tournament": survivor_event.get("tournament"),
                            "duplicate_tournament": duplicate_event.get("tournament"),
                            "survivor_scheduled_at": survivor_event.get("scheduled_at"),
                            "duplicate_scheduled_at": duplicate_event.get("scheduled_at"),
                            "shared_tournament_tokens": shared_tournament_tokens,
                            "survivor_provider_source": survivor_source,
                            "duplicate_provider_source": duplicate_source,
                            "evidence_class": "cross_provider_same_opponent_event",
                        })
        conflicts = {}
        matching = {}
        missing = []
        if survivor and duplicate:
            for field in ("birth_date", "country_code", "handedness", "height_cm"):
                left, right = survivor.get(field), duplicate.get(field)
                if left is None or right is None:
                    missing.append(field)
                elif str(left).strip().upper() == str(right).strip().upper():
                    matching[field] = left
                else:
                    conflicts[field] = {"survivor": left, "duplicate": right}
        status = (
            "profile_missing" if not survivor or not duplicate
            else "blocked_biographical_conflict" if conflicts
            else "needs_independent_evidence"
        )
        output.append({
            **candidate,
            "survivor_profile": survivor,
            "duplicate_profile": duplicate,
            "cross_provider_event_correlations": event_correlations,
            "cross_provider_event_correlation_count": len(event_correlations),
            "corroboration_level": (
                "cross_provider_same_opponent_event"
                if event_correlations else
                "single_provider_event_only"
                if duplicate and duplicate.get("upcoming_events") else
                "name_only_no_event_corroboration"
            ),
            "manual_review_recommendation": (
                "Verify official player profile and tournament draw before any approval; cross-provider event records corroborate the same opponent."
                if event_correlations else
                "Verify the single-provider event against an official tournament draw; do not merge on name alone."
                if duplicate and duplicate.get("upcoming_events") else
                "Name-only candidate. Keep profiles separate until independent identity evidence is available."
            ),
            "matching_biographical_fields": matching,
            "conflicting_biographical_fields": conflicts,
            "missing_biographical_fields": missing,
            "review_status": status,
            "automatic_merge_allowed": False,
        })
    return {
        "status": "review_only",
        "source": source.get("source"),
        "candidates": output,
    }


def run_read_only_dry_run(players: dict[str, dict], indexes: dict, report_path: Path, presence_scan: dict | None = None) -> int:
    dsn = os.environ.get("NEON_DATABASE_URL") or os.environ.get("DATABASE_URL")
    if not dsn:
        raise RuntimeError("Missing NEON_DATABASE_URL")
    with psycopg.connect(dsn, row_factory=dict_row, connect_timeout=30) as conn:
        with conn.transaction():
            conn.execute("SET TRANSACTION READ ONLY")
            snapshot = load_registry_snapshot(conn)
            archive_report = build_archive_backfill_report(players, snapshot)
            active_report = build_active_event_coverage_report(snapshot, indexes, presence_scan)
            merge_candidate_report = build_merge_candidate_evidence_report(
                snapshot, ROOT / "reports" / "player-identity-merge-candidates.json"
            )

    report = {
        "generated_at": datetime.now().astimezone().isoformat(),
        "mode": "read_only_dry_run",
        "database_mutations": False,
        "archive_scan": presence_scan.get("summary") if presence_scan else None,
        "archive_scan_manifest": presence_scan.get("manifest") if presence_scan else None,
        "interpretation": {
            "FOUND_AND_MATCHED": "The player occurs in the relevant CSV archive and resolves to one canonical identity.",
            "FOUND_BUT_UNMATCHED": "The player occurs in the CSV archive, but the current identity matcher cannot safely resolve it; prediction is blocked.",
            "NOT_FOUND_IN_ARCHIVE": "No exact, full-token-order or high-similarity review candidate was found after every expected archive CSV was scanned successfully. This is absence under the current known-name search rules, not proof against an unknown alias or transliteration.",
            "POSSIBLE_ARCHIVE_MATCH": "A high-similarity archive-name candidate exists; it is for manual review only and is never auto-linked.",
            "INSUFFICIENT_NAME_SIGNAL": "The available name is too abbreviated to conclude that the player is absent.",
            "ARCHIVE_SCAN_INCOMPLETE": "At least one expected archive folder/file or row could not be fully scanned; absence cannot be concluded.",
            "POSSIBLE_ARCHIVE_MATCH": "A high-similarity archive name was found. This is a review candidate only and must never be auto-linked.",
            "INSUFFICIENT_NAME_SIGNAL": "The supplied name is abbreviated or too short to conclude absence; prediction remains blocked.",
            "ambiguous": "The existing upsert path creates a separate provisional identity and a pending review record; it does not merge candidate profiles.",
            "unresolved": "Abbreviated names without a unique candidate are skipped by the existing upsert path.",
            "would_create": "The existing upsert path would create a new canonical player profile.",
        },
        "archive_backfill": archive_report,
        "active_event_coverage": active_report,
        "merge_candidate_evidence": merge_candidate_report,
    }
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2, default=_safe_json), encoding="utf-8")
    print(json.dumps({
        "mode": report["mode"],
        "database_mutations": False,
        "report_path": str(report_path),
        "archive_backfill": archive_report["summary"],
        "active_event_coverage": active_report["summary"],
        "merge_candidate_evidence": {
            "status": merge_candidate_report["status"],
            "candidates": len(merge_candidate_report.get("candidates", [])),
            "automatic_merge_allowed": False,
        },
    }, ensure_ascii=False, indent=2))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Backfill the central tennis player registry from match archives")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true",
                      help="Read Neon registry and simulate backfill resolution without writing (default)")
    mode.add_argument("--apply", action="store_true",
                      help="Write archive identities to Neon; requires explicit opt-in")
    parser.add_argument("--report-json", default="reports/player-registry-dry-run.json",
                        help="JSON report path used by --dry-run")
    args = parser.parse_args()
    players, indexes = collect_archive_players()
    if not args.apply:
        presence_scan = scan_archive_csvs(ROOT)
        report_path = Path(args.report_json)
        if not report_path.is_absolute():
            report_path = ROOT / report_path
        return run_read_only_dry_run(players, indexes, report_path, presence_scan)

    dsn = os.environ.get("NEON_DATABASE_URL") or os.environ.get("DATABASE_URL")
    if not dsn:
        raise RuntimeError("Missing NEON_DATABASE_URL")
    batch_size = int(os.environ.get("PLAYER_REGISTRY_BATCH_SIZE", "25"))
    if not 1 <= batch_size <= 500:
        raise ValueError("PLAYER_REGISTRY_BATCH_SIZE must be between 1 and 500")

    fingerprint = archive_manifest_fingerprint(players)
    with psycopg.connect(dsn, row_factory=dict_row, connect_timeout=30) as conn:
        # Bound lock/query waits; each committed batch and its checkpoint are atomic.
        conn.execute("SET lock_timeout = '30s'")
        conn.execute("SET statement_timeout = '120s'")
        conn.commit()
        ensure_backfill_checkpoint_table(conn)
        start_index, registered_total = load_backfill_checkpoint(
            conn, fingerprint, len(players)
        )
        with conn.cursor() as cur:
            for index, (source_id, item) in enumerate(players.items(), 1):
                if index <= start_index:
                    continue
                player_id = upsert_player(
                    cur, item["name"], provider=f"predyktor_archive:{item['tour']}",
                    provider_player_id=item.get("archive_player_id", source_id), provider_name=item["name"],
                    metadata={"archive_sources": sorted(item["sources"])},
                )
                if player_id:
                    cur.execute(
                        """UPDATE tennis_players SET
                             country_code=COALESCE(country_code,%s),
                             handedness=COALESCE(handedness,%s),
                             height_cm=COALESCE(height_cm,%s),
                             updated_at=now()
                           WHERE id=%s""",
                        (item["country_code"], item["handedness"],
                         item["height_cm"], player_id),
                    )
                    registered_total += 1

                if index % batch_size == 0 or index == len(players):
                    save_backfill_checkpoint(
                        conn, fingerprint, index, len(players), registered_total
                    )
                    conn.commit()
                    LOG.info(
                        "Backfill progress: %d/%d archive players scanned; %d registered; checkpoint committed",
                        index, len(players), registered_total,
                    )
        if start_index == len(players):
            LOG.info("Backfill already complete for this archive manifest; no records to process")
    print({"archive_players": len(players), "registered_total": registered_total,
           "resumed_from": start_index, "batch_size": batch_size,
           "archive_fingerprint": fingerprint})
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    raise SystemExit(main())
