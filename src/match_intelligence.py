"""Precomputed match intelligence for the public PREDYKTOR dashboard.

All calculations run in the private pipeline. The browser only consumes the
resulting match-intelligence.json snapshot.
"""
from __future__ import annotations

import csv
import json
import re
import unicodedata
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from standings.form import lead, resolver, turn


ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = ROOT / "archiwum"
RANKINGS = ROOT / "data" / "rankings"
DAILY = ROOT / "data" / "archives"


def normalize_name(value: object) -> str:
    raw = unicodedata.normalize("NFKD", str(value or ""))
    raw = "".join(ch for ch in raw if not unicodedata.combining(ch)).casefold()
    raw = raw.translate(str.maketrans({"ł": "l", "ø": "o", "đ": "d", "ß": "ss", "æ": "ae", "œ": "oe"}))
    return " ".join(re.sub(r"[^a-z0-9]+", " ", raw).split())


def name_keys(value: object) -> set[str]:
    normalized = normalize_name(value)
    if not normalized:
        return set()
    tokens = normalized.split()
    keys = {normalized}
    if len(tokens) > 1:
        keys.add(" ".join(sorted(tokens)))
    return keys


def parse_day(value: object) -> date | None:
    raw = str(value or "").strip()
    for fmt in ("%Y%m%d", "%Y-%m-%d", "%Y/%m/%d"):
        try:
            return datetime.strptime(raw[:10], fmt).date()
        except ValueError:
            pass
    return None


def number(value: object) -> float | None:
    try:
        raw = str(value or "").strip()
        if not raw:
            return None
        result = float(raw)
        return result if result >= 0 else None
    except (TypeError, ValueError):
        return None


def _csv_paths(tour: str):
    """Use the annual ATP/WTA CSV archives, always including the newest year.

    Keep older annual files for long-range H2H and form history; recent rolling
    statistics naturally come from the newest annual file as well.
    """
    folders = ("ATP", "Challanger", "Qualify") if tour == "ATP" else ("WTA",)
    for folder in folders:
        directory = ARCHIVE / folder
        if not directory.exists():
            continue
        annual = []
        for path in directory.glob("*.csv"):
            match = re.fullmatch(r"(?:atp-|wta-)?(20\d{2})\.csv", path.name, re.IGNORECASE)
            if match:
                annual.append((int(match.group(1)), path))
        for _, path in sorted(annual, key=lambda item: item[0], reverse=True):
            yield path, folder


def load_matches(tour: str) -> list[dict]:
    """Load completed archive matches, deduplicating cross-folder copies."""
    rows: dict[tuple, dict] = {}
    priority = {"ATP": 0, "WTA": 0, "Qualify": 1, "Challanger": 2}
    for path, folder in _csv_paths(tour):
        try:
            with path.open("r", encoding="utf-8-sig", newline="") as handle:
                for raw in csv.DictReader(handle):
                    day = parse_day(raw.get("tourney_date") or raw.get("match_date"))
                    winner = str(raw.get("winner_id") or "").strip()
                    loser = str(raw.get("loser_id") or "").strip()
                    if not day or not winner or not loser or winner == loser:
                        continue
                    score = " ".join(str(raw.get("score") or "").split())
                    key = (day, tuple(sorted((winner, loser))), score)
                    item = dict(raw)
                    item.update(
                        _day=day,
                        _winner_id=winner,
                        _loser_id=loser,
                        _winner_name=str(raw.get("winner_name") or "").strip(),
                        _loser_name=str(raw.get("loser_name") or "").strip(),
                        _folder=folder,
                        _source=path.name,
                    )
                    previous = rows.get(key)
                    if previous is None or priority.get(folder, 99) < priority.get(previous["_folder"], 99):
                        rows[key] = item
        except (OSError, UnicodeError, csv.Error):
            continue
    return sorted(rows.values(), key=lambda row: (row["_day"], row["_source"]))


