"""Forma: 5 ostatnich meczów z wynikiem i przeciwnikiem (24.12.2026). W wierszu tabeli: form = litery w/d/l/o, m = opisy do dymka, x = „1” przy meczu
rozstrzygniętym po remisie (dogrywka, karne), np. „00100”, dt = dni meczów; najnowszy na końcu (strona pokazuje go z lewej).
W starszych meczach tenisa znamy tylko początek turnieju; taki dzień ma na początku „*”."""
from __future__ import annotations

import csv
import re
import unicodedata
from collections import defaultdict
from datetime import date
from functools import lru_cache
from pathlib import Path
from zoneinfo import ZoneInfo

LAST = 5


def attach(rows: list[dict], games: list[tuple], key="team") -> None:
    """games chronologicznie: (drużyna, litera wyniku, opis, czy po remisie; to ostatnie tylko w grach zespołowych)."""
    last = defaultdict(list)
    for who, res, text, *extra in games: last[who].append((res, text, bool(extra and extra[0]), str(extra[1]) if len(extra) > 1 else ""))
    for r in rows:
        mine = last[r[key]][-LAST:]
        if mine: r["form"] = "".join(x[0] for x in mine); r["m"] = [x[1] for x in mine]
        if any(x[3] for x in mine): r["dt"] = [x[3] for x in mine]
        if any(x[2] for x in mine): r["x"] = "".join("01"[x[2]] for x in mine)


def team_games(games: list[tuple]) -> list[tuple[str, str, str, bool, date]]:
    """(dzień, gospodarz, gość, wynik, wynik, dopisek): opis „1:0 GKS Katowice” zawsze od strony drużyny z wiersza. Dopisek (dogrywka, karne) zmienia porażkę w „o”."""
    out = []
    for d, h, a, x, y, note in games:
        for t, o, p, q in ((h, a, x, y), (a, h, y, x)): out.append((t, "w" if p > q else "d" if p == q else "o" if note else "l", f"{p}:{q} {o}", bool(note), d))
    return out


# ---------- tenis ----------
ROUNDS = {r: i for i, r in enumerate(("Q1", "Q2", "Q3", "Q4", "RR", "R128", "R64", "R32", "R16", "QF", "SF", "BR", "F"))}


def tokens(name: str) -> list[str]:
    s = "".join(c for c in unicodedata.normalize("NFKD", name.lower().replace("ł", "l").replace("ø", "o").replace("đ", "d")) if not unicodedata.combining(c))
    return re.sub(r"[^a-z ]+", " ", s.replace("'", "").replace("’", "")).split()


def resolver(names: list[str]):
    """Nazwisko ze źródła wyników -> zawodnik z rankingu. Przy dwóch możliwych nie zgadujemy."""
    known = [(n, frozenset(tokens(n))) for n in names]; by_token, exact = defaultdict(set), defaultdict(set)
    for i, (n, t) in enumerate(known):
        exact[t].add(n)
        for x in t: by_token[x].add(i)

    @lru_cache(maxsize=None)
    def who(name: str) -> str | None:
        t = tokens(name); full, short = frozenset(x for x in t if len(x) > 1), [x for x in t if len(x) == 1]
        if not full or len(t) < 2: return None
        if not short and len(exact[full]) == 1: return next(iter(exact[full]))
        found = set()
        for i in set().union(*(by_token[x] for x in full)):
            n, p = known[i]
            if short:
                rest = [x for x in p if x not in full]
                ok = full <= p and all(any(x.startswith(s) for x in rest) for s in short)
            else: ok = len(full & p) >= 2 and (full <= p or p <= full)
            if ok: found.add(n)
        return found.pop() if len(found) == 1 else None
    return who


def score(raw: str, flip: bool) -> str:
    """„7-6(5) 6-4 RET” -> „7:6(5) 6:4 (krecz)”; flip odwraca na stronę drugiego zawodnika."""
    sets = [(y, x, tb) if flip else (x, y, tb) for x, y, tb in re.findall(r"(\d+)-(\d+)(?:\((\d+)\))?", raw)]
    return " ".join(f"{x}:{y}" + (f"({tb})" if tb else "") for x, y, tb in sets) + (" (krecz)" if re.search(r"ret|def", raw, re.I) else "")


