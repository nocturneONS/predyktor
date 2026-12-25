from scripts.moviodds_check import margin, summary


def test_margin_and_summary_hide_prices():
    quotes = [{"group_id": 40, "group_name": "Full Time Result", "odds_dec": o} for o in (2.0, 4.0, 4.0)]
    assert margin(quotes) == 1.0 and margin(quotes[:1]) is None
    got = summary("soccer", {"matches": [{"league": "L", "quotes": quotes}] * 3 + [{"in_play": True, "quotes": quotes}]})
    assert got["matches"] == 3 and got["margins"] == {"40 Full Time Result": [3, 1.0]} and "odds" not in str(got["groups"])