def _games(score: str) -> tuple:
    """Same gemy w setach; tie-breaki archiwa zapisują różnie."""
    return tuple(re.findall(r"(\d+)-(\d+)", re.sub(r"\([^)]*\)", "", score)))


def _clock(value: object) -> str:
    """Czas z bieżących wyników: „131.08” to 131 minut i 8 sekund."""
    found = re.fullmatch(r"(\d+)(?:\.(\d{1,2}))?", str(value or "").strip())
    minutes = int(found[1]) + (int(found[2] or 0) >= 30) if found else 0
    return str(minutes) if minutes else ""


def _daily_stats(raw: dict, a_side: str, b_side: str, score: str) -> dict:
    """Gemy serwisowe i breakpointy z bieżących wyników. Tylko gdy liczba gemów zgadza się z wynikiem; dane ATP są często urwane."""
    held = [number(raw.get(f"stat_servgamesplayed_{x}") or raw.get(f"stat_service_games_played_{x}")) for x in "ab"]
    faced = [number(raw.get(f"stat_breakptsplayed_{y}") or raw.get(f"stat_break_points_faced_{x}")) for x, y in ("ab", "ba")]
    lost = [number(raw.get(f"stat_breakptsconv_{y}") or raw.get(f"stat_break_points_won_{y}")) for y in "ba"]
    played = sum(int(x) + int(y) - ({x, y} == {"7", "6"}) for x, y in _games(score))
    if None in held + faced + lost or sum(held) != played:
        return {}
    return {
        f"{side}_{key}": str(int(value))
        for side, n in ((a_side, 0), (b_side, 1))
        for key, value in (("SvGms", held[n]), ("bpFaced", faced[n]), ("bpSaved", faced[n] - lost[n]))
    }


def add_daily(tour: str, matches: list[dict], folder: Path | None = None) -> list[dict]:
    """Dokłada bieżące wyniki (data/archives), jedyne z prawdziwym dniem meczu (29.12.2026).

    Archiwa roczne znają tylko początek turnieju. Mecz, który jest w obu miejscach, dostaje z
    bieżących wyników dzień i czas; pozostałe dochodzą jako nowe. `_exact` = znamy dzień meczu.
    """
    ids: dict[str, set[str]] = defaultdict(set)
    recent = max((match["_day"] for match in matches), default=date.today()) - timedelta(days=1100)
    for match in matches:
        if match["_day"] >= recent:
            for side in ("winner", "loser"):
                ids[match[f"_{side}_name"]].add(match[f"_{side}_id"])
    who = resolver([name for name, found in ids.items() if name and len(found) == 1])
    pairs: dict[frozenset, list[dict]] = defaultdict(list)
    result = [dict(match) for match in matches]
    for match in result:
        pairs[frozenset((match["_winner_id"], match["_loser_id"]))].append(match)
    surfaces = {"H": "Hard", "C": "Clay", "G": "Grass"}
    for path in sorted((folder or DAILY).glob(f"{tour.lower()}-20[0-9][0-9].csv")):
        with path.open("r", encoding="utf-8-sig", newline="") as handle:
            for raw in csv.DictReader(handle):
                day = parse_day(raw.get("match_date"))
                kind = (raw.get("result_type") or "regular").lower()
                a, b, winner = raw["player_a"], raw["player_b"], raw["winner"]
                if not day or kind not in ("regular", "retirement") or winner not in (a, b) or a == b:
                    continue
                # Wynik od strony zawodnika A, tylko w wierszach ze strony ATP od strony zwycięzcy.
                score = re.sub(r"\((\d+)-(\d+)\)", lambda m: f"({min(int(m[1]), int(m[2]))})", raw["score"])
                score = " ".join(re.sub(r"(?<!\d)0-0\b", "", score).split())
                if winner == b and raw.get("source_provider") != "ATP":
                    score = turn(score)
                if kind == "regular" and lead(score) <= 0:
                    continue
                names = (winner, b if winner == a else a)
                full = [who(name) for name in names]
                keys = [next(iter(ids[name])) if name else f"?{short}" for name, short in zip(full, names)]
                minutes = _clock(raw.get("duration"))
                stats = _daily_stats(raw, *(("w", "l") if winner == a else ("l", "w")), score)
                twin = next((m for m in pairs[frozenset(keys)] if not m.get("_exact") and 0 <= (day - m["_day"]).days <= 16
                             and _games(str(m.get("score") or "")) == _games(score)), None)
                if twin:
                    twin.update(_day=day, _exact=True, minutes=twin.get("minutes") or minutes)
                    continue
                if any(m.get("_exact") and m["_day"] == day for m in pairs[frozenset(keys)]):
                    continue
                if kind == "retirement" and not re.search("ret", score, re.I):
                    score += " RET"
                code = str(raw.get("surface") or "").strip().upper()
                item = {
                    "score": score, "minutes": minutes, "tourney_name": str(raw.get("tournament") or "").split(" - ")[0].strip() or None,  # bez dopisku „- Limoges, FRA”
                    "surface": surfaces.get(code[-1:], raw.get("surface") or None), **stats,
                    "_day": day, "_exact": True, "_winner_id": keys[0], "_loser_id": keys[1],
                    "_winner_name": full[0] or re.sub(r"\.(?=\S)", ". ", names[0]), "_loser_name": full[1] or re.sub(r"\.(?=\S)", ". ", names[1]),
                    "_folder": "daily", "_source": path.name,
                }
                result.append(item)
                pairs[frozenset(keys)].append(item)
    return sorted(result, key=lambda row: (row["_day"], row["_source"]))


