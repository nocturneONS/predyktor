import unittest
from datetime import date

from standings.build import parse_wiki
from standings.euroleague import NAME, TEAMS, boxes, code, games, records, table

FULL = {"ASV": "LDLC ASVEL", "BAR": "FC Barcelona", "BAS": "Kosner Baskonia", "BAY": "FC Bayern Munich", "BES": "Beşiktaş Fuzul", "CZV": "Crvena zvezda Meridianbet", "DUB": "Dubai Basketball", "EFS": "Anadolu Efes", "FEN": "Fenerbahçe Tarfin", "HTA": "Hapoel IBI Tel Aviv",
        "MIL": "Armani Olimpia Milan", "MTA": "Maccabi Rapyd Tel Aviv", "OLY": "Olympiacos", "PAO": "Panathinaikos AKTOR", "PRS": "Paris Basketball", "PTZ": "Partizan Mozzart Bet", "RMA": "Real Madrid", "VAL": "Valencia Basket", "VIR": "Virtus Bologna", "ZAL": "Žalgiris Kaunas"}


def box(d, h, a, x="", y="", more=""):
    return "{{basketballbox collapsible | date = %s | time = 20:00 [[Central European Time|CET]] | teamA = [[%s (club)|%s]] {{flagicon|ESP}} | scoreA = %s | scoreB = %s | teamB = {{flagicon|SRB}} [[%s]] | Q1 = 20–18 %s | place = [[Hall|Arena]], City }}\n" % (d, FULL[h], FULL[h], x, y, FULL[a], more)


def article(pairs):
    codes = list(FULL); w, l, gf, ga = ({c: 0 for c in codes} for _ in range(4))
    for _, h, a, x, y in pairs:
        for t, p, q in ((h, x, y), (a, y, x)): w[t] += p > q; l[t] += p < q; gf[t] += p; ga[t] += q
    order = sorted(codes, key=lambda c: (-w[c], ga[c] - gf[c]))
    head = "{{#invoke:Sports table|main|style=WL\n|update=23 December 2026\n|team_order=" + ", ".join(order) + "\n" + "".join(f"|name_{c}={{{{flagicon|GRE}}}} [[{FULL[c]}]]\n|win_{c}={w[c]}|loss_{c}={l[c]}|gf_{c}={gf[c]}|ga_{c}={ga[c]}\n" for c in codes) + "}}\n"
    return head + "".join(box(f"{d} December 2026", h, a, x, y, "| OT = 9–4" if x + y > 180 else "") for d, h, a, x, y in pairs) + box("5 January 2027", "RMA", "PTZ")


class Euroleague(unittest.TestCase):
    def test_names(self):
        self.assertEqual({c: code(n) for c, n in FULL.items()}, {c: c for c in TEAMS}); self.assertEqual(len(set(NAME.values())), 20)
        for n in ("Hapoel Jerusalem", "Milwaukee Bucks", "Real", "Red Bull"): self.assertIsNone(code(n), n)

    def test_table(self):
        c = list(FULL); pairs = [(3 + r, c[i], c[(i + 10 + r) % 20], 80 + i, 70 + r) for r in range(2) for i in range(10)] + [(9, "RMA", "PTZ", 99, 97)]
        text = article(pairs); day, rows = parse_wiki(text); got, odd = games(text)
        self.assertEqual((day, len(rows), len(got), odd), (date(2026, 12, 23), 20, 21, [])); self.assertTrue(got[-1][5]); self.assertEqual(got[0][:5], (date(2026, 12, 3), *sorted(pairs)[0][1:]))
        t = {r["team"]: r for r in table(day, rows, got)}; r = t["Real Madrid"]
        self.assertEqual([x["pos"] for x in t.values()], list(range(1, 21))); self.assertEqual(r["home"], "1-0"); self.assertEqual((r["otw"], t["Partizan"]["otl"]), (1, 1)); self.assertIn("prev", r); self.assertEqual(r["m"][-1], "99:97 Partizan")
        self.assertEqual([x.get("zone") for x in t.values()], ["po"] * 6 + ["playin"] * 4 + [None] * 10)

    def test_missing_game_hides_details(self):
        c = list(FULL); pairs = [(3, c[i], c[i + 10], 80 + i, 70) for i in range(10)]; text = article(pairs); day, rows = parse_wiki(text)
        t = table(day, rows, games(text)[0][1:]); self.assertTrue(all("home" not in r and "form" not in r for r in t)); self.assertEqual(sum(r["w"] for r in t), 10)

    def test_records(self):
        r = records([(date(2026, 12, 3), "RMA", "PTZ", 86, 76, False), (date(2026, 10, 1), "RMA", "PTZ", 86, 76, True), (date(2026, 12, 23), "EFS", "BAR", 90, 92, True)], date(2026, 12, 29))
        self.assertEqual([(x["id"], x["finish"]) for x in r], [("wiki-2026-12-03-RMA-PTZ", "FT"), ("wiki-2026-12-23-EFS-BAR", "AOT")]); self.assertEqual(r[0]["start_at"], "2026-12-03T18:00:00Z")

    def test_nested(self):
        b = boxes("{{Basketballbox|date={{dts|2026|12|3}}|teamA=[[A|B]]|note={{small|x|y=z}}}}")[0]; self.assertEqual(b, {"date": "{{dts|2026|12|3}}", "teama": "[[A|B]]", "note": "{{small|x|y=z}}"})


if __name__ == "__main__":
    unittest.main()
