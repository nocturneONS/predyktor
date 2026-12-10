#!/usr/bin/env python3
"""Experimental ATP TDI archive exporter; bounded, diagnostic and append-safe."""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import logging
import re
import sys
import time
from datetime import date, datetime, timedelta
from pathlib import Path
from urllib.parse import urljoin
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from src.settlement import TreeParser, classes, descendants, fetch_text, parse_score_sets

LOG = logging.getLogger("predyktor.atp_tdi_archive")
TDI_ROOT = "https://results.tennisdata.com"
FIELDS = [
    "match_date", "tour", "source", "source_match_id", "source_url",
    "tournament", "city", "country", "player_a", "player_b", "winner",
    "score", "sets_a", "sets_b", "result_type", "duration_minutes",
    "match_code", "stats_json", "point_by_point_json", "source_tables_json",
    "raw_page_sha256", "fetched_at",
]
MONTHS = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12,
    "sty": 1, "lut": 2, "kwi": 4, "maj": 5, "cze": 6, "lip": 7,
    "sie": 8, "wrz": 9, "paź": 10, "lis": 11, "gru": 12,
}


def parse_date(text: str) -> date | None:
    m = re.search(r"\b(\d{1,2})/(\d{1,2})/(\d{4})\b", text)
    if m:
        try:
            return date(int(m.group(3)), int(m.group(2)), int(m.group(1)))
        except ValueError:
            pass
    m = re.search(r"\b(\d{1,2})\s+([A-Za-ząćęłńóśźż]{3,})\s+(\d{4})\b", text, re.I)
    if m:
        month = MONTHS.get(m.group(2).casefold()[:3])
        if month:
            try:
                return date(int(m.group(3)), month, int(m.group(1)))
            except ValueError:
                pass
    return None


def _text(parser: TreeParser, tag: str) -> list[str]:
    return [node.text().strip() for node in descendants(parser.root, tag=tag) if node.text().strip()]


def extract_tables(parser: TreeParser) -> list[dict]:
    output = []
    for table in descendants(parser.root, tag="table"):
        rows = []
        for tr in descendants(table, tag="tr"):
            cells = [cell.text().strip() for cell in tr.children
                     if getattr(cell, "tag", None) in ("th", "td")]
            if cells:
                rows.append(cells)
        if rows:
            output.append({"rows": rows})
    return output


def _parse_completed_date(parser: TreeParser) -> tuple[date | None, str]:
    paragraphs = _text(parser, "p")
    completed = next((value for value in paragraphs if "Completed on" in value), "")
    date_match = re.search(r"Completed on\s+(\d{1,2}\s+[A-Za-z]{3}\s+\d{4})", completed, re.I)
    if date_match:
        try:
            return datetime.strptime(date_match.group(1), "%d %b %Y").date(), completed
        except ValueError:
            pass
    # Fallback across all visible text and common ISO/US date forms.
    whole = parser.root.text()
    parsed = parse_date(completed or whole)
    if parsed:
        return parsed, completed
    for pattern, fmt in ((r"\b(\d{4}-\d{2}-\d{2})\b", "%Y-%m-%d"),
                         (r"\b(\d{1,2})/(\d{1,2})/(\d{4})\b", "%m/%d/%Y")):
        m = re.search(pattern, whole)
        if m:
            try:
                value = m.group(1) if fmt != "%m/%d/%Y" else m.group(0)
                return datetime.strptime(value, fmt).date(), completed
            except ValueError:
                continue
    return None, completed


