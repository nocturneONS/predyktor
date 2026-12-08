#!/usr/bin/env python3
"""Download, parse and conservatively reconcile weekly ATP/WTA singles rankings."""
from __future__ import annotations

import json
import logging
import os
import re
import sys
import unicodedata
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Iterable

import psycopg
import requests
from psycopg.rows import dict_row

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "data" / "rankings"
SOURCES = {
    "ATP": "https://www.protennislive.com/posting/ramr/singles_entry_numerical.pdf",
    "WTA": "https://wtafiles.wtatennis.com/pdf/rankings/Singles_Numeric.pdf",
}
LOG = logging.getLogger("ranking_sync")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")


def normalize_name(value: object) -> str:
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).casefold()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", text).split())


def token_signature(value: object) -> str:
    tokens = normalize_name(value).split()
    if len(tokens) < 2 or any(len(token) < 2 for token in tokens):
        return ""
    return " ".join(sorted(tokens))


def display_name(raw: str) -> str:
    raw = re.sub(r"\s+", " ", raw.strip())
    if "," in raw:
        surname, given = (part.strip() for part in raw.split(",", 1))
        raw = f"{given} {surname}"
    return raw.title()


def extract_pdf_text(content: bytes) -> str:
    try:
        from pypdf import PdfReader
        from io import BytesIO
        return "\n".join(page.extract_text() or "" for page in PdfReader(BytesIO(content)).pages)
    except Exception as exc:
        raise RuntimeError(f"Unable to extract ranking PDF text: {exc}") from exc


def parse_atp(text: str) -> tuple[str, list[dict]]:
    date_match = re.search(r"Rankings Date:\s*([A-Za-z]{3}\s+\d{1,2},\s+\d{4})", text)
    if not date_match:
        date_match = re.search(r"Rankings Date:[\\s\\S]{0,400}?([A-Za-z]{3}\\s+\\d{1,2},\\s+\\d{4})", text)
    if not date_match:
        raise ValueError(f"ATP ranking date not found; extracted PDF text starts with {text[:800]!r}")
    ranking_date = datetime.strptime(date_match.group(1), "%b %d, %Y").date().isoformat()
    rows = []
    pattern = re.compile(r"^\s*(\d{1,4})\s+(.+?)\s+(?:\(([A-Z]{3})\)\s+)?(\d{1,6})\s+", re.M)
    for match in pattern.finditer(text):
        rank, raw_name, country, points = match.groups()
        # Avoid parsing page headers or unrelated numbered text.
        if not raw_name or raw_name.lower().startswith(("page ", "rank ")):
            continue
        rows.append({
            "tour": "ATP", "ranking_date": ranking_date, "rank": int(rank),
            "previous_ranking": None, "name": display_name(raw_name),
            "country_code": country, "points": int(points),
        })
    rows = _dedupe_rows(rows)
    if len(rows) < 100:
        raise ValueError(f"ATP parser returned only {len(rows)} rows; refusing incomplete snapshot")
    return ranking_date, rows


def parse_wta(text: str) -> tuple[str, list[dict]]:
    date_match = re.search(r"WTA Singles Rankings\s+As of:\s*(\d{1,2}\s+[A-Za-z]+\s+\d{4})", text)
    if not date_match:
        date_match = re.search(r"As of:\s*(\d{1,2}\s+[A-Za-z]+\s+\d{4})", text)
    if not date_match:
        raise ValueError("WTA ranking date not found")
    ranking_date = datetime.strptime(date_match.group(1), "%d %B %Y").date().isoformat()
    pattern = re.compile(
        r"^\s*(\d{1,4})\s+\((\d{1,4}|-)\)\s+(.+?)\s+(?:([A-Z]{3})\s+)?(\d{1,6})\b",
        re.M,
    )
    rows = []
    for match in pattern.finditer(text):
        rank, previous, raw_name, country, points = match.groups()
        rows.append({
            "tour": "WTA", "ranking_date": ranking_date, "rank": int(rank),
            "previous_ranking": int(previous) if previous.isdigit() else None,
            "name": display_name(raw_name), "country_code": country,
            "points": int(points),
        })
    rows = _dedupe_rows(rows)
    if len(rows) < 100:
        raise ValueError(f"WTA parser returned only {len(rows)} rows; refusing incomplete snapshot")
    return ranking_date, rows


