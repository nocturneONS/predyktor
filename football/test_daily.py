"""Zapis prognoz i sygnałów oraz rozliczenie wyników. Bez bazy."""
from datetime import datetime, timezone

import pandas as pd

from football.daily import rows_to_save, settle


def main():
    a = pd.DataFrame([{"Div": "E0", "date": pd.Timestamp(d), "Home": h, "Away": w, "HG": x, "AG": y} for d, h, w, x, y in
                      [("2026-12-26", "Aston Villa", "Leeds", 2, 1), ("2026-08-30", "Arsenal", "Hull", 0, 0), ("2026-12-27", "Everton", "Hull", 1, 1)]])
    at = lambda *x: datetime(*x, tzinfo=timezone.utc)
    w = [("superbet", "1", "v1", "E0", at(2026, 12, 26, 12, 30), "Aston Villa", "Leeds"), ("superbet", "2", "v1", "E0", at(2026, 12, 26, 12, 30), "Arsenal", "Hull"),
         ("superbet", "3", "v1", "E1", at(2026, 12, 27, 12, 30), "Everton", "Hull"), ("superbet", "4", "v1", "E0", at(2026, 12, 26, 23, 30), "Everton", "Hull")]
    assert [(r["match_id"], r["hg"], r["ag"]) for r in settle(a, w)] == [("1", 2, 1), ("4", 1, 1)]   # stary mecz i inna liga czekają
    fx = [("superbet", "1", "E0", at(2026, 12, 26, 12, 30), "A", "B", {"home": 1.6, "over25": 1.8}, {"home": 1.7})]
    p = {"model": "v1", "predictions": [{"id": "superbet:1", "home": "Aston Villa", "away": "Leeds", "p": {"home": .4, "away": .3, "over25": .5, "under25": .5, "btts_yes": .5, "btts_no": .5},
                                         "signals": [{"type": "market_against_model", "pick": "home", "model": .4, "market": .6}]}]}
    saves, signals = rows_to_save(fx, p)
    assert saves[0]["p_home"] == .4 and "p_draw" not in saves[0] and saves[0]["match_id"] == "1"
    assert signals == [{"provider": "superbet", "match_id": "1", "model": "v1", "type": "market_against_model", "pick": "home", "price": 1.6, "detail": '{"model": 0.4, "market": 0.6}'}]
    print("daily: OK")


if __name__ == "__main__":
    main()
