from __future__ import annotations

import argparse
import json
import logging
import os
import sys
import time
from pathlib import Path
from urllib.parse import quote

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from playwright.sync_api import TimeoutError as PlaywrightTimeoutError, sync_playwright
from src.efortuna import MATCH_CATEGORY_SLUGS, sync_fixture

LOG = logging.getLogger("predyktor.efortuna.browser")
WORKER_URL = "https://predyktor-efortuna-ingest-prod.psz3ola4.workers.dev"
ALLOWED_FILTERS = {"today", "tomorrow"}
HTTP_RETRY_STATUSES = {403, 429, 500, 502, 503, 504}
MAX_ATTEMPTS = int(os.environ.get("EFORTUNA_BROWSER_MAX_ATTEMPTS", "2"))
BROWSER_NAME = os.environ.get("EFORTUNA_BROWSER", "chromium").strip().lower()
if BROWSER_NAME not in {"chromium", "firefox"}:
    raise ValueError("EFORTUNA_BROWSER must be chromium or firefox")
RETRY_DELAY_SECONDS = int(os.environ.get("EFORTUNA_BROWSER_RETRY_DELAY_SECONDS", "30"))
if MAX_ATTEMPTS < 1 or RETRY_DELAY_SECONDS < 0:
    raise ValueError("Invalid eFortuna browser retry configuration")


