"""Zapis prognoz i sygnałów oraz rozliczenie wyników. Bez bazy."""
from datetime import datetime, timezone

import pandas as pd

from football.daily import group, rows_to_save, settle


def main():
    a = pd.DataFrame([{"Div": "E0", "date": pd.Timestamp(d), "Home": h, "Away": w, "HG": x, "AG": y} for d, h, w, x, y in
                      [("2026-12-26", "Aston Villa", "Leeds", 2, 1), ("2026-08-30", "Arsenal", "Hull", 0, 0), ("2026-12-27", "Everton", "Hull", 1, 1)]])
    at = lambda *x: datetime(*x, tzinfo=timezone.utc)
    w = [("superbet", "1", "v1", "E0", at(2026, 12, 26, 12, 30), "Aston Villa", "Leeds"), ("superbet", "2", "v1", "E0", at(2026, 12, 26, 12, 30), "Arsenal", "Hull"),
         ("superbet", "3", "v1", "E1", at(2026, 12, 27, 12, 30), "Everton", "Hull"), ("superbet", "4", "v1", "E0", at(2026, 12, 26, 23, 30), "Everton", "Hull")]
    assert [(r["match_id"], r["hg"], r["ag"]) for r in settle(a, w)] == [("1", 2, 1), ("4", 1, 1)]   # stary mecz i inna liga czekają
    start, names = at(2026, 12, 26, 12, 30), {"E0": {"aston villa": "Aston Villa", "leeds": "Leeds", "leeds united": "Leeds"}}
    fx = [("superbet", "1", "E0", start, "Aston Villa", "Leeds United", {"home": 1.6}, {"home": 1.7}), ("sts", "f2", "E0", start, "Aston Villa", "Leeds", {"home": 1.65}, {}), ("lvbet", "bc:3", "E0", start, "Aston Villa", "Inny", {}, {})]
    games, members, unknown = group(fx, names)
    assert len(games) == 1 and [b["provider"] for b in games[0]["books"]] == ["superbet", "sts"] and unknown == [("lvbet", "E0", "Aston Villa", "Inny", ["Inny"])]
    p = {"model": "v1", "predictions": [{"id": games[0]["id"], "home": "Aston Villa", "away": "Leeds", "p": {"home": .4, "away": .3, "over25": .5, "under25": .5, "btts_yes": .5, "btts_no": .5},
                                         "signals": [{"type": "market_against_model", "pick": "home", "price": 1.65, "provider": "sts", "model": .4, "market": .6}]}]}
    saves, signals = rows_to_save(members, p)
    assert [(s["provider"], s["match_id"], s["p_home"]) for s in saves] == [("superbet", "1", .4), ("sts", "f2", .4)] and "p_draw" not in saves[0]
    assert signals == [{"provider": "sts", "match_id": "f2", "model": "v1", "type": "market_against_model", "pick": "home", "price": 1.65, "detail": '{"model": 0.4, "market": 0.6}'}]
    fr = fx + [("winamax_fr", "9", "E0", start, "Aston Villa", "Leeds", {"home": 1.9}, {})]
    games, members, _ = group(fr, names, {"superbet", "sts", "lvbet"})
    assert len(games) == 1 and [b["provider"] for b in games[0]["books"]] == ["superbet", "sts"]   # kurs z Francji nie wchodzi do sygnałów
    assert [s["provider"] for s in rows_to_save(members, p)[0]] == ["superbet", "sts", "winamax_fr"]   # ale prognoza jest ta sama
    print("daily: OK")


if __name__ == "__main__":
    main()
