"""Mecz rozstrzygnięty karnymi ma zwycięzcę także wtedy, gdy plik z kursami jest spóźniony (31.12.2026: NSH@TBL i BUF@FLA bez rozliczenia)."""
import pandas as pd

from hockey.features import _read, load
from us.backup import nhl


def test_every_archived_shootout_has_the_right_winner():
    m, _ = load(); m = m.set_index("gameId"); s = _read("shootouts")
    assert len(s) and not [r.gameId for r in s.itertuples() if r.gameId in m.index and (m.at[r.gameId, "won"] == 1) != (r.winner == r.home)]
    assert set(s["gameId"]) <= set(m.index)


def test_shootout_adds_one_goal_for_the_winner():
    r = {x["id"]: x for x in nhl(pd.Timestamp("2026-12-29"))}
    assert [(r[k]["hs"], r[k]["as_"], r[k]["h60"], r[k]["a60"], r[k]["finish"]) for k in ("zapas-2026-12-29-TBL-NSH", "zapas-2026-12-30-FLA-BUF")] == [(4, 5, 4, 4, "AP"), (4, 3, 3, 3, "AP")]