def open_json(page, url: str, *, timeout_ms: int = 45000):
    for attempt in range(1, MAX_ATTEMPTS + 1):
        LOG.info("BROWSER_NAVIGATE attempt=%s/%s url=%s", attempt, MAX_ATTEMPTS, url)
        try:
            response = page.goto(url, wait_until="domcontentloaded", timeout=timeout_ms)
            if response is None:
                raise RuntimeError(f"Browser received no document response: {url}")
            status = response.status
            text = response.text().strip()
            if status in HTTP_RETRY_STATUSES:
                detail = f"Worker URL returned HTTP {status}: {url}; body={text[:500]}"
                if attempt < MAX_ATTEMPTS:
                    LOG.warning("BROWSER_RETRY attempt=%s/%s delay_seconds=%s reason=%s",
                                attempt, MAX_ATTEMPTS, RETRY_DELAY_SECONDS, detail)
                    time.sleep(RETRY_DELAY_SECONDS)
                    continue
                raise RuntimeError(detail)
            if status != 200:
                raise RuntimeError(f"Worker URL returned non-retryable HTTP {status}: {url}; body={text[:500]}")
            try:
                payload = json.loads(text)
            except json.JSONDecodeError as exc:
                raise RuntimeError(f"Worker URL did not return JSON: {url}; body={text[:500]}") from exc
            if not isinstance(payload, dict):
                raise RuntimeError(f"Worker response is not a JSON object: {url}")
            if "error" in payload and any(f"HTTP {code}" in str(payload["error"]) for code in HTTP_RETRY_STATUSES):
                detail = f"Worker reported retryable upstream failure: {payload['error']}"
                if attempt < MAX_ATTEMPTS:
                    LOG.warning("BROWSER_RETRY attempt=%s/%s delay_seconds=%s reason=%s",
                                attempt, MAX_ATTEMPTS, RETRY_DELAY_SECONDS, detail)
                    time.sleep(RETRY_DELAY_SECONDS)
                    continue
                raise RuntimeError(detail)
            LOG.info("BROWSER_RESPONSE status=%s bytes=%s attempt=%s/%s url=%s",
                     status, len(text), attempt, MAX_ATTEMPTS, url)
            return payload
        except PlaywrightTimeoutError as exc:
            if attempt < MAX_ATTEMPTS:
                LOG.warning("BROWSER_RETRY attempt=%s/%s delay_seconds=%s reason=navigation_timeout",
                            attempt, MAX_ATTEMPTS, RETRY_DELAY_SECONDS)
                time.sleep(RETRY_DELAY_SECONDS)
                continue
            raise RuntimeError(f"Browser navigation timed out after {MAX_ATTEMPTS} attempts: {url}") from exc
    raise RuntimeError(f"Worker navigation failed after {MAX_ATTEMPTS} attempts: {url}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Navigate eFortuna Worker URLs with Chromium and optionally sync to Neon")
    parser.add_argument("--time-filters", default="today,tomorrow")
    parser.add_argument("--dry-run", action="store_true", help="Collect and validate data without writing to Neon")
    parser.add_argument("--max-fixtures", type=int, default=0, help="Limit processing to the first N discovered fixtures (0 = no limit)")
    parser.add_argument("--worker-url", default=os.environ.get("EFORTUNA_WORKER_URL", WORKER_URL))
    args = parser.parse_args()
    filters = tuple(dict.fromkeys(x.strip() for x in args.time_filters.split(",") if x.strip()))
    if not filters or any(value not in ALLOWED_FILTERS for value in filters):
        raise ValueError("time-filters must contain today and/or tomorrow")
    if args.max_fixtures < 0:
        raise ValueError("--max-fixtures cannot be negative")

    fixtures_by_id: dict[str, dict] = {}
    markets_by_id: dict[str, list[dict]] = {}
    stats = {
        "filters": list(filters), "catalogues": 0, "tournaments_seen": 0,
        "tournaments_queried": 0, "fixtures_seen": 0, "fixtures_eligible": 0,
        "markets_fetched": 0, "fixtures_without_markets": 0,
    }

    with sync_playwright() as playwright:
        browser_type = getattr(playwright, BROWSER_NAME)
        browser = browser_type.launch(headless=True)
        user_agent = ("Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0"
                      if BROWSER_NAME == "firefox" else
                      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36")
        LOG.info("BROWSER_SELECTED name=%s max_attempts=%s", BROWSER_NAME, MAX_ATTEMPTS)
        context = browser.new_context(
            user_agent=user_agent,
            viewport={"width": 1365, "height": 900},
        )
        page = context.new_page()
        page.set_default_navigation_timeout(45000)

        catalogue_url = f"{args.worker_url}/catalogue?time_filters={quote(','.join(filters), safe=',')}"
        catalogue_payload = open_json(page, catalogue_url)
        if catalogue_payload.get("service") != "predyktor-efortuna-ingest":
            raise RuntimeError(f"Unexpected catalogue service response: {catalogue_payload}")

        catalogues = catalogue_payload.get("catalogues")
        if not isinstance(catalogues, list):
            raise RuntimeError("Catalogue response has no catalogues array")

        tournaments: dict[tuple[str, str], dict] = {}
        for catalogue in catalogues:
            time_filter = str(catalogue.get("time_filter") or "")
            if time_filter not in filters:
                continue
            stats["catalogues"] += 1
            for tournament in catalogue.get("tournaments") or []:
                if not isinstance(tournament, dict):
                    continue
                stats["tournaments_seen"] += 1
                category = str(tournament.get("categorySeoName") or "").lower()
                if category not in MATCH_CATEGORY_SLUGS or "MATCHES" not in (tournament.get("features") or []):
                    continue
                if time_filter not in (tournament.get("filters") or []):
                    continue
                slug, name = str(tournament.get("seoName") or "").lower(), str(tournament.get("name") or "").lower()
                if any(term in value for value in (slug, name) for term in ("debel", "doubles")):
                    continue
                tournament_id = str(tournament.get("id") or "")
                if tournament_id:
                    tournaments[(tournament_id, time_filter)] = tournament

        for (tournament_id, time_filter), tournament in tournaments.items():
            stats["tournaments_queried"] += 1
            url = (f"{args.worker_url}/probe-tournament?tournament_id={quote(tournament_id, safe=':')}"
                   f"&time_filter={quote(time_filter)}")
            result = open_json(page, url)
            if result.get("upstream_status") != 200 or not result.get("upstream_ok"):
                raise RuntimeError(f"Tournament endpoint failed for {tournament_id}: {result}")
            body = result.get("body")
            if not isinstance(body, dict) or not isinstance(body.get("fixtures"), list):
                raise RuntimeError(f"Invalid matches response for tournament {tournament_id}")
            for fixture in body["fixtures"]:
                stats["fixtures_seen"] += 1
                if not isinstance(fixture, dict) or not fixture.get("id"):
                    continue
                participants = fixture.get("participants") or []
                if (fixture.get("kind") != "PREMATCH" or fixture.get("status") != "ACTIVE"
                    or fixture.get("hasMarkets") is not True or len(participants) != 2
                    or "/" in str(fixture.get("name") or "")):
                    continue
                fixtures_by_id.setdefault(str(fixture["id"]), fixture)
                stats["fixtures_eligible"] += 1

        if args.max_fixtures:
            fixtures_by_id = dict(list(fixtures_by_id.items())[:args.max_fixtures])
            LOG.info("FIXTURE_LIMIT applied=%s", len(fixtures_by_id))

        for index, (fixture_id, fixture) in enumerate(fixtures_by_id.items(), start=1):
            url = f"{args.worker_url}/probe-markets?fixture_id={quote(fixture_id, safe=':')}"
            result = open_json(page, url)
            if result.get("upstream_status") != 200 or not result.get("upstream_ok"):
                raise RuntimeError(f"Markets endpoint failed for {fixture_id}: {result}")
            body = result.get("body")
            if isinstance(body, list):
                markets = body
            elif isinstance(body, dict):
                markets = next((body.get(key) for key in ("markets", "items", "data") if isinstance(body.get(key), list)), None)
            else:
                markets = None
            if markets is None:
                raise RuntimeError(f"Invalid markets response for fixture {fixture_id}")
            markets = [row for row in markets if isinstance(row, dict) and row.get("kind") == "PREMATCH"]
            markets_by_id[fixture_id] = markets
            stats["markets_fetched"] += 1
            if not markets:
                stats["fixtures_without_markets"] += 1
            if index % 25 == 0:
                LOG.info("MARKETS_PROGRESS completed=%s total=%s", index, len(fixtures_by_id))
            time.sleep(0.15)

        context.close()
        browser.close()

    summary = {
        "provider": "efortuna", "mode": "dry_run" if args.dry_run else "write", "stats": stats,
        "fixtures_discovered": len(fixtures_by_id),
        "fixtures_with_markets": sum(bool(value) for value in markets_by_id.values()),
        "fixtures_without_markets": stats["fixtures_without_markets"], "fixtures_synced": 0, "fixtures_unresolved_identity": 0, "errors": 0,
    }
    if args.dry_run:
        summary["sample_fixtures"] = [
            {"id": fixture_id, "name": fixture.get("name"), "markets": len(markets_by_id[fixture_id])}
            for fixture_id, fixture in list(fixtures_by_id.items())[:20]
        ]
        print(json.dumps(summary, ensure_ascii=False))
        return 0

    dsn = os.environ.get("NEON_DATABASE_URL") or os.environ.get("DATABASE_URL")
    if not dsn:
        raise RuntimeError("Missing NEON_DATABASE_URL")
    import psycopg
    from psycopg.rows import dict_row
    with psycopg.connect(dsn, row_factory=dict_row, connect_timeout=30) as conn:
        db_batch_started = time.perf_counter()
        for index, (fixture_id, fixture) in enumerate(fixtures_by_id.items(), start=1):
            markets = markets_by_id.get(fixture_id, [])
            if not markets:
                continue
            category = str(fixture.get("categorySeoName") or "tenis")
            tournament, slug = str(fixture.get("tournamentSeoName") or ""), str(fixture.get("seoName") or "")
            source_url = (f"https://www.efortuna.pl/zaklady-bukmacherskie/tenis/{category}/{tournament}/{slug}?tab=offer")
            fixture_db_started = time.perf_counter()
            sync_result = sync_fixture(
                conn, fixture, markets, source_url=source_url, commit=False,
            )
            fixture_db_seconds = time.perf_counter() - fixture_db_started
            if sync_result.get("status") == "unresolved_player_identity":
                summary["fixtures_unresolved_identity"] += 1
                LOG.warning(
                    "IDENTITY_REVIEW fixture_id=%s unresolved_players=%s db_seconds=%.3f",
                    fixture_id, sync_result.get("unresolved_players", []), fixture_db_seconds,
                )
                continue
            summary["fixtures_synced"] += 1
            LOG.info(
                "DB_SYNC_PROGRESS completed=%s total=%s fixture_id=%s markets=%s outcomes=%s db_seconds=%.3f",
                index, len(fixtures_by_id), fixture_id, sync_result["markets_saved"],
                sync_result["outcomes_saved"], fixture_db_seconds,
            )
        commit_started = time.perf_counter()
        conn.commit()
        commit_seconds = time.perf_counter() - commit_started
        LOG.info(
            "DB_SYNC_BATCH_COMMIT fixtures=%s db_batch_seconds=%.3f commit_seconds=%.3f",
            summary["fixtures_synced"], time.perf_counter() - db_batch_started, commit_seconds,
        )
    print(json.dumps(summary, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    raise SystemExit(main())
