"""Leakage-safe chronological feature builder for the isolated ML v2 dataset.

Unlabeled upcoming fixtures can be appended to historical rows. Their feature
snapshots use only prior-date history and they never update player histories.
"""
from __future__ import annotations

import csv
import hashlib
import json
import math
import re
from collections import defaultdict
from datetime import date, datetime
from pathlib import Path
from statistics import mean

ROOT = Path(__file__).resolve().parents[2]
STAT_FIELDS = {
    "aces": ("postmatch_ace_{side}", "postmatch_stat_aces_{side}", "postmatch_stat_advanced_shot_stats_aces_{side}"),
    "double_faults": ("postmatch_df_{side}", "postmatch_stat_double_faults_{side}", "postmatch_stat_advanced_serve_stats_double_faults_{side}", "postmatch_stat_dblflt_{side}"),
    "service_points": ("postmatch_svpt_{side}", "postmatch_stat_totservplayed_{side}"),
    "first_serves_in": ("postmatch_1stin_{side}", "postmatch_stat_advanced_serve_stats_first_serve_played_{side}", "postmatch_stat_ptsplayed1stserv_{side}"),
    "first_serves_won": ("postmatch_1stwon_{side}", "postmatch_stat_advanced_serve_stats_first_serve_won_{side}", "postmatch_stat_ptswon1stserv_{side}"),
    "second_serves_won": ("postmatch_2ndwon_{side}",),
    "break_points_saved": ("postmatch_bpsaved_{side}", "postmatch_stat_advanced_break_point_stats_break_points_saved_{side}"),
    "break_points_faced": ("postmatch_bpfaced_{side}", "postmatch_stat_advanced_break_point_stats_break_points_faced_{side}"),
    "service_games": ("postmatch_svgms_{side}", "postmatch_stat_service_games_played_{side}", "postmatch_stat_servgamesplayed_{side}"),
}


def parse_date(value: object) -> date | None:
    raw = str(value or "").strip()
    if not raw:
        return None
    for fmt in ("%Y%m%d", "%Y-%m-%d", "%Y/%m/%d"):
        try:
            return datetime.strptime(raw[:10], fmt).date()
        except ValueError:
            pass
    try:
        return datetime.fromisoformat(raw.replace("Z", "+00:00")).date()
    except ValueError:
        return None


def number(value: object) -> float | None:
    try:
        raw = str(value or "").strip()
        if not raw:
            return None
        parsed = float(raw)
        return parsed if math.isfinite(parsed) else None
    except (TypeError, ValueError):
        return None


def _stat(row: dict, key: str, side: str) -> float | None:
    for pattern in STAT_FIELDS[key]:
        value = number(row.get(pattern.format(side=side)))
        if value is not None:
            return value
    return None


def _match_id(row: dict, match_date: date) -> str:
    players = sorted((str(row["player_a_id"]), str(row["player_b_id"])))
    key = "|".join((
        str(row.get("tour", "")), str(row.get("competition_level", "")),
        match_date.isoformat(), re.sub(r"\s+", " ", str(row.get("tournament_name", "")).casefold()).strip(),
        str(row.get("tournament_id") or ""), str(row.get("event_id") or ""), *players,
    ))
    return hashlib.sha256(key.encode("utf-8")).hexdigest()[:24]


def _mean(values: list[float]) -> float | None:
    return mean(values) if values else None


def _win_rate(matches: list[dict]) -> float | None:
    return sum(int(m["won"]) for m in matches) / len(matches) if matches else None


