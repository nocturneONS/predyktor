"""Fail-closed, auditable canonical tennis-player identity merges.

This module deliberately separates planning from execution. Name similarity is
never an approval signal. Execution requires explicit human evidence and runs
inside the caller's transaction.
"""
from __future__ import annotations

import re
import unicodedata
from typing import Any

from psycopg import sql
from psycopg.types.json import Jsonb


def normalize_name(value: object) -> str:
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).casefold()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", text).split())


def full_name_token_signature(value: object) -> str | None:
    tokens = normalize_name(value).split()
    if len(tokens) < 2 or any(len(token) < 2 for token in tokens):
        return None
    return " ".join(sorted(tokens))


def validate_merge_approval(approval: dict | None, *, survivor_id: str | None = None, duplicate_id: str | None = None) -> None:
    """Require explicit review and two independent evidence classes."""
    if not isinstance(approval, dict):
        raise ValueError("A human-approved merge record is required")
    if not str(approval.get("reviewer") or "").strip():
        raise ValueError("approval.reviewer is required")
    if not str(approval.get("reason") or "").strip():
        raise ValueError("approval.reason is required")
    if survivor_id and str(approval.get("survivor_player_id") or "") != survivor_id:
        raise ValueError("Approval survivor_player_id does not match the merge plan")
    if duplicate_id and str(approval.get("merged_player_id") or "") != duplicate_id:
        raise ValueError("Approval merged_player_id does not match the merge plan")
    evidence = approval.get("evidence")
    if not isinstance(evidence, list):
        raise ValueError("approval.evidence must be a list")
    kinds = {
        str(item.get("kind") or "").strip()
        for item in evidence
        if isinstance(item, dict) and str(item.get("reference") or "").strip()
    }
    allowed = {
        "official_player_profile",
        "birth_date",
        "provider_identity_crosswalk",
        "manual_confirmation",
        "verified_tournament_record",
    }
    if len(kinds & allowed) < 2:
        raise ValueError(
            "At least two independent evidence classes with references are required; "
            "name similarity alone is insufficient"
        )


def build_merge_plan(
    survivor: dict,
    duplicate: dict,
    *,
    foreign_key_columns: list[dict],
    self_match_event_count: int = 0,
    provider_identity_conflicts: list[dict] | None = None,
) -> dict:
    survivor_id = str(survivor.get("id") or "")
    duplicate_id = str(duplicate.get("id") or "")
    if not survivor_id or not duplicate_id or survivor_id == duplicate_id:
        raise ValueError("Survivor and duplicate must be two distinct player IDs")
    if survivor.get("merged_into_player_id"):
        raise ValueError("Survivor is already merged; resolve the chain first")
    if duplicate.get("merged_into_player_id"):
        if str(duplicate["merged_into_player_id"]) == survivor_id:
            return {
                "status": "already_merged",
                "survivor_player_id": survivor_id,
                "merged_player_id": duplicate_id,
                "reference_updates": {},
            }
        raise ValueError("Duplicate profile is already merged into another player")

    survivor_signature = full_name_token_signature(survivor.get("normalized_name") or survivor.get("display_name"))
    duplicate_signature = full_name_token_signature(duplicate.get("normalized_name") or duplicate.get("display_name"))
    if not survivor_signature or survivor_signature != duplicate_signature:
        raise ValueError("Profiles do not have the same complete token signature")

    for field in ("birth_date", "handedness", "country_code", "height_cm"):
        left, right = survivor.get(field), duplicate.get(field)
        if left is None or right is None:
            continue
        if field == "country_code":
            left, right = str(left).strip().upper(), str(right).strip().upper()
        if str(left) != str(right):
            raise ValueError(f"Conflicting verified identity attribute: {field}")

    conflicts = provider_identity_conflicts or []
    if conflicts:
        raise ValueError("Provider identity collision prevents a safe merge")
    if self_match_event_count:
        raise ValueError("Merge would turn an existing event into a player-vs-self event")

    return {
        "status": "ready_for_approval",
        "survivor_player_id": survivor_id,
        "merged_player_id": duplicate_id,
        "survivor_name": survivor.get("display_name"),
        "merged_name": duplicate.get("display_name"),
        "name_token_signature": survivor_signature,
        "foreign_key_columns": foreign_key_columns,
        "reference_tables": [
            f"{item['table_schema']}.{item['table_name']}.{item['column_name']}"
            for item in foreign_key_columns
            if not (
                item["table_schema"] == "public"
                and item["table_name"] == "tennis_players"
                and item["column_name"] == "merged_into_player_id"
            )
        ],
    }


def _fetch_player(cur, player_id: str, *, lock: bool = False) -> dict:
    lock_clause = " FOR UPDATE" if lock else ""
    cur.execute(
        """SELECT id::text AS id, display_name, normalized_name,
                  birth_date::text AS birth_date, country_code, handedness,
                  height_cm, merged_into_player_id::text AS merged_into_player_id
           FROM tennis_players WHERE id=%s::uuid""" + lock_clause,
        (player_id,),
    )
    row = cur.fetchone()
    if not row:
        raise ValueError(f"Player profile does not exist: {player_id}")
    return dict(row)


