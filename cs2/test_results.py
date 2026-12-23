"""Uruchom: python -m cs2.test_results"""
import json

from cs2.results import Api, outcome, parse, settle


def m(status="finished", score=(2, 1), winner=1, **k):
    return {"id": 9, "status": status, "begin_at": "2026-12-23T18:00:00Z", "number_of_games": 3, "forfeit": False, "winner_id": winner, "league": {"name": "BLAST"}, "serie": {"full_name": "Rivals 2026"},
            "tournament": {"name": "Playoffs", "tier": "s"}, "opponents": [{"type": "Team", "opponent": {"id": 1, "name": "Vitality"}}, {"type": "Team", "opponent": {"id": 2, "name": "Spirit"}}],
            "results": [{"team_id": 2, "score": score[1]}, {"team_id": 1, "score": score[0]}], **k}


r = parse(m())
assert (r["home"], r["hm"], r["am"], r["tournament"]) == ("Vitality", 2, 1, "Rivals 2026 Playoffs")
assert outcome(r) == {"status": "final", "home": 2, "away": 1, "source": "pandascore"}
assert parse(m(opponents=[])) is None                                    # drużyny nieznane
assert parse(m("running", (1, 0)))["hm"] is None and outcome(parse(m("running", (1, 0)))) is None
assert outcome(parse(m(winner=2))) is None                                # zwycięzca nie zgadza się z mapami
assert outcome(parse(m(score=(1, 0)))) is None                            # niedokończony mecz do dwóch wygranych
assert outcome(parse(m(score=(1, 1), winner=None, number_of_games=2)))["home"] == 1
assert outcome(parse(m(forfeit=True)))["status"] == "walkover" and outcome(parse(m("canceled")))["status"] == "cancelled"

tip = ("u", "9", "1", "2")
moves, res, odd = settle([tip], {"9": r})
assert not moves and not odd and json.loads(res[0][0])["home"] == 2
_, res, _ = settle([("u", "9", "2", "1")], {"9": r})                      # źródło zamieniło strony
assert json.loads(res[0][0]) == {"status": "final", "home": 1, "away": 2, "source": "pandascore"}
assert settle([("u", "9", "1", "3")], {"9": r})[2] == ["9"]
moves, res, _ = settle([tip], {"9": parse(m("not_started", begin_at="2026-12-24T10:00:00Z"))})
assert moves == [("2026-12-24T10:00:00Z", "u", "2026-12-24T10:00:00Z")] and not res


class Session:
    n = 0

    def get(self, url, params, headers, timeout):
        assert url.endswith("/csgo/matches/past") and headers["Authorization"] == "Bearer k"
        Session.n += 1
        if Session.n == 2:  # limit tempa: ta sama strona jeszcze raz
            Session.page = params["page[number]"]
            return type("R", (), {"status_code": 429})()
        assert Session.n != 3 or params["page[number]"] == Session.page
        return type("R", (), {"status_code": 200, "raise_for_status": lambda s: None, "json": lambda s: [0] * (100 if Session.n < 4 else 40)})()


assert sum(len(p) for p in Api("k", Session(), 0, (0,)).pages("past", 10)) == 240 and Session.n == 4
print("cs2 results: OK")
