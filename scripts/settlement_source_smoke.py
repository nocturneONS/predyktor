"""Non-destructive connectivity smoke test for the configured tennis result sources."""
from datetime import date, timedelta

from scripts.archive_atp_results_tdi import discover_match_links
from scripts.archive_atp_results_tns import fetch_tns_matches
from src.settlement import fetch_wta_results


def main() -> int:
    ok = True
    target = date.today() - timedelta(days=1)

    try:
        wta = fetch_wta_results(target - timedelta(days=2), target)
        print(f"WTA: OK; final_singles={len(wta)}")
    except Exception as exc:
        ok = False
        print(f"WTA: ERROR; {exc}")

    try:
        links = discover_match_links(target, include_adjacent=True)
        print(f"TDI: OK; candidate_match_links={len(links)}; target={target}")
    except Exception as exc:
        ok = False
        print(f"TDI: ERROR; {exc}")

    for circuit in ("atp", "challenger"):
        try:
            matches = fetch_tns_matches(target, circuit)
            print(f"TNS {circuit.upper()}: OK; matches={len(matches)}; target={target}")
        except Exception as exc:
            ok = False
            print(f"TNS {circuit.upper()}: ERROR; {exc}")

    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
