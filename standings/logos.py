"""Adresy logo drużyn NBA, NHL i CS2 na serwerach Wikipedii (właściciel, 27.12.2026, 14:53). Obrazów nie pobieramy: strona pokazuje je wprost z serwerów Wikimedia.

Uruchom: python -m standings.logos <folder>. Zapis: logos.json, obok rankingów. Logo to plik z infoboksu artykułu; codzienne odczytanie naprawia adresy, gdy ktoś zmieni plik.
free: plik jest w Wikimedia Commons (wolna licencja albo za prosty na ochronę autorską). Pozostałe Wikipedia trzyma u siebie jako chronione (non-free).
FREE_ONLY = True zostawia na stronie tylko pierwsze; reszta wraca do nazw i tarcz bez innych zmian.
"""
from __future__ import annotations

import io
import json
import re
import sys
import time
import unicodedata
from datetime import datetime, timezone
from pathlib import Path

import requests
from PIL import Image

from standings.build import CS2_TEAMS, NHL, get
from standings.colors import COLORS

FREE_ONLY = False
API = "https://en.wikipedia.org/w/api.php"
WIDTH = 120  # jedna ze standardowych szerokości miniatur Wikimedia
HOST = re.compile(r"https://(?:upload|thumb)\.wikimedia\.org/wikipedia/(?:commons|en)/")  # te same dwa hosty dopuszcza strona
FILE = re.compile(r"([^\[\]|{}=<>\n:]+\.(?:svg|png|jpe?g|gif|webp))", re.I)
# Drużyny CS2, których artykuł nazywa się inaczej niż w rankingu. Artykuł musi mieć infobox drużyny esportowej, więc pomyłka kończy się brakiem logo.
ARTICLES = {"MOUZ": ["Mousesports", "MOUZ"], "FURIA": ["Furia Esports"], "BB Team": ["BetBoom Team", "BB Team"], "Team Spirit": ["Team Spirit (esports)", "Team Spirit"], "BIG": ["BIG (esports)", "Berlin International Gaming"], "HEROIC": ["Heroic (esports)", "Heroic (esports team)"],
            "MIBR": ["Made in Brazil (esports)", "MIBR"], "Alliance": ["Alliance (esports)"], "ENVY": ["Team Envy", "Envy Gaming"], "NRG": ["NRG Esports"], "Movistar KOI": ["Movistar KOI", "KOI (esports)", "MAD Lions"], "FUT Esports": ["FUT Esports", "Futbolist"],
            "FlyQuest": ["FlyQuest"], "Eternal Fire": ["Eternal Fire (esports)", "Eternal Fire"], "The MongolZ": ["The MongolZ"], "Ninjas in Pyjamas": ["Ninjas in Pyjamas"], "TYLOO": ["TyLoo"], "9z Team": ["9z Team", "9z Globant"], "Aurora Gaming": ["Aurora Gaming", "Aurora (esports)"],
            "Legacy": [], "SAW": [], "Alter Ego": ["Alter Ego (esports)", "Alter Ego Esports"], "1win": ["1win Team"], "BARCA esports": ["FC Barcelona Esports", "Barça Esports"], "M80": ["M80 (esports)"], "Team Falcons": ["Team Falcons"]}

# Bez artykułu na angielskiej Wikipedii, ale z logo w Wikimedia Commons (sprawdzone ręcznie 27.12.2026).
FILES = {"9z Team": "9z Team allmode.svg", "SAW": "SAW 2021.png", "Acend": "Acend logo.png", "EYEBALLERS": "Esports Team EYEBALLERS Logo.png"}


def key(name: str) -> str:
    """Ten sam klucz co logoKey w src/platform-v3.js: bez wielkości liter, znaków i słów, które bukmacherzy pomijają."""
    n = unicodedata.normalize("NFKD", str(name)).encode("ascii", "ignore").decode().lower()
    words = [w for w in re.findall(r"[a-z0-9]+", n) if w not in {"team", "esports", "esport", "gaming", "clan", "cs", "cs2"}]
    return "".join(words) or re.sub(r"[^a-z0-9]", "", n)


def ask(**params) -> dict:
    d = get(API, params={"action": "query", "format": "json", "formatversion": "2", "redirects": "1", **params}).json()
    if "query" not in d: raise ValueError(f"wikipedia: {d.get('error', {}).get('code', 'brak odpowiedzi')}")
    if d.get("warnings"): print("wikipedia ostrzega:", json.dumps(d["warnings"])[:300])
    return d["query"]


def follow(query: dict, title: str) -> str:
    for step in ("normalized", "redirects"):
        title = next((x["to"] for x in query.get(step, []) if x["from"] == title), title)
    return title


def logo_file(text: str, esport: bool) -> str | None:
    """Nazwa pliku z infoboksu. W esporcie artykuł musi być o drużynie esportowej (część nazw drużyn to zwykłe słowa)."""
    if esport and not re.search(r"\{\{\s*infobox\s+((e-?sports?|sports)\s+(team|organi[sz]ation)|company)\b", text, re.I): return None
    if esport and not re.search(r"e-?sports?\b", text, re.I): return None
    for field in ("logo", "logo_image", "team_logo", "image"):
        for m in re.finditer(r"^[ \t]*\|[ \t]*" + field + r"[ \t]*=[ \t]*(.+)$", text, re.I | re.M):
            f = FILE.search(m.group(1))
            if f and not re.search(r"\.jpe?g$", f.group(1), re.I): return f.group(1).strip().replace("_", " ")
    return None