def turn(raw: str) -> str:
    return re.sub(r"(\d+)-(\d+)", r"\2-\1", raw)


def lead(raw: str) -> int:
    return sum((int(x) > int(y)) - (int(x) < int(y)) for x, y in re.findall(r"(\d+)-(\d+)", raw))


def tennis_games(tour: str, root: Path, names: list[str], today: date) -> list[tuple[str, str, str]]:
    who, found = resolver(names), []
    rows = lambda p: csv.DictReader(p.open(encoding="utf-8-sig", newline="")) if p.exists() else ()
    # Archiwa roczne: data to początek turnieju, wynik zawsze od strony zwycięzcy.
    for folder in (("ATP", "Challanger", "Qualify") if tour == "ATP" else ("WTA",)):
        for y in (today.year - 1, today.year):
            for r in rows(root / "archiwum" / folder / f"{y}.csv"):
                if re.search(r"w/?o|walk", r["score"], re.I) or not lead(r["score"]): continue
                d = r["tourney_date"]; d = date(int(d[:4]), int(d[4:6]), int(d[6:8]))
                found.append(((d, ROUNDS.get(r["round"], 5), int(r["match_num"] or 0)), r["winner_name"], r["loser_name"], r["score"]))
    # Bieżące wyniki (codziennie). Wynik jest od strony zawodnika A, tylko w wierszach ze strony ATP od strony zwycięzcy.
    seen = {}
    for y in (today.year - 1, today.year):
        for n, r in enumerate(rows(root / "data/archives" / f"{tour.lower()}-{y}.csv")):
            kind = (r.get("result_type") or "regular").lower(); a, b, w = r["player_a"], r["player_b"], r["winner"]
            if kind not in ("regular", "retirement") or w not in (a, b): continue
            # „7-6(7-5)” -> „7-6(5)”, bez pustych setów „0-0”.
            raw = re.sub(r"\((\d+)-(\d+)\)", lambda m: f"({min(int(m[1]), int(m[2]))})", r["score"]); raw = re.sub(r"\s0-0\b", "", raw)
            if w == b and r["source_provider"] != "ATP": raw = turn(raw)
            if kind == "regular" and lead(raw) <= 0: continue
            if kind == "retirement" and not re.search("ret", raw, re.I): raw += " RET"
            d = date.fromisoformat(r["match_date"][:10]); item = ((d, 0, n), w, b if w == a else a, raw)
            seen[frozenset((who(item[1]) or item[1], who(item[2]) or item[2])), score(raw, False)] = d; found.append(item)
    out, tidy = [], lambda n: re.sub(r"\.(?=\S)", ". ", n)
    for (d, rnd, num), w, l, raw in sorted(found, key=lambda x: x[0]):
        pw, pl = who(w), who(l)
        twin = seen.get((frozenset((pw or w, pl or l)), score(raw, False)))
        if rnd and twin and 0 <= (twin - d).days <= 16: continue   # ten sam mecz jest też w bieżących wynikach
        day = ("*" if rnd else "") + d.isoformat()
        if pw: out.append((pw, "w", f"{score(raw, False)} {pl or tidy(l)}", False, day))
        if pl: out.append((pl, "l", f"{score(raw, True)} {pw or tidy(w)}", False, day))
    return out