def recent_minutes(matches: list[dict], today: date) -> dict[str, list]:
    """Mecze z ostatnich tygodni: id zawodnika -> [[dzień, minuty]]. Dzień None: znamy tylko początek turnieju.

    Z tego serwer liczy minuty na korcie z 7 dni wstecz od dnia, w którym ktoś patrzy (właściciel, 29.12.2026, 15:18).
    Zawodnik, którego nie rozpoznaliśmy, jest pod „?nazwisko”.
    """
    found: dict[str, list] = defaultdict(list)
    for match in matches:
        if match["_day"] < today - timedelta(days=21):
            continue
        minutes = number(match.get("minutes"))
        row = [match["_day"].isoformat() if match.get("_exact") else None, round(minutes) if minutes else None]
        for side in ("winner", "loser"):
            found[match[f"_{side}_id"]].append(row)
    return dict(found)


def week_minutes(recent: dict[str, list], player_id: str, name: str, today: date) -> int | None:
    """Ta sama reguła co weekMinutes w workers/shared/tip-odds.ts. None: brakuje dnia albo czasu któregoś meczu."""
    words = {word for word in normalize_name(name).split() if len(word) > 1}
    if any(key.startswith("?") and words & set(normalize_name(key).split()) for key in recent):
        return None
    rows, first = recent.get(player_id, []), (today - timedelta(days=7)).isoformat()
    if any(day is None for day, _ in rows):
        return None
    week = [minutes for day, minutes in rows if first < day <= today.isoformat()]
    return None if None in week else sum(week)


def _rank_index(tour: str) -> tuple[dict[str, dict], str | None]:
    path = RANKINGS / tour.lower() / "latest.json"
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}, None
    candidates: dict[str, list[dict]] = defaultdict(list)
    for player in payload.get("players", []):
        entry = {
            "rank": player.get("rank"),
            "points": player.get("points"),
            "ranking_date": player.get("ranking_date") or payload.get("ranking_date"),
        }
        for key in name_keys(player.get("name")):
            candidates[key].append(entry)
    result = {key: values[0] for key, values in candidates.items() if len(values) == 1}
    return result, payload.get("ranking_date")