def _foreign_key_columns(cur) -> list[dict]:
    cur.execute(
        """SELECT ns.nspname AS table_schema, rel.relname AS table_name,
                  att.attname AS column_name
           FROM pg_constraint con
           JOIN pg_class rel ON rel.oid=con.conrelid
           JOIN pg_namespace ns ON ns.oid=rel.relnamespace
           JOIN pg_attribute att
             ON att.attrelid=con.conrelid AND att.attnum=con.conkey[1]
           JOIN pg_class target ON target.oid=con.confrelid
           JOIN pg_namespace target_ns ON target_ns.oid=target.relnamespace
           JOIN pg_attribute target_att
             ON target_att.attrelid=target.oid AND target_att.attnum=con.confkey[1]
           WHERE con.contype='f'
             AND target_ns.nspname='public'
             AND target.relname='tennis_players'
             AND target_att.attname='id'
             AND array_length(con.conkey,1)=1
           ORDER BY ns.nspname, rel.relname, att.attname"""
    )
    return [dict(row) for row in cur.fetchall()]


def _unsupported_foreign_keys(cur) -> list[dict]:
    cur.execute(
        """SELECT ns.nspname AS table_schema, rel.relname AS table_name,
                  con.conname AS constraint_name,
                  array_length(con.conkey,1) AS column_count
           FROM pg_constraint con
           JOIN pg_class rel ON rel.oid=con.conrelid
           JOIN pg_namespace ns ON ns.oid=rel.relnamespace
           JOIN pg_class target ON target.oid=con.confrelid
           JOIN pg_namespace target_ns ON target_ns.oid=target.relnamespace
           WHERE con.contype='f'
             AND target_ns.nspname='public'
             AND target.relname='tennis_players'
             AND array_length(con.conkey,1) <> 1
           ORDER BY ns.nspname, rel.relname, con.conname"""
    )
    return [dict(row) for row in cur.fetchall()]


def _provider_identity_conflicts(cur, survivor_id: str, duplicate_id: str) -> list[dict]:
    cur.execute(
        """SELECT d.provider, d.provider_player_id
           FROM tennis_player_provider_ids d
           JOIN tennis_player_provider_ids s
             ON s.provider=d.provider
            AND s.provider_player_id=d.provider_player_id
           WHERE d.player_id=%s::uuid AND s.player_id=%s::uuid""",
        (duplicate_id, survivor_id),
    )
    return [dict(row) for row in cur.fetchall()]


def _self_match_event_count(cur, survivor_id: str, duplicate_id: str) -> int:
    cur.execute(
        """SELECT count(*) AS n FROM tennis_events
           WHERE (player_a_id=%s::uuid AND player_b_id=%s::uuid)
              OR (player_a_id=%s::uuid AND player_b_id=%s::uuid)""",
        (survivor_id, duplicate_id, duplicate_id, survivor_id),
    )
    return int(cur.fetchone()["n"])


def plan_player_identity_merge(cur, survivor_id: str, duplicate_id: str, *, lock: bool = False) -> dict:
    """Read-only preflight. It does not update or insert any application rows."""
    survivor_id, duplicate_id = str(survivor_id), str(duplicate_id)
    if survivor_id == duplicate_id:
        raise ValueError("Cannot merge a player into itself")
    if lock:
        cur.execute(
            "SELECT pg_advisory_xact_lock(hashtext(%s), hashtext(%s))",
            ("player-identity-merge", "|".join(sorted((survivor_id, duplicate_id)))),
        )
        # Lock both profile rows in a deterministic order to avoid deadlocks
        # when two concurrent operations attempt overlapping merge pairs.
        cur.execute(
            """SELECT id FROM tennis_players
               WHERE id = ANY(%s::uuid[])
               ORDER BY id
               FOR UPDATE""",
            (sorted((survivor_id, duplicate_id)),),
        )
        locked_ids = {str(row["id"]) for row in cur.fetchall()}
        if locked_ids != {survivor_id, duplicate_id}:
            raise ValueError("One or both player profiles disappeared during merge preflight")
    survivor = _fetch_player(cur, survivor_id)
    duplicate = _fetch_player(cur, duplicate_id)
    unsupported = _unsupported_foreign_keys(cur)
    if unsupported:
        raise ValueError(f"Unsupported composite foreign keys prevent a safe merge: {unsupported}")
    return build_merge_plan(
        survivor,
        duplicate,
        foreign_key_columns=_foreign_key_columns(cur),
        self_match_event_count=_self_match_event_count(cur, survivor_id, duplicate_id),
        provider_identity_conflicts=_provider_identity_conflicts(cur, survivor_id, duplicate_id),
    )