def parse_detail_diagnostic(html: str, url: str, fetched_at: str) -> tuple[dict | None, str]:
    parser = TreeParser()
    parser.feed(html)
    page_text = parser.root.text()
    match_date, completed = _parse_completed_date(parser)
    if not match_date:
        return None, "missing_or_unrecognized_date"

    title = next((n.text().strip() for n in descendants(parser.root, tag="h1")
                  if n.text().strip()), "")
    location = re.search(r"\bat\s+(.+?)\s+in\s+(.+?),\s*([^,]+)", completed, re.I)
    tournament = location.group(1).strip() if location else ""
    city = location.group(2).strip() if location else ""
    country = location.group(3).strip() if location else ""

    players = []
    selectors = (
        lambda c: "w-full" in c and "truncate" in c and "text-lg" in c,
        lambda c: "truncate" in c and "text-lg" in c,
        lambda c: "truncate" in c,
    )
    for predicate in selectors:
        players = []
        for node in descendants(parser.root, tag="span"):
            if predicate(classes(node)):
                name = node.text().strip()
                if name and name not in players:
                    players.append(name)
            if len(players) == 2:
                break
        if len(players) == 2:
            break
    if len(players) != 2:
        fallback = re.search(r"([A-Z][\w.' -]{1,50}?)\s+(?:vs\.?|v\.?)\s+([A-Z][\w.' -]{1,50}?)(?:\s*\||\s+\d{4}#|$)", title, re.I)
        if fallback:
            players = [fallback.group(1).strip(), fallback.group(2).strip()]
    if len(players) != 2:
        return None, "players_not_found"

    score_grids = [
        node for node in descendants(parser.root, tag="div")
        if "grid" in classes(node) and "gap-0" in classes(node)
    ]

    def grid_scores(grid):
        values = []
        cells = [child for child in grid.children if getattr(child, "tag", None) == "div"]
        for cell in cells:
            score_span = next(
                (span for span in descendants(cell, tag="span")
                 if "text-center" in classes(span) and "tabular-nums" in classes(span)),
                None
            ) or next((span for span in descendants(cell, tag="span")
                       if "tabular-nums" in classes(span)), None)
            if score_span:
                found = re.search(r"\b\d{1,2}\b", score_span.text())
                if found:
                    values.append(int(found.group(0)))
        return values

    left = grid_scores(score_grids[0]) if score_grids else []
    right = grid_scores(score_grids[1]) if len(score_grids) > 1 else []
    score = " ".join(f"{a}-{b}" for a, b in zip(left, right))
    set_score = parse_score_sets(score)
    low = page_text.casefold()
    status_text = " ".join(_text(parser, "p")).casefold()
    if re.search(r"\b(cancelled|canceled|postponed|not played)\b", status_text):
        result_type = "cancelled"
    elif re.search(r"\b(ret|retired|retirement)\b", status_text) or set_score == (1, 1):
        result_type = "retirement"
    elif re.search(r"\b(w\.?o\.?|walkover|walk-over)\b", low):
        result_type = "walkover"
    else:
        result_type = "regular"
    winner = None
    if set_score and set_score[0] != set_score[1]:
        winner = players[0] if set_score[0] > set_score[1] else players[1]

    tables = extract_tables(parser)
    point_tables, stats_tables = [], []
    for table in tables:
        header = " ".join(table["rows"][0]).casefold()
        if any(term in header for term in ("last shot", "rally length", "outcome", "serve")):
            point_tables.append(table)
        else:
            stats_tables.append(table)
    match_id = url.rstrip("/").rsplit("/", 1)[-1]
    code = re.search(r"\|\s*\d{4}#\d+#([A-Z0-9]+)", title)
    return {
        "match_date": match_date.isoformat(), "tour": "ATP", "source": "TDI",
        "source_match_id": f"TDI:{match_id}", "source_url": url,
        "tournament": tournament or title, "city": city, "country": country,
        "player_a": players[0], "player_b": players[1], "winner": winner,
        "score": score, "sets_a": set_score[0] if set_score else "",
        "sets_b": set_score[1] if set_score else "", "result_type": result_type,
        "duration_minutes": "", "match_code": code.group(1) if code else "",
        "stats_json": json.dumps(stats_tables, ensure_ascii=False, separators=(",", ":")),
        "point_by_point_json": json.dumps(point_tables, ensure_ascii=False, separators=(",", ":")),
        "source_tables_json": json.dumps(tables, ensure_ascii=False, separators=(",", ":")),
        "raw_page_sha256": hashlib.sha256(html.encode("utf-8")).hexdigest(),
        "fetched_at": fetched_at,
    }, "parsed"