def _player_stats(matches: list[dict], player_id: str, before: date) -> dict:
    own = []
    for match in matches:
        if match["_day"] >= before:
            continue
        if match["_winner_id"] == player_id:
            side = "w"
        elif match["_loser_id"] == player_id:
            side = "l"
        else:
            continue
        own.append((match, side))

    def within(days: int):
        cutoff = before - timedelta(days=days)
        return [(match, side) for match, side in own if cutoff <= match["_day"] < before]

    def court_minutes(items):
        values = [number(match.get("minutes")) for match, _ in items]
        values = [value for value in values if value is not None]
        return round(sum(values), 1) if values else None

    month = within(30)
    first_in = first_won = second_won = service_points = 0.0
    serve_rows = 0
    for match, side in month:
        svpt = number(match.get(f"{side}_svpt"))
        first = number(match.get(f"{side}_1stIn"))
        first_w = number(match.get(f"{side}_1stWon"))
        second_w = number(match.get(f"{side}_2ndWon"))
        if svpt is None or first is None or first_w is None or second_w is None:
            continue
        if first > svpt:
            continue
        service_points += svpt
        first_in += first
        first_won += first_w
        second_won += second_w
        serve_rows += 1
    second_attempts = service_points - first_in

    def pct(numerator: float, denominator: float):
        return round(numerator / denominator * 100, 1) if denominator > 0 else None

    # Gemy serwisowe i returnowe (21.12.2026): wygrane gemy serwisowe = SvGms - (bpFaced - bpSaved);
    # wygrane gemy returnowe = przełamania rywala / gemy serwisowe rywala. „Lifetime” = całe archiwum
    # (od 2020); „last 5” = 5 ostatnich meczów przed tym meczem, które mają statystyki.
    # Breakpointy (27.12.2026): wykorzystane = przełamania rywala / breakpointy rywala do obrony (bpFaced);
    # obronione = bpSaved / bpFaced zawodnika. Sumy z meczów, nie średnia procentów z meczów.
    def games(items):
        sv_won = sv_total = rt_won = rt_total = 0.0
        bp_chances = bp_converted = bp_faced = bp_saved = 0
        rows = 0
        for match, side in items:
            other = "l" if side == "w" else "w"
            own_gms, own_faced, own_saved = (number(match.get(f"{side}_{k}")) for k in ("SvGms", "bpFaced", "bpSaved"))
            opp_gms, opp_faced, opp_saved = (number(match.get(f"{other}_{k}")) for k in ("SvGms", "bpFaced", "bpSaved"))
            if None in (own_gms, own_faced, own_saved, opp_gms, opp_faced, opp_saved) or not own_gms or not opp_gms:
                continue
            own_broken, opp_broken = own_faced - own_saved, opp_faced - opp_saved
            if own_broken < 0 or opp_broken < 0 or own_broken > own_gms or opp_broken > opp_gms:
                continue
            sv_won += own_gms - own_broken
            sv_total += own_gms
            rt_won += opp_broken
            rt_total += opp_gms
            bp_chances += int(opp_faced)
            bp_converted += int(opp_broken)
            bp_faced += int(own_faced)
            bp_saved += int(own_saved)
            rows += 1
        breaks = {
            "bp_converted_pct": pct(bp_converted, bp_chances), "bp_converted": bp_converted, "bp_chances": bp_chances,
            "bp_saved_pct": pct(bp_saved, bp_faced), "bp_saved": bp_saved, "bp_faced": bp_faced,
        }
        return pct(sv_won, sv_total), pct(rt_won, rt_total), rows, breaks

    def game_block(items):
        newest_first = sorted(items, key=lambda item: item[0]["_day"], reverse=True)
        with_games = [item for item in newest_first if number(item[0].get("w_SvGms")) and number(item[0].get("l_SvGms"))]
        sgw_all, rgw_all, games_all, breaks_all = games(items)
        sgw_5, rgw_5, games_5, breaks_5 = games(with_games[:5])
        minutes5 = [number(match.get("minutes")) for match, _ in newest_first[:5]]
        minutes5 = [value for value in minutes5 if value is not None]
        return {
            "service_games_won_pct_lifetime": sgw_all,
            "service_games_won_pct_last5": sgw_5,
            "return_games_won_pct_lifetime": rgw_all,
            "return_games_won_pct_last5": rgw_5,
            **{f"{key}_lifetime": value for key, value in breaks_all.items()},
            **{f"{key}_last5": value for key, value in breaks_5.items()},
            "games_sample_matches_lifetime": games_all,
            "games_sample_matches_last5": games_5,
            "minutes_last5": round(sum(minutes5), 1) if minutes5 else None,
            "minutes_sample_last5": len(minutes5),
        }

    # Te same wskaźniki osobno dla nawierzchni (21.12.2026) — przełącznik w kafelku H2H.
    by_surface = {
        surface: game_block([item for item in own if str(item[0].get("surface") or "").strip().lower() == surface.lower()])
        for surface in ("Hard", "Clay", "Grass")
    }

    return {
        **game_block(own),
        "by_surface": by_surface,
        "court_minutes_7d": court_minutes(within(7)),
        "court_minutes_30d": court_minutes(month),
        "matches_7d": len(within(7)),
        "matches_30d": len(month),
        "serve_sample_matches_30d": serve_rows,
        "first_serve_in_pct_30d": pct(first_in, service_points),
        "first_serve_points_won_pct_30d": pct(first_won, first_in),
        "second_serve_points_won_pct_30d": pct(second_won, second_attempts),
    }