def merge_player_identity(
    cur,
    survivor_id: str,
    duplicate_id: str,
    *,
    approval: dict,
    apply: bool = False,
) -> dict:
    """Plan by default; apply only when explicitly requested with human evidence.

    The caller owns transaction commit/rollback. Any SQL error must roll back
    the complete transaction; partial merges are not supported.
    """
    plan = plan_player_identity_merge(cur, survivor_id, duplicate_id, lock=apply)
    if plan["status"] == "already_merged":
        return plan
    if not apply:
        approval_validated = False
        if approval:
            validate_merge_approval(approval, survivor_id=plan['survivor_player_id'], duplicate_id=plan['merged_player_id'])
            approval_validated = True
        return {
            **plan,
            "status": "dry_run",
            "approval_validated": approval_validated,
            "approval_required_for_apply": True,
        }
    validate_merge_approval(approval, survivor_id=plan['survivor_player_id'], duplicate_id=plan['merged_player_id'])

    survivor_id = plan["survivor_player_id"]
    duplicate_id = plan["merged_player_id"]
    reference_updates: dict[str, int] = {}

    # Remove only duplicate alias rows that would violate the survivor's
    # natural uniqueness key. All non-conflicting aliases are retained.
    cur.execute(
        """DELETE FROM tennis_player_aliases d
           USING tennis_player_aliases s
           WHERE d.player_id=%s::uuid AND s.player_id=%s::uuid
             AND d.provider IS NOT DISTINCT FROM s.provider
             AND d.normalized_alias=s.normalized_alias
             AND d.alias_type=s.alias_type""",
        (duplicate_id, survivor_id),
    )
    reference_updates["public.tennis_player_aliases.deduplicated"] = cur.rowcount

    # Update every single-column FK referencing tennis_players.id, not only
    # the tables known when this code was first written.
    for item in plan["foreign_key_columns"]:
        schema, table, column = (
            item["table_schema"], item["table_name"], item["column_name"]
        )
        if schema == "public" and table == "tennis_players" and column == "merged_into_player_id":
            continue
        if schema == "public" and table == "tennis_player_aliases" and column == "player_id":
            pass  # deduplication above makes this update conflict-free
        cur.execute(
            sql.SQL("UPDATE {}.{} SET {}=%s::uuid WHERE {}=%s::uuid").format(
                sql.Identifier(schema), sql.Identifier(table),
                sql.Identifier(column), sql.Identifier(column),
            ),
            (survivor_id, duplicate_id),
        )
        reference_updates[f"{schema}.{table}.{column}"] = cur.rowcount

    # Review queue stores candidate IDs as JSON rather than FK columns.
    cur.execute(
        """UPDATE tennis_player_identity_review r
           SET candidate_player_ids = (
               SELECT COALESCE(jsonb_agg(to_jsonb(candidate_id) ORDER BY candidate_id), '[]'::jsonb)
               FROM (
                   SELECT DISTINCT CASE WHEN value=%s THEN %s ELSE value END AS candidate_id
                   FROM jsonb_array_elements_text(r.candidate_player_ids)
               ) candidates
           ),
           updated_at=now()
           WHERE r.candidate_player_ids ? %s""",
        (duplicate_id, survivor_id, duplicate_id),
    )
    reference_updates["public.tennis_player_identity_review.candidate_player_ids"] = cur.rowcount

    cur.execute(
        """INSERT INTO tennis_player_identity_merges
           (survivor_player_id, merged_player_id, survivor_name, merged_name,
            name_token_signature, approval, reference_updates)
           VALUES (%s::uuid,%s::uuid,%s,%s,%s,%s,%s)
           RETURNING id""",
        (
            survivor_id, duplicate_id, plan["survivor_name"], plan["merged_name"],
            plan["name_token_signature"], Jsonb(approval), Jsonb(reference_updates),
        ),
    )
    merge_audit_id = cur.fetchone()["id"]

    # Preserve verified profile facts that the surviving canonical row lacks.
    cur.execute(
        """UPDATE tennis_players survivor
           SET birth_date=COALESCE(survivor.birth_date, duplicate.birth_date),
               country_code=COALESCE(survivor.country_code, duplicate.country_code),
               handedness=COALESCE(survivor.handedness, duplicate.handedness),
               height_cm=COALESCE(survivor.height_cm, duplicate.height_cm),
               profile_url=COALESCE(survivor.profile_url, duplicate.profile_url),
               is_verified=(survivor.is_verified OR duplicate.is_verified),
               updated_at=now()
           FROM tennis_players duplicate
           WHERE survivor.id=%s::uuid AND duplicate.id=%s::uuid""",
        (survivor_id, duplicate_id),
    )

    cur.execute(
        """UPDATE tennis_players
           SET merged_into_player_id=%s::uuid,
               metadata=metadata || jsonb_build_object(
                   'merged_into_player_id', %s,
                   'identity_merge_audit_id', %s
               ),
               updated_at=now()
           WHERE id=%s::uuid AND merged_into_player_id IS NULL""",
        (survivor_id, survivor_id, merge_audit_id, duplicate_id),
    )
    if cur.rowcount != 1:
        raise RuntimeError("Merge tombstone was not written exactly once")

    return {
        **plan,
        "status": "merged_in_transaction",
        "merge_audit_id": merge_audit_id,
        "reference_updates": reference_updates,
    }
