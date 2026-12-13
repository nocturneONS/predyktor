from datetime import datetime, timedelta, timezone
from src.prediction_v2.odds import build_prematch_market_snapshots

START = datetime(2026, 12, 12, 12, 0, tzinfo=timezone.utc)

def row(name, price, observed, **extra):
    return {"event_id":"e1","scheduled_at":START,"player_a_name":"Novak Djokovic",
            "player_b_name":"Carlos Alcaraz","provider":"book","market_id":"m1",
            "approved_market_kind":"match_winner","market_name":"Winner",
            "outcome_name":name,"observed_at":observed,"odds":price,**extra}

def test_two_way_prematch_snapshot_is_devigged():
    rows=[row("Djokovic Novak",2.0,START-timedelta(hours=2)),
          row("Carlos Alcaraz",1.8,START-timedelta(hours=2))]
    snapshots, report=build_prematch_market_snapshots(rows)
    assert len(snapshots)==1
    assert snapshots[0]["odds_a"]==2.0 and snapshots[0]["odds_b"]==1.8
    assert abs(snapshots[0]["market_probability_a"]-(.5/(.5+1/1.8)))<1e-9
    assert report["valid_market_snapshots"]==1

def test_rejects_observations_inside_start_cutoff():
    rows=[row("Novak Djokovic",2,START-timedelta(minutes=4)),
          row("Carlos Alcaraz",1.8,START-timedelta(minutes=4))]
    snapshots, report=build_prematch_market_snapshots(rows)
    assert not snapshots
    assert report["rejected_rows_by_reason"]["inside_start_cutoff"]==2

def test_rejects_post_start_and_unapproved_market():
    rows=[row("Novak Djokovic",2,START+timedelta(minutes=1)),
          row("Carlos Alcaraz",1.8,START-timedelta(hours=1),approved_market_kind="total_games")]
    assert not build_prematch_market_snapshots(rows)[0]

def test_resolves_initials_and_missing_middle_names_when_side_is_unique():
    rows=[row("N. Djokovic",2,START-timedelta(hours=1)),
          row("Carlos A.",1.8,START-timedelta(hours=1))]
    snapshots, report=build_prematch_market_snapshots(rows)
    assert len(snapshots)==1
    assert snapshots[0]["odds_a"]==2
    assert snapshots[0]["odds_b"]==1.8
    assert report["valid_market_snapshots"]==1


def test_resolves_confirmed_alias_even_when_provider_uses_different_display_name():
    rows=[
        row("R. Nadal",2,START-timedelta(hours=1),
            player_a_name="Rafael Nadal", player_a_aliases=["rafael nadal", "r nadal"]),
        row("Carlos Alcaraz",1.8,START-timedelta(hours=1)),
    ]
    snapshots, report=build_prematch_market_snapshots(rows)
    assert len(snapshots)==1
    assert snapshots[0]["odds_a"]==2


def test_does_not_guess_when_surname_matches_both_players():
    rows=[
        row("Williams",2,START-timedelta(hours=1),
            player_a_name="Serena Williams", player_b_name="Venus Williams"),
        row("Another Player",1.8,START-timedelta(hours=1),
            player_a_name="Serena Williams", player_b_name="Venus Williams"),
    ]
    snapshots, report=build_prematch_market_snapshots(rows)
    assert not snapshots
    assert report["rejected_rows_by_reason"]["unresolved_outcome_name"]==2

def test_rejects_stale_two_sided_pair():
    rows=[row("Novak Djokovic",2,START-timedelta(hours=2)),
          row("Carlos Alcaraz",1.8,START-timedelta(minutes=30))]
    snapshots, report=build_prematch_market_snapshots(rows)
    assert not snapshots
    assert report["rejected_rows_by_reason"]["snapshot_pair_too_far_apart"]==1