def _match_summary(match: dict, player_id: str) -> dict:
    won = match["_winner_id"] == player_id
    opponent = match["_loser_name"] if won else match["_winner_name"]
    score = str(match.get("score") or "")
    if not won:
        score = re.sub(
            r"(\d{1,2})\s*([-:])\s*(\d{1,2})(\([^)]*\))?",
            lambda item: f"{item.group(3)}{item.group(2)}{item.group(1)}{item.group(4) or ''}",
            score,
        )
    return {
        "date": match["_day"].isoformat(),
        "exact": bool(match.get("_exact")),  # False: data to początek turnieju
        "opponent": opponent or None,
        "result": "W" if won else "L",
        "score": score or None,
        "tournament": match.get("tourney_name") or None,
        "surface": match.get("surface") or None,
    }


def _ranking_for_player(rank_index: dict[str, dict], name: str) -> dict:
    for key in name_keys(name):
        if key in rank_index:
            return rank_index[key]
    return {"rank": None, "points": None, "ranking_date": None}


def build_match_intelligence(
    conn,
    archive_player_ids: dict[str, dict[str, str]],
) -> dict:
    """Build per-fixture H2H, player form and recent performance JSON."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT e.id::text AS event_id, e.scheduled_at, e.tournament_name,
                   e.competition_label, e.surface,
                   pa.id::text AS player_a_id, pa.display_name AS player_a,
                   pb.id::text AS player_b_id, pb.display_name AS player_b,
                   COALESCE((
                     SELECT array_agg(DISTINCT a.alias)
                     FROM tennis_player_aliases a
                     WHERE a.player_id=pa.id AND a.status='confirmed'
                   ), ARRAY[]::text[]) AS player_a_aliases,
                   COALESCE((
                     SELECT array_agg(DISTINCT a.alias)
                     FROM tennis_player_aliases a
                     WHERE a.player_id=pb.id AND a.status='confirmed'
                   ), ARRAY[]::text[]) AS player_b_aliases
            FROM tennis_events e
            JOIN tennis_players pa ON pa.id=e.player_a_id
            JOIN tennis_players pb ON pb.id=e.player_b_id
            WHERE e.scheduled_at >= now()
              AND COALESCE(lower(e.status),'scheduled') IN ('scheduled','upcoming','not_started','prematch')
            ORDER BY e.scheduled_at
            """
        )
        events = cur.fetchall()

    atp_matches = add_daily("ATP", load_matches("ATP"))
    wta_matches = add_daily("WTA", load_matches("WTA"))
    today = datetime.now(ZoneInfo("Europe/Warsaw")).date()
    recent = {"ATP": recent_minutes(atp_matches, today), "WTA": recent_minutes(wta_matches, today)}
    atp_ranks, atp_rank_date = _rank_index("ATP")
    wta_ranks, wta_rank_date = _rank_index("WTA")
    output: dict[str, dict] = {}

    for event in events:
        label = f"{event.get('competition_label') or ''} {event.get('tournament_name') or ''}".casefold()
        tour = "WTA" if "wta" in label else "ATP"
        matches = wta_matches if tour == "WTA" else atp_matches
        rank_index = wta_ranks if tour == "WTA" else atp_ranks
        ranking_date = wta_rank_date if tour == "WTA" else atp_rank_date
        id_map = archive_player_ids.get(tour, {})
        player_a_id = id_map.get(str(event["player_a_id"]))
        player_b_id = id_map.get(str(event["player_b_id"]))
        try:
            match_day = event["scheduled_at"].date()
        except AttributeError:
            match_day = datetime.fromisoformat(str(event["scheduled_at"]).replace("Z", "+00:00")).date()

        if not player_a_id or not player_b_id:
            output[str(event["event_id"])] = {
                "tour": tour,
                "ranking_date": ranking_date,
                "head_to_head": {"player_a_wins": None, "player_b_wins": None, "matches": [], "available": False},
                "players": {
                    "a": {"name": event["player_a"], "ranking": _ranking_for_player(rank_index, event["player_a"]),
                          "stats": None, "form": []},
                    "b": {"name": event["player_b"], "ranking": _ranking_for_player(rank_index, event["player_b"]),
                          "stats": None, "form": []},
                },
            }
            continue

        pair = [
            match for match in matches
            if match["_day"] < match_day
            and {match["_winner_id"], match["_loser_id"]} == {player_a_id, player_b_id}
        ]
        pair.sort(key=lambda row: row["_day"], reverse=True)
        a_wins = sum(match["_winner_id"] == player_a_id for match in pair)
        b_wins = len(pair) - a_wins
        h2h_rows = []
        for match in pair:
            winner_id = match["_winner_id"]
            h2h_rows.append({
                **_match_summary(match, player_a_id),
                "winner": match["_winner_name"] if winner_id == player_a_id else match["_loser_name"],
                "player_a_won": winner_id == player_a_id,
            })

        def player_payload(canonical_id: str, archive_id: str, name: str, aliases) -> dict:
            history = [
                match for match in matches
                if match["_day"] < match_day
                and archive_id in (match["_winner_id"], match["_loser_id"])
            ]
            history.sort(key=lambda row: row["_day"], reverse=True)
            form = [_match_summary(match, archive_id) for match in history[:10]]  # do 10 ostatnich meczów (21.12.2026)
            # Use canonical display names and confirmed aliases for the ranking lookup.
            ranking = _ranking_for_player(rank_index, name)
            if ranking.get("rank") is None:
                for alias in aliases or []:
                    ranking = _ranking_for_player(rank_index, alias)
                    if ranking.get("rank") is not None:
                        break
            return {
                "name": name,
                "ranking": ranking,
                "stats": {**_player_stats(matches, archive_id, match_day), "archive_id": archive_id,
                          "minutes_7d": week_minutes(recent[tour], archive_id, name, today)},
                "form": form,
            }

        output[str(event["event_id"])] = {
            "tour": tour,
            "ranking_date": ranking_date,
            "head_to_head": {
                "player_a_wins": a_wins,
                "player_b_wins": b_wins,
                "total_matches": len(pair),
                "available": bool(pair),
                "matches": h2h_rows,
            },
            "players": {
                "a": player_payload(str(event["player_a_id"]), player_a_id, event["player_a"], event.get("player_a_aliases")),
                "b": player_payload(str(event["player_b_id"]), player_b_id, event["player_b"], event.get("player_b_aliases")),
            },
        }

    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "count": len(output),
        "events": output,
        "recent_minutes": recent,
        "sources": {
            "match_history": "ATP/WTA/Challenger/Qualifying CSV archives",
            "ranking_atp_date": atp_rank_date,
            "ranking_wta_date": wta_rank_date,
            "serve_statistics_window_days": 30,
            "court_time_windows_days": [7, 30],
        },
    }
