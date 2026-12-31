"""Odczyt barw strojów z Wikipedii do tabeli standings/kits.py. Tylko wypisuje, niczego nie zapisuje."""
import json, re, sys
from standings import logos as l

F = ("pattern_la1", "pattern_b1", "pattern_ra1", "leftarm1", "body1", "rightarm1", "shorts1", "body", "pattern_b", "leftarm", "h_body", "h_pattern_b", "colors", "colours", "color", "team_colors", "uniform")
def fields(t):
    out = {}
    for f in F:
        m = re.search(r"^[ \t]*\|[ \t]*" + f + r"[ \t]*=[ \t]*(.*)$", t, re.I | re.M)
        if m and m.group(1).strip(): out[f] = m.group(1).strip()[:300]
    return out
names = l.names()
for sport in ("football", "euroleague", "nba", "nhl", "nfl"):
    text = l.texts(sorted({a for v in names[sport].values() for a in v}))
    for n, v in names[sport].items():
        t = next((text[a] for a in v if a in text), None)
        print("KIT", json.dumps([sport, n, fields(t) if t else None], ensure_ascii=False))
for mod in ("Module:Sports color/basketball", "Module:Sports color/ice hockey", "Module:Sports color/data", "Module:Gridiron color/data", "Module:Basketball color/data", "Module:Ice hockey color/data"):
    try:
        q = l.ask(prop="revisions", rvprop="content", rvslots="main", titles=mod); p = q["pages"][0]
        t = p["revisions"][0]["slots"]["main"]["content"] if p.get("revisions") else ""
        print("MOD", mod, len(t))
        want = set(names["nba"]) | set(names["nhl"]) | set(names["nfl"])
        for line in t.splitlines():
            if any(w in line for w in want): print("MODL", mod.split("/")[0][7:], line.strip()[:220])
    except Exception as e: print("MOD", mod, "blad", type(e).__name__, e)