def _player_features(history: list[dict], surface_history: list[dict], today: date) -> dict:
    last5, last10, last20 = history[-5:], history[-10:], history[-20:]
    last10_stats = {}
    for stat in STAT_FIELDS:
        vals = [m["stats"].get(stat) for m in last10 if m["stats"].get(stat) is not None]
        last10_stats[f"last10_{stat}_avg"] = _mean(vals)
    first_in = [m["stats"].get("first_serves_in") for m in last10 if m["stats"].get("first_serves_in") is not None]
    service_points = [m["stats"].get("service_points") for m in last10 if m["stats"].get("service_points") is not None]
    bp_saved = [m["stats"].get("break_points_saved") for m in last10 if m["stats"].get("break_points_saved") is not None]
    bp_faced = [m["stats"].get("break_points_faced") for m in last10 if m["stats"].get("break_points_faced") is not None]
    return {
        "matches_prior": len(history),
        "win_rate_last5": _win_rate(last5),
        "win_rate_last10": _win_rate(last10),
        "win_rate_last20": _win_rate(last20),
        "surface_matches_prior": len(surface_history),
        "surface_win_rate": _win_rate(surface_history[-20:]),
        "days_since_last_match": (today - history[-1]["date"]).days if history else None,
        "matches_last7d": sum((today - m["date"]).days <= 7 for m in history),
        "matches_last30d": sum((today - m["date"]).days <= 30 for m in history),
        "last10_first_serve_in_rate": (
            sum(first_in) / sum(service_points) if first_in and sum(service_points) > 0 else None
        ),
        "last10_break_points_saved_rate": (
            sum(bp_saved) / sum(bp_faced) if bp_saved and sum(bp_faced) > 0 else None
        ),
        **last10_stats,
    }


def _diff(a: dict, b: dict, key: str) -> float | None:
    av, bv = a.get(key), b.get(key)
    return av - bv if av is not None and bv is not None else None


def _training_eligible(row: dict) -> bool:
    result_type = str(row.get("result_type") or "").casefold()
    score = str(row.get("score") or "").casefold()
    if result_type != "regular":
        return False
    if any(token in score for token in ("w/o", "walkover", "ret", "default", "abandoned")):
        return False
    return row.get("target_a_win") in (0, 1, "0", "1")