def _dedupe_rows(rows: Iterable[dict]) -> list[dict]:
    by_rank = {}
    for row in rows:
        by_rank.setdefault(row["rank"], row)
    return [by_rank[key] for key in sorted(by_rank)]


def previous_snapshot_map(tour: str, before_date: str) -> dict[str, int]:
    folder = OUT / tour.lower()
    # Prefer the latest dated snapshot strictly before this ranking date. This
    # keeps reruns of the same weekly import from treating the current rank as
    # the previous week's rank.
    dated = sorted(path for path in folder.glob("????-??-??.json") if path.stem < before_date)
    path = dated[-1] if dated else folder / "latest.json"
    if not path.exists():
        return {}
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        if str(payload.get("ranking_date") or "") >= before_date:
            return {}
        return {
            token_signature(row.get("name")): int(row["rank"])
            for row in payload.get("players", [])
            if token_signature(row.get("name")) and row.get("rank") is not None
        }
    except (OSError, ValueError, TypeError, KeyError):
        LOG.exception("Could not read previous %s snapshot", tour)
        return {}


def download_and_parse(tour: str) -> tuple[str, list[dict], bytes]:
    response = requests.get(SOURCES[tour], timeout=(20, 90), headers={"User-Agent": "PREDYKTOR-ranking-sync/1.0"})
    response.raise_for_status()
    if not response.content.startswith(b"%PDF"):
        raise ValueError(f"{tour} source did not return a PDF")
    text = extract_pdf_text(response.content)
    ranking_date, rows = parse_atp(text) if tour == "ATP" else parse_wta(text)
    prior = previous_snapshot_map(tour, ranking_date)
    for row in rows:
        if row["previous_ranking"] is None:
            row["previous_ranking"] = prior.get(token_signature(row["name"]))
    return ranking_date, rows, response.content


def write_snapshots(tour: str, ranking_date: str, rows: list[dict], pdf: bytes) -> None:
    folder = OUT / tour.lower()
    folder.mkdir(parents=True, exist_ok=True)
    payload = {
        "tour": tour, "ranking_date": ranking_date,
        "source_url": SOURCES[tour], "parsed_at": datetime.now(timezone.utc).isoformat(),
        "count": len(rows), "players": rows,
    }
    encoded = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    (folder / f"{ranking_date}.json").write_text(encoded, encoding="utf-8")
    (folder / "latest.json").write_text(encoded, encoding="utf-8")