def parse_detail(html: str, url: str, fetched_at: str) -> dict | None:
    return parse_detail_diagnostic(html, url, fetched_at)[0]


def discover_urls(target: date, include_adjacent: bool = True) -> list[str]:
    html = fetch_text(f"{TDI_ROOT}/en", origin=TDI_ROOT)
    parser = TreeParser()
    parser.feed(html)
    targets = {target}
    if include_adjacent:
        targets.update({target - timedelta(days=1), target + timedelta(days=1)})
    urls = set()
    for anchor in descendants(parser.root, tag="a"):
        href = anchor.attrs.get("href") or ""
        if not re.fullmatch(r"/en/results/[0-9a-f-]{36}", href, re.I):
            continue
        label = anchor.text()
        date_match = re.search(r"\b(\d{2}/\d{2}/\d{4})\b", label)
        if date_match:
            try:
                row_date = datetime.strptime(date_match.group(1), "%d/%m/%Y").date()
            except ValueError:
                continue
            if row_date in targets:
                urls.add(urljoin(TDI_ROOT, href))
    return sorted(urls)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--date", help="Match date YYYY-MM-DD; default is yesterday in Europe/Warsaw")
    ap.add_argument("--output-dir", default=str(ROOT / "data" / "experimental" / "atp-tdi"))
    ap.add_argument("--delay", type=float, default=0.1)
    ap.add_argument("--max-matches", type=int, default=200)
    ap.add_argument("--include-adjacent", action="store_true")
    args = ap.parse_args()
    target = date.fromisoformat(args.date) if args.date else (
        datetime.now(ZoneInfo("Europe/Warsaw")).date() - timedelta(days=1)
    )
    urls = discover_urls(target, include_adjacent=args.include_adjacent)
    LOG.info("TDI discovery: %d candidate match links for %s", len(urls), target)
    if len(urls) > args.max_matches:
        raise RuntimeError(f"Refusing to fetch {len(urls)} matches (limit {args.max_matches})")
    rows, failures, skipped = [], 0, {}
    fetched_at = datetime.now().astimezone().isoformat()
    for index, url in enumerate(urls, start=1):
        try:
            detail_html = fetch_text(url, origin=TDI_ROOT)
            row, reason = parse_detail_diagnostic(detail_html, url, fetched_at)
            if row and row["match_date"] == target.isoformat():
                rows.append(row)
            else:
                key = "out_of_target_date" if row else reason
                skipped[key] = skipped.get(key, 0) + 1
                LOG.warning("Skipped %s (%d/%d): %s", key, index, len(urls), url)
        except Exception as exc:
            failures += 1
            LOG.exception("TDI detail failed (%d/%d): %s", index, len(urls), url)
        if index % 10 == 0:
            LOG.info("TDI progress: %d/%d fetched; %d parsed; %d skipped; %d failures",
                     index, len(urls), len(rows), sum(skipped.values()), failures)
        time.sleep(max(0.0, args.delay))

    rows.sort(key=lambda r: (r["tournament"], r["player_a"], r["player_b"]))
    outdir = Path(args.output_dir)
    outdir.mkdir(parents=True, exist_ok=True)
    output = outdir / f"{target.isoformat()}.csv"
    temporary = output.with_suffix(".csv.tmp")
    with temporary.open("w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.DictWriter(handle, fieldnames=FIELDS, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)
    temporary.replace(output)
    print(json.dumps({
        "date": target.isoformat(), "candidate_urls": len(urls),
        "exported_matches": len(rows), "skipped": skipped, "failures": failures,
        "stats_tables": sum(r["stats_json"] != "[]" for r in rows),
        "point_by_point_matches": sum(r["point_by_point_json"] != "[]" for r in rows),
        "output": str(output),
    }, ensure_ascii=False, indent=2))
    return 3 if urls and not rows else 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    raise SystemExit(main())