def build_features(records: list[dict]) -> tuple[list[dict], dict]:
    parsed, invalid_dates = [], 0
    for source in records:
        row = dict(source)
        dt = parse_date(row.get("match_date"))
        if dt is None:
            invalid_dates += 1
            continue
        row["_date"] = dt
        row["match_id"] = _match_id(row, dt)
        parsed.append(row)

    unique, seen, duplicates = [], set(), 0
    for row in sorted(parsed, key=lambda r: (r["_date"], r.get("source_file", ""), int(r.get("source_row") or 0), str(r.get("event_id") or ""))):
        if row["match_id"] in seen:
            duplicates += 1
            continue
        seen.add(row["match_id"])
        unique.append(row)

    histories = defaultdict(list)
    surface_histories = defaultdict(list)
    elo, surface_elo = defaultdict(lambda: 1500.0), defaultdict(lambda: 1500.0)
    h2h = defaultdict(lambda: [0, 0])
    output = []
    by_day = defaultdict(list)
    for row in unique:
        by_day[row["_date"]].append(row)

    for day in sorted(by_day):
        day_rows = by_day[day]
        for row in day_rows:
            tour = str(row.get("tour") or "")
            a, b = str(row["player_a_id"]), str(row["player_b_id"])
            surface = str(row.get("surface") or "").strip().casefold()
            ha, hb = histories[(tour, a)], histories[(tour, b)]
            sa = surface_histories[(tour, a, surface)] if surface else []
            sb = surface_histories[(tour, b, surface)] if surface else []
            fa, fb = _player_features(ha, sa, day), _player_features(hb, sb, day)
            pair = (tour, min(a, b), max(a, b))
            h = h2h[pair]
            a_is_min = a == min(a, b)
            a_h2h_wins = h[0] if a_is_min else h[1]
            b_h2h_wins = h[1] if a_is_min else h[0]
            total_h2h = sum(h)
            ea, eb = elo[(tour, a)], elo[(tour, b)]
            sea = surface_elo[(tour, a, surface)] if surface else 1500.0
            seb = surface_elo[(tour, b, surface)] if surface else 1500.0
            ra, rb = number(row.get("a_rank_pre")), number(row.get("b_rank_pre"))
            pa, pb = number(row.get("a_rank_points_pre")), number(row.get("b_rank_points_pre"))
            target = row.get("target_a_win")
            label = int(target) if target in (0, 1, "0", "1") else None
            features = {
                "match_id": row["match_id"], "event_id": row.get("event_id"),
                "match_date": day.isoformat(), "tour": tour,
                "competition_level": row.get("competition_level"),
                "surface": row.get("surface"), "player_a_id": a, "player_b_id": b,
                "target_a_win": label, "training_eligible": _training_eligible(row),
                "a_elo_pre": ea, "b_elo_pre": eb, "elo_diff": ea - eb,
                "a_surface_elo_pre": sea, "b_surface_elo_pre": seb,
                "surface_elo_diff": sea - seb if surface else None,
                "h2h_matches_prior": total_h2h,
                "h2h_a_win_rate": a_h2h_wins / total_h2h if total_h2h else None,
                "h2h_b_win_rate": b_h2h_wins / total_h2h if total_h2h else None,
                "rank_diff": rb - ra if ra is not None and rb is not None else None,
                "rank_points_diff": pa - pb if pa is not None and pb is not None else None,
            }
            for key in fa:
                features[f"a_{key}"] = fa[key]
                features[f"b_{key}"] = fb[key]
                if key != "matches_prior":
                    features[f"diff_{key}"] = _diff(fa, fb, key)
            output.append(features)

        # Only completed, labeled matches update histories. Upcoming/unlabeled
        # fixtures get features but can never inject a synthetic result.
        elo_delta, surface_elo_delta = defaultdict(float), defaultdict(float)
        for row in day_rows:
            target = row.get("target_a_win")
            if target not in (0, 1, "0", "1"):
                continue
            tour = str(row.get("tour") or "")
            a, b = str(row["player_a_id"]), str(row["player_b_id"])
            surface = str(row.get("surface") or "").strip().casefold()
            won_a = int(target) == 1
            stats_a = {key: _stat(row, key, "a") for key in STAT_FIELDS}
            stats_b = {key: _stat(row, key, "b") for key in STAT_FIELDS}
            histories[(tour, a)].append({"date": day, "won": won_a, "surface": surface, "stats": stats_a})
            histories[(tour, b)].append({"date": day, "won": not won_a, "surface": surface, "stats": stats_b})
            if surface:
                surface_histories[(tour, a, surface)].append({"date": day, "won": won_a, "surface": surface, "stats": stats_a})
                surface_histories[(tour, b, surface)].append({"date": day, "won": not won_a, "surface": surface, "stats": stats_b})
            pair = (tour, min(a, b), max(a, b))
            if a == min(a, b):
                h2h[pair][0 if won_a else 1] += 1
            else:
                h2h[pair][1 if won_a else 0] += 1
            pre_a, pre_b = elo[(tour, a)], elo[(tour, b)]
            expected_a = 1.0 / (1.0 + 10 ** ((pre_b - pre_a) / 400.0))
            actual_a = 1.0 if won_a else 0.0
            elo_delta[(tour, a)] += 32.0 * (actual_a - expected_a)
            elo_delta[(tour, b)] += 32.0 * ((1.0 - actual_a) - (1.0 - expected_a))
            if surface:
                pre_sa = surface_elo[(tour, a, surface)]
                pre_sb = surface_elo[(tour, b, surface)]
                expected_sa = 1.0 / (1.0 + 10 ** ((pre_sb - pre_sa) / 400.0))
                surface_elo_delta[(tour, a, surface)] += 24.0 * (actual_a - expected_sa)
                surface_elo_delta[(tour, b, surface)] += 24.0 * ((1.0 - actual_a) - (1.0 - expected_sa))
        for key, delta in elo_delta.items():
            elo[key] += delta
        for key, delta in surface_elo_delta.items():
            surface_elo[key] += delta

    report = {
        "input_rows": len(records), "feature_rows": len(output),
        "invalid_date_rows": invalid_dates, "duplicate_rows_removed": duplicates,
        "training_eligible_rows": sum(bool(r["training_eligible"]) for r in output),
        "prediction_only_rows": sum(r["target_a_win"] is None for r in output),
        "same_day_policy": "All matches on a calendar date use a pre-date snapshot; same-day results never enter one another's features.",
        "postmatch_policy": "Match statistics are used only to update player history after the match date; never as features for the same match.",
        "unlabeled_policy": "Rows without target_a_win produce features but never update player history or Elo.",
    }
    return output, report


def write_feature_outputs(features: list[dict], report: dict, out_dir: str | Path | None = None) -> dict:
    out = Path(out_dir) if out_dir else ROOT / "training" / "ml_v2"
    out.mkdir(parents=True, exist_ok=True)
    fields = sorted({key for row in features for key in row})
    with (out / "features.csv").open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        writer.writerows(features)
    (out / "feature_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report