def reconcile_to_neon(tour: str, ranking_date: str, rows: list[dict]) -> dict:
    database_url = os.environ.get("NEON_DATABASE_URL", "").strip()
    if not database_url:
        raise RuntimeError("NEON_DATABASE_URL is required for database reconciliation")
    stats = {"matched": 0, "ambiguous": 0, "unmatched": 0}
    with psycopg.connect(database_url, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute("""
                SELECT p.id::text AS id, p.display_name, p.normalized_name
                FROM tennis_players p
                WHERE p.merged_into_player_id IS NULL
            """)
            players = cur.fetchall()
            cur.execute("""
                SELECT a.player_id::text AS id, a.alias, a.normalized_alias, a.provider
                FROM tennis_player_aliases a
                JOIN tennis_players p ON p.id=a.player_id
                WHERE a.status='confirmed' AND p.merged_into_player_id IS NULL
            """)
            aliases = cur.fetchall()
            name_index: dict[str, set[str]] = {}
            ranking_alias_index: dict[str, set[str]] = {}
            for player in players:
                for value in (player["display_name"], player["normalized_name"]):
                    key = token_signature(value)
                    if key:
                        name_index.setdefault(key, set()).add(player["id"])
            for alias in aliases:
                key = token_signature(alias["alias"] or alias["normalized_alias"])
                if key:
                    name_index.setdefault(key, set()).add(alias["id"])
                    if alias["provider"] == f"{tour.lower()}_ranking":
                        ranking_alias_index.setdefault(key, set()).add(alias["id"])

            # Clear stale current positions for this tour first. Keep the former
            # active position as previous_ranking for players who fell out of
            # the published list; current entries below overwrite it from the
            # actual prior-week snapshot when available.
            cur.execute("""
                UPDATE tennis_players
                SET previous_ranking=active_ranking, active_ranking=NULL, updated_at=now()
                WHERE ranking_tour=%s AND active_ranking IS NOT NULL
            """, (tour,))

            for row in rows:
                signature = token_signature(row["name"])
                # A previously admin-approved ranking alias is authoritative for
                # this tour and takes precedence over duplicate canonical names.
                candidates = sorted(ranking_alias_index.get(signature) or name_index.get(signature, set())) if signature else []
                if len(candidates) == 1:
                    cur.execute("""
                        UPDATE tennis_players
                        SET active_ranking=%s,
                            previous_ranking=COALESCE(%s,previous_ranking),
                            ranking_tour=%s,
                            country_code=COALESCE(%s,country_code),
                            updated_at=now()
                        WHERE id=%s::uuid
                    """, (row["rank"], row["previous_ranking"], tour, row["country_code"], candidates[0]))
                    stats["matched"] += cur.rowcount
                elif len(candidates) > 1:
                    cur.execute("""
                        INSERT INTO tennis_ranking_identity_review
                          (tour,ranking_date,ranking_position,observed_name,country_code,points,candidate_player_ids,raw_entry)
                        VALUES (%s,%s::date,%s,%s,%s,%s,%s::jsonb,%s::jsonb)
                        ON CONFLICT (tour,ranking_date,ranking_position)
                        DO UPDATE SET observed_name=EXCLUDED.observed_name,
                          country_code=EXCLUDED.country_code,points=EXCLUDED.points,
                          candidate_player_ids=EXCLUDED.candidate_player_ids,raw_entry=EXCLUDED.raw_entry,
                          updated_at=now()
                        WHERE tennis_ranking_identity_review.status='pending'
                    """, (tour, ranking_date, row["rank"], row["name"], row["country_code"],
                          row["points"], json.dumps(candidates), json.dumps(row, ensure_ascii=False)))
                    stats["ambiguous"] += 1
                else:
                    stats["unmatched"] += 1
        cur.execute("""
            INSERT INTO tennis_ranking_sync_runs
              (tour,ranking_date,parsed_count,matched_count,ambiguous_count,unmatched_count,source_url)
            VALUES (%s,%s::date,%s,%s,%s,%s,%s)
            ON CONFLICT (tour,ranking_date) DO UPDATE SET
              parsed_count=EXCLUDED.parsed_count, matched_count=EXCLUDED.matched_count,
              ambiguous_count=EXCLUDED.ambiguous_count, unmatched_count=EXCLUDED.unmatched_count,
              source_url=EXCLUDED.source_url
        """, (tour, ranking_date, len(rows), stats["matched"], stats["ambiguous"], stats["unmatched"], SOURCES[tour]))
        conn.commit()
    return stats


def sync_tour(tour: str) -> dict:
    ranking_date, rows, pdf = download_and_parse(tour)
    write_snapshots(tour, ranking_date, rows, pdf)
    stats = reconcile_to_neon(tour, ranking_date, rows)
    LOG.info("%s %s: parsed=%d matched=%d ambiguous=%d unmatched=%d",
             tour, ranking_date, len(rows), stats["matched"], stats["ambiguous"], stats["unmatched"])
    return {"tour": tour, "ranking_date": ranking_date, "parsed": len(rows), **stats}


def main() -> int:
    # Parse both official PDFs completely before touching the database. A broken
    # source or parser therefore cannot leave only one tour refreshed.
    prepared = [(tour, *download_and_parse(tour)) for tour in ("ATP", "WTA")]
    for tour, ranking_date, rows, pdf in prepared:
        write_snapshots(tour, ranking_date, rows, pdf)

    results = []
    for tour, ranking_date, rows, _pdf in prepared:
        stats = reconcile_to_neon(tour, ranking_date, rows)
        LOG.info("%s %s: parsed=%d matched=%d ambiguous=%d unmatched=%d",
                 tour, ranking_date, len(rows), stats["matched"], stats["ambiguous"], stats["unmatched"])
        results.append({"tour": tour, "ranking_date": ranking_date, "parsed": len(rows), **stats})
    print(json.dumps({"rankings": results}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception:
        LOG.exception("Weekly ranking synchronization failed")
        raise