def texts(titles: list[str]) -> dict[str, str]:
    out = {}
    for i in range(0, len(titles), 40):
        part = titles[i:i + 40]; q = ask(prop="revisions", rvprop="content", rvslots="main", rvsection="0", titles="|".join(part))
        pages = {p["title"]: p["revisions"][0]["slots"]["main"]["content"] for p in q.get("pages", []) if p.get("revisions")}
        out |= {t: pages[follow(q, t)] for t in part if follow(q, t) in pages}
    return out


def images(files: list[str]) -> dict[str, dict]:
    out = {}
    for i in range(0, len(files), 40):
        part = ["File:" + f for f in files[i:i + 40]]; q = ask(prop="imageinfo", iiprop="url|extmetadata", iiextmetadatafilter="LicenseShortName|NonFree", iiurlwidth=str(WIDTH), titles="|".join(part))
        pages = {p["title"]: p for p in q.get("pages", [])}
        for t in part:
            p = pages.get(follow(q, t)); info = (p or {}).get("imageinfo", [None])[0]; url = ((info or {}).get("thumburl") or "").split("?")[0]
            if not HOST.match(url): continue
            meta = info.get("extmetadata") or {}; free = p.get("imagerepository") == "shared" and not meta.get("NonFree", {}).get("value")
            out[t[5:]] = {"u": url, "w": info["thumbwidth"], "h": info["thumbheight"], "free": free, "page": info["descriptionurl"], "license": (meta.get("LicenseShortName") or {}).get("value") or ""}
    return out


def names() -> dict[str, dict[str, list[str]]]:
    """sport -> nazwa drużyny -> możliwe tytuły artykułu."""
    return {"nba": {t: [t] for t in COLORS["nba"]}, "nhl": {t: [t] for t in (NHL["E"] | NHL["W"]).values()}, "cs2": {n: ARTICLES.get(n, [n]) for n, _ in CS2_TEAMS.values()}}


def build() -> dict:
    teams = names(); text = texts(sorted({a for t in teams.values() for v in t.values() for a in v}))
    pick = {s: {n: f for n, v in t.items() if (f := next((x for a in v if a in text and (x := logo_file(text[a], s == "cs2"))), None))} for s, t in teams.items()}
    pick["cs2"] |= {n: f for n, f in FILES.items() if n not in pick["cs2"]}
    found = images(sorted({f for t in pick.values() for f in t.values()})); out: dict = {}
    for s, t in pick.items():
        rows = {n: found[f] for n, f in t.items() if f in found and (found[f]["free"] or not FREE_ONLY)}
        out[s] = {key(n): [r["u"], r["w"], r["h"], int(r["free"]), r["page"]] for n, r in rows.items()}
        print(f"{s}: logo {len(rows)} z {len(teams[s])}, w tym w Commons {sum(r['free'] for r in rows.values())}; bez logo: {', '.join(n for n in teams[s] if n not in rows) or 'żadna'}")
        print("  pliki: " + "; ".join(f"{n} = {t[n]}{'' if rows[n]['free'] else ' *'}" for n in rows))
    return out


def look(im) -> tuple[bool, int]:
    """(ma wbudowane tło, ton). Loga są bez tła (właściciel, 27.12.2026, 15:19), więc w ciemnym motywie strona zmienia te, które by zginęły.
    Ton 1: jeden ciemny kolor, pokazywany na biało. Ton 2: czarno-szare, w większości ciemne, z odwróconymi kolorami. 0: bez zmian."""
    im = im.convert("RGBA"); px = [q for q in im.getdata() if q[3] > 128]
    if not px: return True, 0
    lum = sorted(.2126 * r + .7152 * g + .0722 * b for r, g, b, _ in px); n = len(lum)
    flat = lum[int(n * .98)] < 60 and lum[int(n * .97)] - lum[int(n * .03)] < 25
    gray = sum(max(q[:3]) - min(q[:3]) < 40 for q in px) / n > .97 and sum(v < 60 for v in lum) / n > .5
    return n / (im.width * im.height) > .98, 1 if flat else 2 if gray else 0


def inspect(url: str) -> tuple[bool, int] | None:
    """Ogląda obraz w pamięci, niczego nie zapisuje. None: adres się nie otwiera."""
    time.sleep(.2)
    try: return look(Image.open(io.BytesIO(get(url).content)))
    except (requests.RequestException, OSError) as e: print(f"nie otwiera się ({type(e).__name__}): {url}"); return None


def main(folder: str) -> None:
    logos = build()
    dark, boxed, dead = [], [], 0
    for sport, teams in logos.items():
        for team, row in list(teams.items()):
            seen = inspect(row[0]); dead += seen is None
            if seen and seen[0]: boxed.append(team); del teams[team]
            else: row.append(seen[1] if seen else 0); dark += [f"{team} {row[-1]}"] if row[-1] else []
    print(f"nie otwiera się: {dead}; z wbudowanym tłem, więc bez logo: {', '.join(boxed) or 'żadne'}; ciemne: {', '.join(dark) or 'żadne'}")
    # Mniej niż zwykle znaczy, że Wikipedia nie odpowiedziała: zostaje poprzedni plik.
    if not FREE_ONLY and (len(logos["nba"]) < 25 or len(logos["nhl"]) < 27): sys.exit("za mało logo, zostaje poprzedni plik")
    out = Path(folder); out.mkdir(parents=True, exist_ok=True)
    (out / "logos.json").write_text(json.dumps({"id": "logos", "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "source": "Wikipedia, Wikimedia Commons", "teams": logos}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


if __name__ == "__main__":
    main(sys.argv[1])
