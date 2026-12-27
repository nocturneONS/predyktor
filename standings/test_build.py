import unittest
from datetime import date, datetime

from standings import build, form
from standings.build import NHL, deductions, nba_zones, nhl_zones, parse_race, parse_valve, parse_wiki, paint, same_club, streak, table, with_moves, zones

D = date(2026, 9, 1)


class Tables(unittest.TestCase):
    def test_points_order_and_form(self):
        t = table([(D, "A", "B", 2, 0), (D, "C", "D", 1, 1), (date(2026, 9, 8), "B", "C", 3, 0)])
        self.assertEqual([(r["pos"], r["team"], r["pts"], r["form"]) for r in t], [(1, "A", 3, "w"), (2, "B", 3, "lw"), (3, "D", 1, "d"), (4, "C", 1, "dl")])

    def test_head_to_head_only_after_both_matches(self):
        one = [(D, "A", "B", 1, 0), (D, "A", "C", 0, 5), (D, "B", "C", 5, 0)]
        self.assertEqual([r["team"] for r in table(one, "h2h")][0], "B")  # po jednym meczu decyduje różnica bramek
        both = one + [(D, "B", "A", 0, 0), (D, "C", "A", 1, 0), (D, "C", "B", 0, 4), (D, "A", "E", 1, 0), (D, "A", "F", 1, 0), (D, "E", "B", 5, 0)]
        t = {r["team"]: r for r in table(both, "h2h")}
        self.assertEqual(t["A"]["pts"], 10); self.assertEqual(t["B"]["pts"], 7)

    def test_deduction_moves_team_down(self):
        t = table([(D, "A", "B", 2, 0), (D, "C", "D", 1, 1)], adjust={"A": -3})
        self.assertEqual((t[-2]["team"], t[-2]["pts"], t[-2]["adj"]) if t[-1]["team"] == "B" else (t[-1]["team"], t[-1]["pts"], t[-1]["adj"]), ("A", 0, -3))


    def test_move_is_counted_from_the_last_match_of_each_team(self):
        g = [(date(2026, 9, 1), "A", "B", 1, 0), (date(2026, 9, 1), "C", "D", 3, 0), (date(2026, 9, 8), "A", "D", 4, 0), (date(2026, 9, 9), "B", "C", 9, 0)]
        rows = with_moves(table(g), {"A": date(2026, 9, 8), "D": date(2026, 9, 8), "B": date(2026, 9, 9), "C": date(2026, 9, 9)}, lambda d: table([x for x in g if x[0] < d]))
        self.assertEqual({r["team"]: (r["prev"], r["pos"]) for r in rows}, {"A": (2, 1), "B": (3, 2), "C": (2, 3), "D": (4, 4)})


class Form(unittest.TestCase):
    def test_team_games_show_score_and_opponent(self):
        rows = [dict(team="A"), dict(team="B"), dict(team="C")]
        form.attach(rows, form.team_games([(date(2026, 12, 1), "A", "B", 3, 2, "po karnych"), (date(2026, 12, 8), "B", "A", 1, 1, "")]))
        self.assertEqual(rows[0], dict(team="A", form="wd", m=["3:2 B", "1:1 B"], x="10")); self.assertEqual((rows[1]["form"], rows[1]["m"]), ("od", ["2:3 A", "1:1 A"])); self.assertNotIn("m", rows[2])

    def test_tennis_names_and_scores(self):
        who = form.resolver(["Federico Agustin Gomez", "Oriol Roca Batalla", "Iga Świątek", "Ana Silva", "Alba Silva"])
        self.assertEqual([who("Gomez Federico Agustin"), who("O.Roca Batalla"), who("Iga Swiatek"), who("A.Silva"), who("Federico Lopez")], ["Federico Agustin Gomez", "Oriol Roca Batalla", "Iga Świątek", None, None])
        self.assertEqual([form.score("7-6(5) 6-4", False), form.score("7-6(5) 3-2 RET", True)], ["7:6(5) 6:4", "6:7(5) 2:3 (krecz)"])

    def test_age_changes_on_the_birthday(self):
        self.assertEqual([form.age(date(2001, 8, 16), date(2026, 8, d)) for d in (15, 16)], [24, 25])
        row = lambda n, b: dict(n=dict(value=n), b=dict(value=b + "T00:00:00Z"))
        self.assertEqual(form.wikidata_births(dict(results=dict(bindings=[row("A", "2004-02-01"), row("A", "2004-02-01"), row("B", "2000-01-01"), row("B", "1999-01-01")]))), {"A": date(2004, 2, 1)})

    def test_cs2_uses_names_from_the_ranking(self):
        at = datetime(2026, 12, 13, 18)
        self.assertEqual(form.cs2_games(["FaZe Clan", "MOUZ"], [("FaZe", "MOUZ", 1, 2, at), ("NIP ", "FaZe", 0, 2, at)]),
                         [("FaZe Clan", "l", "1:2 MOUZ"), ("MOUZ", "w", "2:1 FaZe Clan"), ("FaZe Clan", "w", "2:0 NIP")])


