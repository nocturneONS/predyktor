"""Adresy logo drużyn NBA i NHL (właściciel, 27.12.2026, 14:53) i herbów klubów piłkarskich (17:25) na serwerach Wikipedii oraz kraje drużyn CS2, które zamiast logo mają flagę (15:57). Obrazów nie pobieramy: strona pokazuje je wprost z serwerów Wikimedia.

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

from football.names import LETTERS, index
from standings.build import ARCH, CLUBS, CS2_TEAMS, FOOTBALL, NHL, get, rows_of, season_start
from standings.clubs import ARTICLES
from standings.colors import COLORS

FREE_ONLY = False
API = "https://en.wikipedia.org/w/api.php"
WIDTH = 120  # jedna ze standardowych szerokości miniatur Wikimedia
HOST = re.compile(r"https://(?:upload|thumb)\.wikimedia\.org/wikipedia/(?:commons|en)/")  # te same dwa hosty dopuszcza strona
FILE = re.compile(r"([^\[\]|{}=<>\n:]+\.(?:svg|png|jpe?g|gif|webp))", re.I)


def key(name: str) -> str:
    """Ten sam klucz co logoKey w src/platform-v3.js: bez wielkości liter, znaków i słów, które bukmacherzy pomijają."""
    n = unicodedata.normalize("NFKD", str(name).lower().translate(LETTERS)).encode("ascii", "ignore").decode().lower()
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


def logo_file(text: str) -> str | None:
    """Nazwa pliku z infoboksu."""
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


# Euroliga: nazwa z tabeli -> możliwe artykuły sekcji koszykówki (właściciel, 29.12.2026, 22:16).
EUROLEAGUE = {t: a.split("|") for t, a in {"ASVEL": "ASVEL Basket", "Barcelona": "FC Barcelona Bàsquet|FC Barcelona Basquet", "Baskonia": "Saski Baskonia", "Bayern": "FC Bayern Munich (basketball)|FC Bayern Munich Basketball", "Beşiktaş": "Beşiktaş (men's basketball)|Beşiktaş J.K. (basketball)|Beşiktaş men's basketball",
              "Crvena zvezda": "KK Crvena zvezda", "Dubai Basketball": "Dubai Basketball", "Anadolu Efes": "Anadolu Efes S.K.|Anadolu Efes S.K. (basketball)", "Fenerbahçe": "Fenerbahçe S.K. (basketball)|Fenerbahçe men's basketball|Fenerbahçe (men's basketball)", "Hapoel Tel Aviv": "Hapoel Tel Aviv B.C.", "Olimpia Milano": "Olimpia Milano",
              "Maccabi Tel Aviv": "Maccabi Tel Aviv B.C.", "Olympiacos": "Olympiacos B.C.", "Panathinaikos": "Panathinaikos B.C.", "Paris Basketball": "Paris Basketball", "Partizan": "KK Partizan", "Real Madrid": "Real Madrid Baloncesto", "Valencia Basket": "Valencia Basket", "Virtus Bologna": "Virtus Bologna",
              "Žalgiris": "BC Žalgiris"}.items()}


def names() -> dict[str, dict[str, list[str]]]:
    """sport -> nazwa drużyny -> możliwe tytuły artykułu."""
    return {"euroleague": EUROLEAGUE, "nba": {t: [t] for t in COLORS["nba"]}, "nhl": {t: [t] for t in (NHL["E"] | NHL["W"]).values()}, "nfl": {t: [t] for t in COLORS["nfl"]},
            "football": {t: a.split("|") for clubs in ARTICLES.values() for t, a in clubs.items()}}


# Zapisy bukmacherów, których nie ma w football/names.py (tam trafiają tylko te potrzebne do prognoz).
MORE = {"Atalanta": "a bergamo", "Inter": "inter m", "Frosinone": "frosinone calcio", "Real Madrid": "real m", "Marseille": "olympique marsylia", "Oud-Heverlee Leuven": "oud heverlee", "Legia": "legia warsaw", "Rakow": "rks rakow czestochowa", "Cracovia": "cracovia krakow",
        "Jagiellonia": "jagiellonia bialystok", "Wisla": "wisla krakow", "Zaglebie": "zaglebie lubin", "Pogon Szczecin": "pogon", "Radomiak Radom": "radomiak", "Korona Kielce": "korona", "Piast Gliwice": "piast", "Widzew Lodz": "widzew"}


def football_keys() -> dict[str, str]:
    """Klucz każdego znanego zapisu klubu (tabele, bukmacherzy) -> klucz nazwy z archiwum. Zapis pasujący do dwóch klubów wypada."""
    out: dict[str, str] = {}; clash = set()
    for code, clubs in ARTICLES.items():
        forms = [(k, t) for k, t in index(code, clubs).items()] + [(x, t) for t in clubs for x in (t, CLUBS.get(t, t), MORE.get(t, t))]
        for form, t in forms:
            if out.setdefault(key(form), key(t)) != key(t): clash.add(key(form))
    return {k: v for k, v in out.items() if k not in clash}


def unlisted(today) -> list[str]:
    """Kluby z tabel bieżącego sezonu bez wpisu w clubs.py (po awansach)."""
    y = season_start(today); out = []
    for code, folder, *_ in FOOTBALL.values():
        path = ARCH / "Football" / folder
        teams = {r["Home"] for r in rows_of(path) if r["Season"] == f"{y}/{y + 1}"} if code == "POL" else {r["HomeTeam"] for r in rows_of(path / f"{y}_{y + 1}.csv")}
        out += sorted(t.strip() for t in teams if t and t.strip() not in ARTICLES[code])
    path = ARCH / "Football" / "USA" / "USA.csv"; out += sorted(t for t in {r["Home"].strip() for r in rows_of(path) if r["Season"].strip() >= str(today.year - 1)} if t not in ARTICLES["MLS"])
    return out


def build() -> dict:
    teams = names(); text = texts(sorted({a for t in teams.values() for v in t.values() for a in v}))
    pick = {s: {n: f for n, v in t.items() if (f := next((x for a in v if a in text and (x := logo_file(text[a]))), None))} for s, t in teams.items()}
    found = images(sorted({f for t in pick.values() for f in t.values()})); out: dict = {}
    for s, t in pick.items():
        rows = {n: found[f] for n, f in t.items() if f in found and (found[f]["free"] or not FREE_ONLY)}
        out[s] = {key(n): [r["u"], r["w"], r["h"], int(r["free"]), r["page"]] for n, r in rows.items()}
        print(f"{s}: logo {len(rows)} z {len(teams[s])}, w tym w Commons {sum(r['free'] for r in rows.values())}; bez logo: {', '.join(n for n in teams[s] if n not in rows) or 'żadna'}")
        print("  pliki: " + "; ".join(f"{n} = {t[n]}{'' if rows[n]['free'] else ' *'}" for n in rows))
    return out


def countries() -> dict[str, str]:
    """CS2: klucz nazwy (z rankingu Valve i ze strony) -> kod kraju."""
    return {key(n): cc for v, (name, cc) in CS2_TEAMS.items() if cc for n in (v, name)}


def look(im) -> tuple[bool, int]:
    """(ma wbudowane tło, ton). Loga są bez tła (właściciel, 27.12.2026, 15:19), więc w ciemnym motywie strona zmienia te, które by zginęły.
    Ton 1: jeden ciemny kolor, pokazywany na biało. Ton 2: czarno-szare, w większości ciemne, z odwróconymi kolorami. 0: bez zmian."""
    im = im.convert("RGBA"); px = [q for q in im.getdata() if q[3] > 128]
    if not px: return True, 0
    lum = sorted(.2126 * r + .7152 * g + .0722 * b for r, g, b, _ in px); n = len(lum)
    flat = lum[int(n * .98)] < 60 and lum[int(n * .97)] - lum[int(n * .03)] < 25
    gray = sum(max(q[:3]) - min(q[:3]) < 40 for q in px) / n > .97 and sum(v < 60 for v in lum) / n > .5
    a, b = im.width // 12, im.height // 12
    corners = [im.getpixel(p) for p in ((a, b), (im.width - 1 - a, b), (a, im.height - 1 - b), (im.width - 1 - a, im.height - 1 - b))]  # prostokątny herb z białą obwódką (Hamburger SV) to nie tło
    return n / (im.width * im.height) > .98 and all(min(q[:3]) > 225 for q in corners), 1 if flat else 2 if gray else 0


def whitish(im) -> bool:
    """Prawie cały znak jest biały, więc zginąłby na jasnym tle."""
    px = [q for q in im.convert("RGBA").getdata() if q[3] > 128]
    return bool(px) and sum(min(q[:3]) > 225 for q in px) / len(px) > .9


def inspect(url: str) -> tuple[bool, int, bool] | None:
    """Ogląda obraz w pamięci, niczego nie zapisuje. None: adres się nie otwiera."""
    time.sleep(.2)
    try:
        im = Image.open(io.BytesIO(get(url).content)); return *look(im), whitish(im)
    except (requests.RequestException, OSError) as e: print(f"nie otwiera się ({type(e).__name__}): {url}"); return None


def main(folder: str) -> None:
    logos = build()
    dark, pale, boxed, dead = [], [], [], 0
    for sport, teams in logos.items():
        for team, row in list(teams.items()):
            seen = inspect(row[0]); dead += seen is None
            if seen and seen[0]: boxed.append(team); del teams[team]
            else: row.append(seen[1] if seen else 0); dark += [f"{team} {row[-1]}"] if row[-1] else []; pale += [team] if seen and seen[2] else []
    print(f"nie otwiera się: {dead}; z wbudowanym tłem, więc bez logo: {', '.join(boxed) or 'żadne'}; ciemne: {', '.join(dark) or 'żadne'}; prawie białe: {', '.join(pale) or 'żadne'}")
    # Mniej niż zwykle znaczy, że Wikipedia nie odpowiedziała: zostaje poprzedni plik.
    if not FREE_ONLY and (len(logos["nba"]) < 25 or len(logos["nhl"]) < 27 or len(logos["football"]) < 200): sys.exit("za mało logo, zostaje poprzedni plik")
    logos["cs2cc"] = countries()
    logos["footballkeys"] = {k: v for k, v in football_keys().items() if v in logos["football"]}
    try: new = unlisted(datetime.now(timezone.utc).date())
    except (OSError, KeyError) as e: new = [f"nie sprawdzono: {e}"]
    if new: print(f"::warning::herby: kluby spoza standings/clubs.py: {', '.join(new)}")
    out = Path(folder); out.mkdir(parents=True, exist_ok=True)
    (out / "logos.json").write_text(json.dumps({"id": "logos", "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "source": "Wikipedia, Wikimedia Commons", "teams": logos}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


if __name__ == "__main__":
    main(sys.argv[1])
