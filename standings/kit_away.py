"""Koszulki wyjazdowe (właściciel, 31.12.2026, 17:44: Cagliari i Genoa miały w meczu identyczne koszulki).

Gdy stroje obu drużyn są zbyt podobne, gość dostaje strój wyjazdowy, jak w prawdziwym meczu. Strój powstaje sam z barw klubu: biały, czarny albo w jednym
z kolorów klubu, zawsze ten, który najbardziej różni się od własnego stroju domowego i od wszystkich podobnych gospodarzy.
packed() trafia do logos.json jako „away” (standings/logos.py), a stroje rysuje standings/kit_render.py.
"""
from __future__ import annotations

from functools import lru_cache

from standings.kits import KITS

NEAR = 40  # różnica, poniżej której koszulek w małym rozmiarze nie da się szybko odróżnić


@lru_cache(None)
def lab(v: str) -> tuple[float, float, float]:
    c = [int(v[i:i + 2], 16) / 255 for i in (1, 3, 5)]; r, g, b = (x / 12.92 if x <= .04045 else ((x + .055) / 1.055) ** 2.4 for x in c)
    f = lambda t: t ** (1 / 3) if t > .008856 else 7.787 * t + 16 / 116
    x, y, z = f((.4124 * r + .3576 * g + .1805 * b) / .9505), f(.2126 * r + .7152 * g + .0722 * b), f((.0193 * r + .1192 * g + .9505 * b) / 1.089)
    return 116 * y - 16, 500 * (x - y), 200 * (y - z)


@lru_cache(None)
def gap(a: str, b: str) -> float: return sum((x - y) ** 2 for x, y in zip(lab(a), lab(b))) ** .5


def shares(kit: dict) -> list[tuple[str, float]]:
    """Kolory stroju z udziałem. Korpus liczy się najbardziej, bo po nim oko rozpoznaje drużynę."""
    body, second, trim = kit["c"]; p = {"s": .5, "h": .5, "v": .5, "g": .5, "d": .25, "b": .22, "c": .34, "x": .3}[kit["p"][0]] if "p" in kit else 0
    return [(body, .8 * (1 - p)), *([(kit["p"][1], .8 * p)] if p else []), (second, .15), (trim, .05)]


def differ(a: dict, b: dict) -> float:
    """Ile koloru trzeba przemalować, żeby z jednego stroju zrobić drugi. Układ (lewa/prawa połowa) się nie liczy."""
    x, y = [list(i) for i in shares(a)], [list(i) for i in shares(b)]; total = 0.
    for d, i, j in sorted((gap(p[0], q[0]), i, j) for i, p in enumerate(x) for j, q in enumerate(y)):
        m = min(x[i][1], y[j][1]); x[i][1] -= m; y[j][1] -= m; total += d * m
    return total


@lru_cache(None)
def clashes(sport: str) -> dict[str, tuple[str, ...]]:
    teams = list(KITS[sport].items()); out: dict[str, list[str]] = {n: [] for n, _ in teams}
    for i, (n, k) in enumerate(teams):
        for m, q in teams[i + 1:]:
            if differ(k, q) < NEAR: out[n].append(m); out[m].append(n)
    return {n: tuple(v) for n, v in out.items()}


def away(sport: str, team: str) -> dict:
    kit = KITS[sport][team]; own = list(dict.fromkeys([*kit["c"], *([kit["p"][1]] if "p" in kit else [])])); white, black = "#ffffff", "#141414"
    colour = next((c for c in own if gap(c, white) > 30 and gap(c, black) > 30), next((c for c in own if gap(c, white) > 30), black))
    hosts = [kit, *(KITS[sport][m] for m in clashes(sport)[team])]; best = None
    for body in dict.fromkeys([white, *own, black]):
        trim = colour if gap(body, colour) > 30 else white if gap(body, white) > 30 else black
        option = {"c": [body, body, trim]}; score = min(differ(option, h) for h in hosts) * (1 if body in own else .9 if body == white else .75)
        if best is None or score > best[0]: best = (score, option)
    return best[1]


def changes(sport: str) -> dict[str, tuple[str, ...]]:
    """Gospodarz -> goście, którzy przeciw niemu grają w stroju wyjazdowym. Zmiana tylko wtedy, gdy strój wyjazdowy naprawdę różni się bardziej niż domowy."""
    kits = KITS[sport]; near = clashes(sport); other = {n: away(sport, n) for n in kits if near[n]}
    return {h: tuple(g for g in near[h] if differ(other[g], kits[h]) > differ(kits[g], kits[h]) + 5) for h in kits}


def packed(sport: str) -> dict[str, str]:
    """To samo w skrócie do logos.json: dwa znaki (liczba w systemie 36) na gościa, numer według kolejności drużyn w KITS."""
    at = {n: i for i, n in enumerate(KITS[sport])}; abc = "0123456789abcdefghijklmnopqrstuvwxyz"
    return {h: "".join(abc[at[g] // 36] + abc[at[g] % 36] for g in v) for h, v in changes(sport).items() if v}