class Sources(unittest.TestCase):
    def test_badges_skip_players_and_paint_teams(self):
        self.assertEqual(paint(dict(id="atp", tables=[dict(rows=[dict(name="A")])]))["tables"][0]["rows"], [dict(name="A")])
        self.assertEqual(paint(dict(id="ekstraklasa", tables=[dict(rows=[dict(team="Cracovia")])]))["tables"][0]["rows"][0]["k"], ["e30613", "fff", "s"])

    def test_wikipedia_table(self):
        teams = "".join(f"|win_T{i}={9 - i}|draw_T{i}=1|loss_T{i}={i}|gf_T{i}=20|ga_T{i}=10\n|name_T{i}=[[Klub {i} (piłka)|Klub {i}]]<ref>x|y</ref>\n" for i in range(10))
        day, rows = parse_wiki("tekst {{#invoke:Sports table|main|style=WDL\n|update=17 December 2026<!-- data --> |team_order=" + ", ".join(f"T{i}" for i in range(10)) + "\n" + teams + "|adjust_points_T0=-6\n|res_col_header=QR}} dalej")
        self.assertEqual(day, date(2026, 12, 17)); self.assertEqual(len(rows), 10)
        self.assertEqual((rows[0]["team"], rows[0]["pts"]), ("Klub 1", 25))
        self.assertEqual(next(r for r in rows if r["team"] == "Klub 0")["adj"], -6)

    def test_places_from_the_table_definition(self):
        lp = "|text_CL={{nowrap|[[2027–28 UEFA Champions League#League phase|Champions League league phase]]}}\n|text_CQ=Qualification for the {{nowrap|[[2027–28 UEFA Champions League#Play-off round|Champions League play-off  round]]}}\n|text_EC=Qualification for the [[x|Conference League play-off round]]\n"
        got, odd = zones("{{#invoke:Sports table|main\n|result1=CL|result2=CQ|result3=EC|result4=EU|result5=TI|result6=PO|result7=RG|result8=RP|result9=SP|result10=REL|result11=UP\n<!--|result12=REL-->" + lp
            + "|text_EU=Qualification for the [[a|Europe play-offs]]\n|text_TI=Qualification for the [[a#b|Championship play-offs]]\n|text_PO=Qualification for {{nowrap|Championship play-off}} quarter-finals\n|text_RG=Qualification for the [[a|Relegation play-outs]]\n"
            + "|text_RP=Qualification for the [[#Promotion/relegation play-offs|Relegation play-off]]\n|text_SP=Qualification for the [[a|Premiership play-off final]]\n|text_REL={{nowrap|Relegation to [[a|I liga]]}}\n|text_UP=Promotion to the [[Premier League]]}}")
        self.assertEqual((got, odd), ({1: "cl", 2: "clq", 3: "eclq", 4: "euro", 5: "title", 6: "up_po", 7: "down_gr", 8: "down_po", 9: "down_po", 10: "down", 11: "up"}, []))
        self.assertEqual(zones("|result1=XX|text_XX=Something new"), ({}, ["1: XX = 'Something new'"]))

    def test_race_from_wikipedia(self):
        line = lambda i, who, pts: f"|- style=\"background:#ffffcc\"\n|{i}\n|{who} {{{{chk}}}}\n|{pts}\n|19\n"
        def page(day="2027|2|8", players=None):
            return "x<section begin=WTA singles race />{| \n! [[2027 WTA Finals|Singles race rankings]] {{As of|" + day + "|df=UK|lc=y}}<ref name=\"a\">[[b]]</ref>\n|-\n! No.\n" + "".join(line(i, *p) for i, p in enumerate(players or [
                ("{{flagathlete|[[Iga Świątek]]|POL}}", "2,000"), ("{{noflag}} [[Aryna Sabalenka]]", "1,500"), ("{{flagathlete|''[[Tommy Paul (tennis)|Tommy Paul]]''|USA}}", "900"), ("{{flagathlete|[[Anna Bondar (tennis)|]]|HUN}}", "0") , ("{{flagathlete|[[C D]]|FRA}}", "900"), ("{{flagathlete|[[E F]]|FRA}}", "800"), ("{{flagathlete|[[G H]]|FRA}}", "70")], 1) if p[1] != "0") + "|}\n{{legend|#ffffcc|text=Qualified for the [[2027 WTA Finals]].}}\n<section end=WTA singles race />"
        day, rows = parse_race(page(), "WTA")
        self.assertEqual((day, [(r["pos"], r["name"], r["cc"], r["pts"]) for r in rows][:4]), (date(2027, 2, 8), [(1, "Iga Świątek", "POL", 2000), (2, "Aryna Sabalenka", None, 1500), (3, "Tommy Paul", "USA", 900), (3, "C D", "FRA", 900)])); self.assertEqual(rows[-1]["name"], "G H")
        for bad in (page("2026|11|9"), page().replace("2,000", "200"), page().replace("\n|70\n", "\n|?\n"), "nic"):
            with self.assertRaises(ValueError): parse_race(bad, "WTA")

    def test_playoff_places(self):
        rows = [dict(pos=i) for i in range(1, 16)]; nba_zones(rows)
        self.assertEqual([r.get("zone") for r in rows], ["po"] * 6 + ["playin"] * 4 + [None] * 5)
        e = NHL["E"]; order = ["BOS", "BUF", "DET", "FLA", "MTL", "OTT", "CAR", "CBJ", "NJD", "NYI", "TBL", "TOR", "NYR", "PHI", "PIT", "WSH"]
        rows = [dict(pos=i, conf="E", team=e[t]) for i, t in enumerate(order, 1)]; nhl_zones(rows)
        self.assertEqual({t: r.get("zone") for t, r in zip(order, rows) if r.get("zone")}, dict(BOS="po", BUF="po", DET="po", FLA="wild", MTL="wild", CAR="po", CBJ="po", NJD="po"))

    def test_deductions_and_club_names(self):
        self.assertEqual(deductions("{{#invoke:Sports table|main\n|auto_generate_standings=y\n|name_SHW=[[Sheffield Wednesday F.C.|Sheffield Wednesday]]\n|adjust_points_SHW=−12\n<!--|adjust_points_X=-3-->|name_X=[[X]]\n|adjust_points_X=0\n}}"), {"Sheffield Wednesday": -12})
        self.assertTrue(same_club("Braga", "SC Braga")); self.assertTrue(same_club("Alavés", "Alaves")); self.assertFalse(same_club("Manchester City", "Manchester United"))

    def test_newer_results_from_the_wikipedia_grid(self):
        clubs = ["Arsenal", "Chelsea", "Liverpool", "Man United"]; art = ["Arsenal F.C.", "Chelsea F.C.", "Liverpool F.C.", "Manchester United F.C."]; codes = ["ARS", "CHE", "LIV", "MUN"]
        games = [(date(2026, 12, 20), h, a, 1, 0) for h in clubs for a in clubs if h != a][:10]
        def page(extra="", first="1–0"):
            cells = "".join(f"|match_{codes[clubs.index(h)]}_{codes[clubs.index(a)]}={first if n == 0 else '1–0'}\n" for n, (_, h, a, *_) in enumerate(games))
            return "x {{#invoke:Sports results|main\n|update=26 December 2026\n" + "".join(f"|name_{c}=[[{t}|{t[:7]}]]\n" for c, t in zip(codes, art)) + cells + extra + "}} y"
        new = "|match_MUN_CHE=[https://x.pl 2–2]\n|match_MUN_LIV=\n"
        day, plan = date(2026, 12, 27), {("Man United", "Chelsea"): date(2026, 12, 26)}; go = lambda p, c=None: build.fresh_games("E0", p, games, c, day)
        self.assertEqual(go(page(new)), ([(date(2026, 12, 21), "Man United", "Chelsea", 2, 2, False)], False), "bez terminarza nie wiemy, czy to wszystko")
        self.assertEqual(go(page(new), plan), ([(date(2026, 12, 26), "Man United", "Chelsea", 2, 2, True)], True))
        self.assertEqual(go(page(), plan), ([], False), "mecz się odbył, wyniku brak"); self.assertEqual(go(page(), {}), ([], True)); self.assertEqual(go("", {}), ([], False))
        self.assertEqual(go(page(new, "0–5"), plan), ([], False), "niezgodny wynik: Wikipedii nie bierzemy")
        self.assertEqual(go(page(new.replace("[https://x.pl 2–2]", "[[Rywalizacja klubów|2–2]]")), plan)[0][0][3:5], (2, 2))
        self.assertEqual(go(page(new).replace("Sports results", "Sports table"), plan)[1], True)

    def test_extra_football_columns(self):
        g = [(date(2026, 12, 1), "A", "B", 2, 1), (date(2026, 12, 8), "B", "A", 0, 0), (date(2026, 12, 15), "A", "B", 3, 0)]
        self.assertEqual(build.extras(g, [("A", "B", 1.5, .5), ("B", "A", 1.0, 2.0)])["A"], dict(o25=67, btts=33, xg=1.75, xga=.75))
        self.assertEqual(build.extras(g, [])["B"], dict(o25=67, btts=33))

    def test_valve_table(self):
        md = "| Standing | Points | Team Name | Roster | |\n| :- | -: | :- | :- | :- |\n| 1        |   1959 | MOUZ                 | PR, Spinx | [details](x.md) |\n"
        self.assertEqual(parse_valve(md), [dict(pos=1, team="MOUZ", pts=1959, roster="PR, Spinx")])

    def test_cs2_team_names_and_countries(self):
        self.assertEqual(build.CS2_TEAMS["Vitality"], ("Team Vitality", "fr")); self.assertEqual(build.CS2_TEAMS["MOUZ"], ("MOUZ", "de"))
        self.assertTrue(all(cc is None or len(cc) == 2 for _, cc in build.CS2_TEAMS.values()))

    def test_nhl_splits_overtime_wins_and_losses(self):
        g = lambda d, t, o, f, a, ice=3600: dict(team=t, opposingTeam=o, goalsFor=str(f), goalsAgainst=str(a), gameDate=d, iceTime=str(ice))
        raw = [x for d, f, a, ice in (("20261001", 3, 1, 3600), ("20261003", 2, 1, 3700), ("20261005", 2, 2, 3900)) for x in (g(d, "BOS", "NYR", f, a, ice), g(d, "NYR", "BOS", a, f, ice))]
        rows = {r["team"]: r for r in build.nhl_rows(raw, {("20261005", frozenset(("BOS", "NYR"))): "BOS"}, False)}
        bos, nyr = rows["Boston Bruins"], rows["New York Rangers"]
        self.assertEqual((bos["w"], bos["otw"], bos["pts"]), (3, 2, 6)); self.assertEqual((nyr["l"], nyr["otl"], nyr["pts"]), (1, 2, 2))
        for r in rows.values(): self.assertEqual(r["p"], r["w"] + r["l"] + r["otl"])

    def test_streak(self):
        self.assertEqual((streak("wlll"), streak("w"), streak("")), ("l3", "w1", ""))


if __name__ == "__main__":
    unittest.main()
