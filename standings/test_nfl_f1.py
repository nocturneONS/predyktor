import tempfile
import unittest
from pathlib import Path

from standings import f1, nfl


def games(extra=()):
    """Każdy z każdym w dywizji, gospodarz (pierwszy na liście dywizji) wygrywa."""
    out = []
    for d in nfl.DIVISIONS.values():
        for v in d.values():
            t = v.split(); out += [("2026-09-%02d" % (10 + i), a, b, 20, 10) for i, a in enumerate(t) for b in t[i + 1:]]
    return out + list(extra)


def csv_of(rows, unplayed=()):
    head = "game_id,season,game_type,gameday,home_team,away_team,home_score,away_score,result,overtime"
    return "\n".join([head] + [f"g{i},2026,REG,{d},{h},{a},{x},{y},{x - y},{int(x - y == 3)}" for i, (d, h, a, x, y) in enumerate(rows)] + [f"u{i},2026,REG,{d},{h},{a},{s},{s},," for i, (d, h, a, s) in enumerate(unplayed)])


class Nfl(unittest.TestCase):
    def test_seeds_and_live_games(self):
        d = nfl.nfl(csv_of(games([("2026-10-01", "MIA", "KC", 23, 20)]), [("2026-10-01", "BUF", "KC", "7"), ("2026-12-01", "BUF", "MIA", "")]))
        afc = d["tables"][0]["rows"]
        self.assertEqual((d["season"], d["as_of"], [t["title"] for t in d["tables"]], [len(t["rows"]) for t in d["tables"]]), ("2026/27", "2026-10-01", ["AFC", "NFC"], [16, 16]))
        self.assertEqual({r["div"] for r in afc[:4]}, {"East", "North", "South", "West"})   # miejsca 1–4 to zwycięzcy dywizji, nawet gdy ktoś inny ma tyle samo zwycięstw
        self.assertEqual([r.get("zone") for r in afc], ["po"] * 4 + ["wild"] * 3 + [None] * 9)
        self.assertEqual(afc[4]["team"], "Miami Dolphins")
        self.assertEqual(next(r for r in afc if r["team"] == "Buffalo Bills")["p"], 3)       # trwający mecz bez pola result się nie liczy
        kc = next(r for r in afc if r["team"] == "Kansas City Chiefs"); self.assertEqual((kc["form"][-1], kc["x"][-1]), ("o", "1"))

    def test_download_waits_for_the_file(self):
        from types import SimpleNamespace as R
        from unittest.mock import patch
        gone, ok = R(ok=False, text=""), R(ok=True, text="game_id,season")
        with patch("requests.get", side_effect=[gone, gone, ok]) as get: self.assertEqual(nfl.download(0), "game_id,season"); self.assertEqual(get.call_count, 3)

    def test_tie_goes_to_head_to_head(self):
        s = nfl.Season([("2026-09-10", "MIA", "BUF", 10, 7), ("2026-09-17", "BUF", "NE", 40, 0), ("2026-09-17", "NE", "MIA", 3, 0)])
        self.assertEqual(s.ranked(["BUF", "MIA"]), ["MIA", "BUF"])


class F1(unittest.TestCase):
    def test_tables(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); w = lambda p, t: ((root / p).parent.mkdir(parents=True, exist_ok=True), (root / p).write_text(t))
            w("countries/italy.yml", "id: italy\nalpha2Code: IT\n"); D = [f"d{i}" for i in range(20)]; C = [f"c{i}" for i in range(10)]
            for i, d in enumerate(D): w(f"drivers/{d}.yml", f"name: Driver {i}\nnationalityCountryId: italy\n")
            for i, c in enumerate(C): w(f"constructors/{c}.yml", f"name: Car {i}\ncountryId: italy\n")
            st = lambda ids, k: "".join(f"- position: {i}\n  {k}Id: {x}\n  points: {100 - i}{'.5' if i == 1 else ''}\n" for i, x in enumerate(ids, 1))
            for n, order in (("01-a", D), ("02-b", [D[1], D[0], *D[2:]])):
                w(f"seasons/2026/races/{n}/race.yml", f"date: 2026-03-0{n[1]}\n"); w(f"seasons/2026/races/{n}/driver-standings.yml", st(D, "driver")); w(f"seasons/2026/races/{n}/constructor-standings.yml", st(C, "constructor"))
                w(f"seasons/2026/races/{n}/race-results.yml", "".join(f"- position: {p if p < 19 else 'DNF'}\n  driverId: {d}\n  constructorId: c{int(d[1:]) // 2}\n" for p, d in enumerate(order, 1)))
            w("seasons/2026/races/03-c/race.yml", "date: 2026-03-20\n")
            w("seasons/2026/driver-standings.yml", st([D[1], D[0], *D[2:]], "driver")); w("seasons/2026/constructor-standings.yml", st(C, "constructor")); w("seasons/2027/driver-standings.yml", "")
            d = f1.f1(root, 2027); a, b = (t["rows"][0] for t in d["tables"])
        self.assertEqual((d["season"], d["as_of"]), ("2026", "2026-03-02"))   # nowy sezon jeszcze bez wyścigu
        self.assertEqual(a, dict(pos=1, team="Driver 1", cc="it", w=1, pod=2, pts=99.5, prev=2, car="Car 0"))
        self.assertEqual((b["team"], b["w"], b["pod"]), ("Car 0", 2, 4))


if __name__ == "__main__":
    unittest.main()
