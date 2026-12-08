"""Non-destructive connectivity and parser smoke test for official result sources."""
from datetime import date
import re
from urllib.parse import urlencode

from src.settlement import (
    ATP_ROOT,
    SourceUnavailable,
    fetch_text,
    fetch_wta_results,
    parse_atp_archive_cards,
    parse_atp_results_page,
)


def check_atp(tour: str, tournament_type: str) -> bool:
    year = date.today().year
    url = f"{ATP_ROOT}/en/scores/results-archive?{urlencode({'tournamentType': tournament_type, 'year': year})}"
    html = fetch_text(url)
    cards = parse_atp_archive_cards(html, year)
    dated = [card for card in cards if card.get("date_start") and card.get("date_end")]
    if not cards or not dated:
        raise SourceUnavailable(f"{tour}: archive cards/dates were not parsed")
    past = sorted(
        (card for card in dated if card["date_end"] < date.today()),
        key=lambda card: card["date_end"],
    )
    if not past:
        raise SourceUnavailable(f"{tour}: no completed event found in {year} archive")
    event = past[-1]
    result_html = fetch_text(event["url"])
    results = parse_atp_results_page(
        result_html, tour, event["event_id"], year, event["url"]
    )
    if not results:
        raise SourceUnavailable(f"{tour}: no dated singles results parsed from {event['url']}")
    print(
        f"{tour}: OK; archive_cards={len(cards)}; dated_cards={len(dated)}; "
        f"sample_event={event['slug']}/{event['event_id']}; parsed_singles={len(results)}"
    )
    return True


def main() -> int:
    ok = True
    try:
        wta = fetch_wta_results(date(2026, 12, 5), date(2026, 12, 7))
        print(f"WTA: OK; final_singles={len(wta)}")
    except Exception as exc:
        ok = False
        print(f"WTA: ERROR; {exc}")

    try:
        current_html = fetch_text(f"{ATP_ROOT}/en/scores/current-challenger")
        current_links = sorted(set(re.findall(
            r"/en/scores/current-challenger/([^/]+/\\d+/results)",
            current_html,
            re.I,
        )))
        print(
            f"ATP CURRENT CHALLENGER INDEX: event_result_pages={len(current_links)}; "
            f"sample={current_links[:5]}"
        )
    except Exception as exc:
        print(f"ATP CURRENT CHALLENGER INDEX: ERROR; {exc}")

    for tour, tournament_type in (("ATP", "atpgs"), ("CHALLENGER", "ch")):
        try:
            check_atp(tour, tournament_type)
        except Exception as exc:
            ok = False
            print(f"{tour}: ERROR; {exc}")

    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