def births(tour: str, root: Path, names: list[str], today: date) -> dict[str, date]:
    """Data urodzenia z wieku zawodnika w archiwach meczów (dokładność do ok. 1 dnia; mediana odsiewa pomyłki źródła)."""
    who, found = resolver(names), defaultdict(list)
    for folder in (("ATP", "Challanger", "Qualify") if tour == "ATP" else ("WTA",)):
        for y in range(2020, today.year + 1):
            path = root / "archiwum" / folder / f"{y}.csv"
            for r in csv.DictReader(path.open(encoding="utf-8-sig", newline="")) if path.exists() else ():
                d = r["tourney_date"]
                for k in ("winner", "loser"):
                    if r[k + "_age"] and (n := who(r[k + "_name"])): found[n].append(date(int(d[:4]), int(d[4:6]), int(d[6:8])).toordinal() - float(r[k + "_age"]) * 365.25)
    return {n: date.fromordinal(round(sorted(v)[len(v) // 2])) for n, v in found.items()}


def age(born: date, today: date) -> int:
    return today.year - born.year - ((today.month, today.day) < (born.month, born.day))


def wikidata_query(names: list[str], tour: str) -> str:
    labels = " ".join('"' + re.sub(r'["\\\\]', "", n) + '"@en' for n in names)
    return ("SELECT ?n ?b WHERE { VALUES ?n { " + labels + " } ?p rdfs:label|skos:altLabel ?n ; wdt:P106 wd:Q10833314 ; wdt:P21 " + ("wd:Q6581097" if tour == "ATP" else "wd:Q6581072")
            + " ; p:P569/psv:P569 [ wikibase:timeValue ?b ; wikibase:timePrecision 11 ] . FILTER(YEAR(?b) > 1975) }")


def wikidata_births(data: dict) -> dict[str, date]:
    """Tylko zawodnicy z jedną datą: dwie różne oznaczają imienników albo spór w źródle."""
    found = defaultdict(set)
    for r in data["results"]["bindings"]: found[r["n"]["value"]].add(r["b"]["value"][:10])
    return {n: date.fromisoformat(next(iter(v))) for n, v in found.items() if len(v) == 1}


# ---------- CS2 (PandaScore, za zgodą udzieloną właścicielowi; tylko z bazy) ----------
CS2_NAMES = {"G2 Esports": ["G2"], "BB Team": ["BB Team", "BetBoom Team"], "The MongolZ": ["TheMongolz"], "Ninjas in Pyjamas": ["NIP"], "Nemiga Gaming": ["Nemiga"], "Team Liquid": ["Liquid"], "Team Vitality": ["Vitality"], "Team Spirit": ["Spirit"],
             "PVISION": ["PVISION", "PARIVISION"], "Luminosity Gaming": ["Luminosity"], "SINNERS Esports": ["Sinners"], "FaZe Clan": ["FaZe"], "Imperial Esports": ["Imperial"], "Sangal Esports": ["Sangal"], "Lynn Vision Gaming": ["Lynn Vision"], "BBL Esports": ["BBL"],
             "9z Team": ["9z"], "IC Esports": ["Inner Circle Esports"], "IC Academy": ["Inner Circle Academy"], "Betclic Apogee Esports": ["Apogee Esports"], "KOI": ["Movistar KOI"], "Nexus Gaming": ["Nexus"], "Team Voca": ["Voca"], "Phantom Esports": ["Phantom"],
             "paiN Gaming": ["paiN"], "WhiteBIT Team": ["WBT"], "WhiteBIT Academy": ["WBT Academy"], "33": ["33", "BET-M 33"], "5star eSports": ["5star"], "BARCA esports": ["BARCA"], "Natus Vincere Junior": ["NAVI Junior"], "Life's A Game": ["LAG Gaming"],
             "Team Spirit Academy": ["Spirit Academy"], "1win": ["1WIN", "THE ONE"], "ex-INOX": ["ex-INOX Division"], "Movistar KOI": ["Movistar KOI", "KOI"]}
CS2_SQL = """SELECT home, away, home_maps, away_maps, start_at FROM public.cs2_matches
WHERE status = 'finished' AND NOT coalesce(forfeit, false) AND home_maps IS NOT NULL AND away_maps IS NOT NULL AND start_at > now() - interval '120 days'
  AND (lower(trim(home)) = ANY(%s) OR lower(trim(away)) = ANY(%s)) ORDER BY start_at"""


def cs2_games(teams: list[str], matches: list[tuple]) -> list[tuple[str, str, str]]:
    ours = {n.lower(): t for t in teams for n in CS2_NAMES.get(t, [t])}; name = lambda n: ours.get(n.strip().lower(), n.strip()); out = []
    for h, a, x, y, at in matches:
        for t, o, p, q in ((h, a, x, y), (a, h, y, x)):
            if t.strip().lower() in ours: out.append((name(t), "w" if p > q else "d" if p == q else "l", f"{p}:{q} {name(o)}", False, at.astimezone(ZoneInfo("Europe/Warsaw")).date()))
    return out


def cs2_matches(teams: list[str], url: str) -> list[tuple]:
    import psycopg
    keys = [n.lower() for t in teams for n in CS2_NAMES.get(t, [t])]
    with psycopg.connect(url, connect_timeout=30) as c: return c.execute(CS2_SQL, (keys, keys)).fetchall()
