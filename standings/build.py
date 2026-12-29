"""Rankingi i tabele na stronę: jeden plik JSON na ranking, nadpisywany przy każdym przebiegu (24.12.2026).

Źródła, które wolno pokazać publicznie:
- ATP i WTA: oficjalne zestawienia PDF (scripts/sync_rankings.py -> data/rankings),
- piłka: wyniki z archiwum (football-data.co.uk, także Ekstraklasa); kary punktowe i najnowsze wyniki z Wikipedii (CC BY-SA 4.0),
- NBA: Kaggle (CC0), NHL: MoneyPuck (zgoda, także zwycięzcy karnych) + zwycięzcy karnych z minmaxxxer (CC BY 4.0),
- CS2: Valve Regional Standings z GitHuba Valve (raz w miesiącu).
Wyników z API-Sports i PandaScore tu nie używamy: są tylko do użytku wewnętrznego.
Błąd jednego rankingu nie zatrzymuje reszty; na stronie zostaje wtedy poprzedni plik.
"""
from __future__ import annotations

import csv
import gzip
import io
import json
import re
import sys
import time
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from standings.colors import COLORS
from football.names import index, match
from standings import f1, form, nfl
from standings.clubs import ARTICLES

ROOT = Path(__file__).resolve().parents[1]
ARCH = ROOT / "archiwum"
UA = {"User-Agent": "Owltips-standings/1.0 (https://owltips.app)"}


def rows_of(path: Path) -> list[dict]:
    raw = path.read_bytes()
    if path.suffix == ".gz":
        raw = gzip.decompress(raw)
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("cp1252")
    return list(csv.DictReader(io.StringIO(text)))


def get(url: str, **kw):
    import requests
    for attempt in range(3):
        r = requests.get(url, headers=UA, timeout=30, **kw)
        if r.status_code not in (429, 500, 502, 503):
            break
        time.sleep(45 if r.status_code == 429 else 5 * (attempt + 1))
    r.raise_for_status()
    return r


# ---------- piłka ----------
# id: (kod pliku, folder, nazwa, kraj (flaga), artykuł Wikipedii, porządek przy równych punktach)
# h2h = najpierw mecze między zainteresowanymi (gdy wszystkie już się odbyły), wins = najpierw liczba zwycięstw, gd = różnica bramek.
FOOTBALL = {
    "ekstraklasa": ("POL", "POLAND/POL.csv", "Ekstraklasa", "pl", "{y} Ekstraklasa", "h2h"),
    "premier-league": ("E0", "ENGLAND/premierleague", "Premier League", "gb-eng", "{y} Premier League", "gd"),
    "laliga": ("SP1", "SPAIN", "LaLiga", "es", "{y} La Liga", "h2h"),
    "serie-a": ("I1", "ITALY", "Serie A", "it", "{y} Serie A", "h2h"),
    "bundesliga": ("D1", "GERMANY", "Bundesliga", "de", "{y} Bundesliga", "gd"),
    "ligue-1": ("F1", "FRANCE", "Ligue 1", "fr", "{y} Ligue 1", "gd"),
    "championship": ("E1", "ENGLAND/championship", "Championship", "gb-eng", "{y} EFL Championship", "gd"),
    "eredivisie": ("N1", "DUTCH", "Eredivisie", "nl", "{y} Eredivisie", "gd"),
    "liga-portugal": ("P1", "PORTUGAL", "Liga Portugal", "pt", "{y} Primeira Liga", "h2h"),
    "jupiler": ("B1", "BELGIUM", "Jupiler Pro League", "be", "{y} Belgian Pro League", "wins"),
    "super-lig": ("T1", "TURKEY", "Süper Lig", "tr", "{y} Süper Lig", "h2h"),
    "super-league": ("G1", "GREECE", "Super League", "gr", "{y} Super League Greece", "h2h"),
    "premiership": ("SC0", "SCOTLAND", "Premiership", "gb-sct", "{y} Scottish Premiership", "gd"),
}
# Skróty z archiwum -> nazwa na stronie (reszta nazw jest czytelna).
CLUBS = {"Gornik Zabrze": "Górnik Zabrze", "Jagiellonia": "Jagiellonia Białystok", "Lech Poznan": "Lech Poznań", "Legia": "Legia Warszawa", "Pogon Szczecin": "Pogoń Szczecin", "Rakow": "Raków Częstochowa", "Slask Wroclaw": "Śląsk Wrocław",
         "Widzew Lodz": "Widzew Łódź", "Wieczysta Krakow": "Wieczysta Kraków", "Wisla": "Wisła Kraków", "Wisla Plock": "Wisła Płock", "Zaglebie": "Zagłębie Lubin", "Man City": "Manchester City", "Man United": "Manchester United", "Nott'm Forest": "Nottingham Forest", "Leeds": "Leeds United", "Newcastle": "Newcastle United", "Hull": "Hull City", "Coventry": "Coventry City",
         "Ipswich": "Ipswich Town", "West Brom": "West Bromwich Albion", "Wolves": "Wolverhampton", "Stoke": "Stoke City", "Birmingham": "Birmingham City", "Swansea": "Swansea City", "West Ham": "West Ham United", "Norwich": "Norwich City",
         "Bolton": "Bolton Wanderers", "Blackburn": "Blackburn Rovers", "Cardiff": "Cardiff City", "Charlton": "Charlton Athletic", "Lincoln": "Lincoln City", "Derby": "Derby County", "Preston": "Preston North End", "QPR": "Queens Park Rangers",
         "Bayern Munich": "Bayern Monachium", "Dortmund": "Borussia Dortmund", "Leverkusen": "Bayer Leverkusen", "Ein Frankfurt": "Eintracht Frankfurt", "FC Koln": "FC Köln", "M'gladbach": "Borussia M'gladbach", "Hamburg": "Hamburger SV",
         "Stuttgart": "VfB Stuttgart", "Paris SG": "Paris Saint-Germain", "Ath Madrid": "Atlético Madryt", "Real Madrid": "Real Madryt", "Ath Bilbao": "Athletic Bilbao", "Betis": "Real Betis", "Sociedad": "Real Sociedad", "Espanol": "Espanyol",
         "Vallecano": "Rayo Vallecano", "La Coruna": "Deportivo La Coruña", "Santander": "Racing Santander", "Alaves": "Alavés", "Malaga": "Málaga", "Celta": "Celta Vigo", "Milan": "AC Milan", "St. Gilloise": "Union Saint-Gilloise",
         "Waregem": "Zulte Waregem", "St Truiden": "Sint-Truiden", "RAAL La Louviere": "RAAL La Louvière", "Sp Lisbon": "Sporting CP", "Sp Braga": "SC Braga", "Porto": "FC Porto", "Guimaraes": "Vitória Guimarães", "Maritimo": "Marítimo",
         "Academico Viseu": "Académico Viseu", "Estrela": "Estrela Amadora", "Famalicao": "Famalicão", "For Sittard": "Fortuna Sittard", "Nijmegen": "NEC Nijmegen", "Den Haag": "ADO Den Haag", "Zwolle": "PEC Zwolle", "Besiktas": "Beşiktaş",
         "Fenerbahce": "Fenerbahçe", "Buyuksehyr": "Başakşehir", "Goztep": "Göztepe", "Genclerbirligi": "Gençlerbirliği", "Kasimpasa": "Kasımpaşa", "Corum": "Çorum", "Eyupspor": "Eyüpspor", "Kocaelispor": "Kocaelispor",
         "Volos NFC": "Volos", "Olympiakos": "Olympiakos Pireus", "AEK": "AEK Ateny", "PAOK": "PAOK Saloniki", "Aris": "Aris Saloniki", "Panathinaikos": "Panathinaikos Ateny", "OFI Crete": "OFI Kreta", "St Johnstone": "St Johnstone"}


def with_moves(rows: list[dict], played: dict[str, str], build) -> list[dict]:
    """Dopisuje prev: miejsce drużyny tuż przed jej ostatnim meczem. build(dzień) liczy te same wiersze z meczów rozegranych przed tym dniem."""
    before = {}
    for r in rows:
        d = played[r["team"]]
        if d not in before: before[d] = {x["team"]: x["pos"] for x in build(d)}
        r["prev"] = before[d].get(r["team"])
    return rows


def paint(data: dict) -> dict:
    if data["id"] not in COLORS: return data
    for t in data["tables"]:
        for r in t["rows"]:
            c = COLORS[data["id"]].get(r["team"])
            if c: r["k"] = c
            else: print(f"::warning::{data['id']}: brak barw dla {r['team']}")
    return data


def season_start(today: date) -> int:
    return today.year if today.month >= 7 else today.year - 1


def table(games: list[tuple], order="gd", adjust: dict | None = None) -> list[dict]:
    """games: (data, gospodarz, gość, gole, gole). Zwraca wiersze w kolejności tabeli."""
    adjust, stat, form, played = adjust or {}, {}, defaultdict(list), {}
    for d, h, a, x, y in sorted(games, key=lambda g: g[0]):
        played[h, a] = (x, y)
        for t, p, q in ((h, x, y), (a, y, x)):
            s = stat.setdefault(t, dict(team=t, p=0, w=0, d=0, l=0, gf=0, ga=0, pts=0))
            r = "w" if p > q else "d" if p == q else "l"
            s["p"] += 1; s[r] += 1; s["gf"] += p; s["ga"] += q; s["pts"] += {"w": 3, "d": 1, "l": 0}[r]
            form[t].append(r)
    for t, n in adjust.items():
        if t in stat and n:
            stat[t]["pts"] += n; stat[t]["adj"] = n
    gd = lambda s: (s["gf"] - s["ga"], s["gf"])
    groups = defaultdict(list)
    for s in stat.values():
        groups[s["pts"]].append(s)
    out = []
    for pts in sorted(groups, reverse=True):
        tied = groups[pts]; key = gd
        if order == "wins":
            key = lambda s: (s["w"], *gd(s))
        elif order == "h2h" and len(tied) > 1:
            names = {s["team"] for s in tied}
            if all((a, b) in played for a in names for b in names if a != b):
                mini = {s["team"]: s for s in table([(date.min, a, b, *played[a, b]) for a in names for b in names if a != b])}
                key = lambda s: (mini[s["team"]]["pts"], *gd(mini[s["team"]]), *gd(s))
        out += sorted(tied, key=lambda s: (*(-v for v in key(s)), s["team"]))
    for i, s in enumerate(out, 1):
        s["pos"] = i; s["form"] = "".join(form[s["team"]][-5:])
    return out


def plain(wiki: str) -> str:
    s = re.sub(r"<ref[^>]*/>|<ref.*?</ref>|\{\{[^{}]*\}\}|<[^>]+>", "", wiki, flags=re.S)
    return re.sub(r"\[\[(?:[^\]|]*\|)?([^\]]*)\]\]", r"\1", s).replace("'''", "").replace("''", "").strip()


def parse_wiki(text: str) -> tuple[date | None, list[dict]]:
    """Pierwsza tabela ligowa (Module:Sports table) w wikitekście: data aktualizacji i wiersze w oficjalnej kolejności."""
    for start in [m.start() for m in re.finditer(r"\{\{\s*#invoke:\s*[Ss]ports table\s*\|\s*main", text)]:
        depth, i = 0, start
        while i < len(text):
            if text.startswith("{{", i): depth += 1; i += 2; continue
            if text.startswith("}}", i):
                depth -= 1; i += 2
                if not depth: break
                continue
            i += 1
        block = re.sub(r"<!--.*?-->|<ref[^>]*/>|<ref.*?</ref>", "", text[start:i], flags=re.S)
        val = lambda k: (m.group(1).strip() if (m := re.search(r"\|\s*" + re.escape(k) + r"\s*=((?:\[\[[^\]]*\]\]|\{\{[^{}]*\}\}|[^|{}\[\]]|\[(?!\[)[^\]]*\])*)", block)) else "")
        num = lambda k: int(m.group()) if (m := re.search(r"[-−]?\d+", val(k).replace("−", "-"))) else 0
        order = [c.strip() for c in val("team_order").split(",") if c.strip()] or [val(f"team{n}") for n in range(1, 40) if val(f"team{n}")]
        out = []
        for c in order:
            w, d, l = num("win_" + c), num("draw_" + c), num("loss_" + c); adj = num("adjust_points_" + c)
            out.append(dict(team=plain(val("name_" + c)) or c, p=w + d + l, w=w, d=d, l=l, gf=num("gf_" + c), ga=num("ga_" + c), pts=3 * w + d + adj, **({"adj": adj} if adj else {})))
        if len(out) < 10 or not any(r["p"] for r in out): continue
        day = None
        for f in ("%d %B %Y", "%B %d, %Y", "%Y-%m-%d"):
            try: day = datetime.strptime(plain(val("update")), f).date(); break
            except ValueError: pass
        # Przy równych punktach kolejność z artykułu, ale nigdy wyżej drużyna z mniejszą liczbą punktów.
        out = sorted(out, key=lambda r: -r["pts"])
        for n, r in enumerate(out, 1): r["pos"] = n
        return day, out
    return None, []


def deductions(text: str) -> dict[str, int]:
    """Kary punktowe z definicji tabeli (także gdy Wikipedia liczy ją sama z wyników): nazwa drużyny -> punkty."""
    text = re.sub(r"<!--.*?-->", "", text, flags=re.S); names = {c: plain(n) for c, n in re.findall(r"\|\s*name_(\w+)\s*=\s*(\[\[[^\]]*\]\]|[^|\n]*)", text)}
    return {names.get(c, c): int(v.replace("−", "-")) for c, v in re.findall(r"\|\s*(?:adjust_points|startpoints)_(\w+)\s*=\s*([-−+]?\d+)", text) if int(v.replace("−", "-"))}


# Miejsca premiowane (etap 9, 27.12.2026). Kolejność ma znaczenie: pierwsze pasujące wyrażenie wygrywa. Klucz tłumaczy strona (TB_ZONES).
ZONE_RULES = [("cl", r"champions league.*(league phase|group stage)"), ("clq", r"champions league"), ("el", r"europa league.*(league phase|group stage)"), ("elq", r"europa league"),
              ("ecl", r"conference league.*(league phase|group stage)"), ("eclq", r"conference league"), ("euro", r"(european competition|europe|european) play-?offs?"),
              ("up_po", r"championship play-?offs?.*(semi|quarter)-?finals?|promotion play-?offs?"), ("title", r"championship (play-?offs?|round|group)"),
              ("down_gr", r"relegation (play-?outs?|round|group)"), ("down_po", r"(relegation|premiership) play-?offs?"), ("up", r"promotion to"), ("down", r"relegation to")]


def zones(text: str) -> tuple[dict[int, str], list[str]]:
    """Miejsce -> strefa z definicji tabeli (result1=…, text_…=…) i opisy, których nie rozpoznaliśmy."""
    text = re.sub(r"<!--.*?-->|<ref[^>]*/>|<ref.*?</ref>", "", text, flags=re.S)
    while (t := re.sub(r"\{\{\s*nowrap\s*\|((?:\[\[[^\]]*\]\]|[^{}\[\]])*)\}\}", r"\1", text)) != text: text = t
    say = {k: re.sub(r"\s+", " ", plain(v)) for k, v in re.findall(r"\|\s*text_(\w+)\s*=\s*((?:\[\[[^\]]*\]\]|[^|{}\[\]])*)", text)}
    out, unknown = {}, []
    for n, code in re.findall(r"\|\s*result(\d+)\s*=\s*(\w+)", text):
        words = say.get(code, ""); kind = next((k for k, rule in ZONE_RULES if re.search(rule, words.lower())), None)
        if kind: out[int(n)] = kind
        else: unknown.append(f"{n}: {code} = {words[:120]!r}")
    return out, unknown


def results(text: str) -> tuple[dict[str, tuple[str, str]], dict[tuple[str, str, int], tuple[int, int]]]:
    """Wyniki sezonu z Wikipedii (Module:Sports results albo tabela liczona z meczów): skrót -> (artykuł, nazwa) i (gospodarz, gość, który raz) -> gole."""
    names, games = {}, {}; text = re.sub(r"<!--.*?-->|<ref[^>]*/>|<ref.*?</ref>", "", text, flags=re.S)
    text = re.sub(r"\[\[[^\[\]|]*\|('*\d{1,2}\s*[–−-]\s*\d{1,2}'*)\]\]", r"\1", text)  # derby: wynik jest linkiem do artykułu
    for m in re.finditer(r"\{\{\s*#invoke:\s*[Ss]ports (?:results|table)\s*\|", text):
        end = re.search(r"\n\s*\}\}", text[m.start():]); block = text[m.start():m.start() + end.start()] if end else text[m.start():]
        for c, a, n in re.findall(r"\|\s*name_(\w+)\s*=\s*(?:\[\[([^\]|]*)(?:\|([^\]]*))?\]\])", block): names.setdefault(c, (a.split("#")[0].strip(), (n or a).strip()))
        for leg, h, a, v in re.findall(r"\|\s*match(\d?)_([^\W_]+)_([^\W_]+)\s*=\s*([^|\n]*)", block):
            s = re.fullmatch(r"(?:\[\S+\s+)?(\d{1,2})\s*[–−-]\s*(\d{1,2})\]?", v.strip(" '"))
            if s: games[h, a, int(leg or 1)] = (int(s[1]), int(s[2]))
    return names, games


def fresh_games(code: str, text: str, games: list[tuple], coming: dict | None, today: date) -> tuple[list[tuple], bool]:
    """Mecze, których football-data.co.uk jeszcze nie ma (odświeża się dwa razy w tygodniu), i informacja, czy tabela jest na pewno aktualna na dziś.
    Wyników z Wikipedii nie bierzemy, gdy nie zgadzają się z archiwum albo jakiejś drużyny nie rozpoznajemy."""
    names, scores = results(text); teams = {t for g in games for t in g[1:3]}
    if not scores: print(f"{code}: brak wyników w Wikipedii"); return [], False
    ix = index(code, teams); title = lambda v: re.sub(r"[\W_]+", "", v).lower()
    by_article = {title(a): t for t, v in ARTICLES.get(code, {}).items() if t in teams for a in v.split("|")} | {title(CLUBS.get(t, t)): t for t in teams}
    who = {c: by_article.get(title(a)) or by_article.get(title(n)) or match(ix, n) or match(ix, a) for c, (a, n) in names.items()}
    known, seen = {}, defaultdict(int)
    for g in sorted(games, key=lambda g: g[0]): seen[g[1:3]] += 1; known[(*g[1:3], seen[g[1:3]])] = tuple(g[3:5])
    pairs = {(who.get(h), who.get(a), leg): s for (h, a, leg), s in scores.items()}
    if len({t for t in who.values() if t}) < len(teams) or len(pairs) != len(scores) or any(None in p for p in pairs):
        print(f"{code}: Wikipedia pominięta, nierozpoznane: {sorted(n for c, (_, n) in names.items() if not who[c])}"); return [], False
    both = [p for p in pairs if p in known]; same = sum(pairs[p] == known[p] for p in both); new = [p for p in pairs if p not in known]
    if len(both) < .8 * len(known) or same < .97 * len(both) or max((sum(t in p for p in new) for t in teams), default=0) > 6:
        print(f"{code}: Wikipedia pominięta, zgodne {same}/{len(both)} z {len(known)}, nowe {len(new)}"); return [], False
    last = max(g[0] for g in games); day = lambda p: (coming or {}).get(p[:2]); out = [(day(p) if day(p) and last <= day(p) <= today else last + timedelta(days=1), *p[:2], *pairs[p], bool(day(p) and last <= day(p) <= today)) for p in new]
    # Aktualna na dziś: znamy terminarz i każdy mecz sprzed dzisiejszego dnia ma wynik.
    done = {p[:2] for p in [*known, *pairs]}; missing = sorted(p for p, d in (coming or {}).items() if last < d < today and p[0] in teams and p[1] in teams and p not in done)
    print(f"{code}: Wikipedia zgodna {same}/{len(both)} z {len(known)}, nowe mecze: {len(new)}, brakuje: {missing or 'nic'}")
    return out, coming is not None and not missing


def fixtures() -> dict | None:
    """Terminarz z football-data.co.uk (także Ekstraklasa): Wikipedia podaje wynik bez daty. None: niedostępny."""
    out = {}
    try:
        for f, h, a in (("fixtures.csv", "HomeTeam", "AwayTeam"), ("new_league_fixtures.csv", "Home", "Away")):
            for r in csv.DictReader(io.StringIO(get(f"https://www.football-data.co.uk/{f}").content.decode("utf-8-sig", "replace"))):
                if (r.get(h) or "").strip(): out[r[h].strip(), r[a].strip()] = datetime.strptime(r["Date"].strip(), "%d/%m/%Y").date()
    except Exception as e: print(f"::warning::terminarz niedostępny ({type(e).__name__})"); return None
    print(f"terminarz: {len(out)} meczów, {min(out.values(), default=None)} do {max(out.values(), default=None)}"); return out


def wiki(title: str) -> tuple[date | None, list[dict], dict[str, int], tuple | None, str]:
    """Data, wiersze (puste, gdy Wikipedia liczy tabelę sama z wyników), kary i miejsca premiowane (None: definicja tabeli się nie znalazła)."""
    raw = lambda t: get("https://en.wikipedia.org/w/index.php", params={"title": t, "action": "raw"}).text
    text = raw(title); texts = [text]
    for t in dict.fromkeys(re.findall(r"\{\{\s*((?:Template:)?20[^{}|\n]*table[^{}|\n]*)", text)): texts.append(raw(t if t.startswith("Template:") else "Template:" + t))
    for t in texts:
        k = re.search(r"\{\{\s*#invoke:\s*[Ss]ports table\s*\|\s*main", t)
        if k:
            end = re.search(r"\n\}\}", t[k.start():]); block = t[k.start():k.start() + end.end()] if end else t[k.start():]
            return *parse_wiki(t), deductions(block), zones(block), "\n".join(texts)
    return None, [], {}, None, "\n".join(texts)


def same_club(a: str, b: str) -> bool:
    import unicodedata
    n = lambda v: re.sub(r"[^a-z0-9 ]", "", "".join(c for c in unicodedata.normalize("NFKD", v.lower()) if not unicodedata.combining(c))).split()
    x, y = set(n(a)), set(n(b)); return x == y or (min(len(x), len(y)) > 0 and (x <= y or y <= x))


def extras(games: list[tuple], xg: list[tuple]) -> dict[str, dict]:
    """Dodatkowe kolumny (właściciel, 27.12.2026, 18:29): % meczów powyżej 2,5 gola i z golami obu drużyn, średnie xG i xGA na mecz. xg: (gospodarz, gość, xG, xG); mecze bez xG nie wchodzą do średniej."""
    out: dict[str, dict] = {}; seen, made = defaultdict(list), defaultdict(list)
    for _, h, a, x, z in games:
        for t in (h, a): seen[t].append((x + z > 2, x > 0 and z > 0))
    for h, a, x, z in xg: made[h].append((x, z)); made[a].append((z, x))
    for t, g in seen.items():
        pct = lambda i: int(100 * sum(v[i] for v in g) / len(g) + .5); out[t] = dict(o25=pct(0), btts=pct(1))
        if made[t]: out[t] |= dict(xg=round(sum(v[0] for v in made[t]) / len(made[t]), 2), xga=round(sum(v[1] for v in made[t]) / len(made[t]), 2))
    return out


def football(key: str, today: date, coming: dict | None = None) -> dict:
    code, folder, name, flag, article, order = FOOTBALL[key]
    y = season_start(today); season = f"{y}/{str(y + 1)[2:]}"; article = article.format(y=f"{y}–{str(y + 1)[2:]}")
    base = dict(id=key, sport="football", kind="football", name=name, flag=flag, season=season)
    try:
        day, ref, penalties, marks, page = wiki(article)
        if marks is None: print(f"::warning::{key}: nie znaleziono tabeli w Wikipedii, kary punktowe niesprawdzone")
    except Exception as e:  # kontrola i kary punktowe są dodatkiem; tylko Ekstraklasa bez nich nie powstanie
        day, ref, penalties, marks, page = None, [], {}, None, ""; print(f"::warning::{key}: Wikipedia niedostępna, kary punktowe niesprawdzone ({str(e)[:120]})")
    games, path, xg = [], ARCH / "Football" / folder, []
    if code == "POL": found = [(r["Date"], r["Home"], r["Away"], r["HG"], r["AG"]) for r in rows_of(path) if r["Season"] == f"{y}/{y + 1}"]
    else:
        raw = rows_of(path / f"{y}_{y + 1}.csv"); found = [(r["Date"], r["HomeTeam"], r["AwayTeam"], r["FTHG"], r["FTAG"]) for r in raw]
        xg = [(r["HomeTeam"].strip(), r["AwayTeam"].strip(), float(r["HxG"]), float(r["AxG"])) for r in raw if (r.get("HxG") or "").strip() and (r.get("AxG") or "").strip()]
    for d, h, a, x, z in found:
        if (x or "").strip() and (h or "").strip(): games.append((datetime.strptime(d.strip(), "%d/%m/%Y").date(), h.strip(), a.strip(), int(x), int(z)))
    fresh, current = fresh_games(code, page, games, coming, today); last = max(g[0] for g in games)
    if fresh:
        games += [g[:5] for g in fresh]
        last = max(last, *(g[0] for g in fresh)) if all(g[5] for g in fresh) else None
    # Dwa nowe mecze jednej drużyny bez dat: kolejności nie zgadujemy, więc forma zostaje bez nich.
    undated = {(g[1], g[2]) for g in fresh if not g[5] and max(sum(t in x[1:3] for x in fresh) for t in g[1:3]) > 1}
    rows = table(games, order)
    line = lambda r: (r["w"], r["d"], r["l"], r["gf"], r["ga"]); adjust = {}
    for club, pts in penalties.items():
        same = [r["team"] for r in rows if same_club(CLUBS.get(r["team"], r["team"]), club)]
        # Tabela bez znanej kary byłaby błędna, więc przy niepewnym dopasowaniu zostaje poprzedni plik.
        if len(same) != 1: raise ValueError(f"kara {pts} pkt dla {club} niedopasowana do drużyny")
        adjust[same[0]] = pts
    if adjust: rows = table(games, order, adjust)
    with_moves(rows, {t: max(g[0] for g in games if t in g[1:3]) for t in {r["team"] for r in rows}}, lambda d: table([g for g in games if g[0] < d], order, adjust))
    agree = f", {sum(any(line(r) == line(w) for r in rows) for w in ref)}/{len(rows)} drużyn jak w Wikipedii z {day}" if ref else ""
    print(f"{key}: {len(games)} meczów do {max(g[0] for g in games)}{agree}, kary: {adjust or 'brak'}")
    more = extras(games, xg)
    for r in rows: r |= more[r["team"]]
    club = lambda n: CLUBS.get(n, n)
    marks, strange = marks or ({}, [])
    # Bez spadku na dole definicja jest niepełna albo źle odczytana: lepiej nie oznaczyć niczego niż część miejsc.
    if strange or not {"down", "down_gr", "down_po"} & set(marks.values()) or max(marks) > len(rows): print(f"::warning::{key}: miejsca premiowane pominięte: {strange or marks}"); marks = {}
    else: print(f"{key}: miejsca premiowane {marks}")
    for r in rows:
        if r["pos"] in marks: r["zone"] = marks[r["pos"]]
    for r in rows: r["id"], r["team"] = r["team"], club(r["team"])  # id: nazwa ze źródła, po niej analiza typu znajduje drużynę
    form.attach(rows, form.team_games([(d, club(h), club(a), x, z, "") for d, h, a, x, z in sorted(games, key=lambda g: g[0]) if (h, a) not in undated]))
    # Zgodność z Wikipedią dziś znaczy, że tabela jest aktualna na dziś, także gdy liga ma przerwę. last: dzień ostatniego meczu, jeśli jest pewny.
    return base | dict(as_of=(today if current or last is None else last).isoformat(), last=last.isoformat() if last else None, source="football-data.co.uk" + (", Wikipedia (CC BY-SA 4.0)" if fresh or marks else ""), source_url="https://www.football-data.co.uk/", tables=[dict(title=None, rows=rows)])


# ---------- NBA i NHL ----------
NBA = {"E": dict(ATL="Atlanta Hawks", BOS="Boston Celtics", BKN="Brooklyn Nets", CHA="Charlotte Hornets", CHI="Chicago Bulls", CLE="Cleveland Cavaliers", DET="Detroit Pistons", IND="Indiana Pacers", MIA="Miami Heat", MIL="Milwaukee Bucks",
                  NYK="New York Knicks", ORL="Orlando Magic", PHI="Philadelphia 76ers", TOR="Toronto Raptors", WAS="Washington Wizards"),
       "W": dict(DAL="Dallas Mavericks", DEN="Denver Nuggets", GSW="Golden State Warriors", HOU="Houston Rockets", LAC="Los Angeles Clippers", LAL="Los Angeles Lakers", MEM="Memphis Grizzlies", MIN="Minnesota Timberwolves",
                  NOP="New Orleans Pelicans", OKC="Oklahoma City Thunder", PHX="Phoenix Suns", POR="Portland Trail Blazers", SAC="Sacramento Kings", SAS="San Antonio Spurs", UTA="Utah Jazz")}
NHL = {"E": dict(BOS="Boston Bruins", BUF="Buffalo Sabres", DET="Detroit Red Wings", FLA="Florida Panthers", MTL="Montreal Canadiens", OTT="Ottawa Senators", TBL="Tampa Bay Lightning", TOR="Toronto Maple Leafs",
                  CAR="Carolina Hurricanes", CBJ="Columbus Blue Jackets", NJD="New Jersey Devils", NYI="New York Islanders", NYR="New York Rangers", PHI="Philadelphia Flyers", PIT="Pittsburgh Penguins", WSH="Washington Capitals"),
       "W": dict(CHI="Chicago Blackhawks", COL="Colorado Avalanche", DAL="Dallas Stars", MIN="Minnesota Wild", NSH="Nashville Predators", STL="St. Louis Blues", UTA="Utah Mammoth", WPG="Winnipeg Jets",
                  ANA="Anaheim Ducks", CGY="Calgary Flames", EDM="Edmonton Oilers", LAK="Los Angeles Kings", SJS="San Jose Sharks", SEA="Seattle Kraken", VAN="Vancouver Canucks", VGK="Vegas Golden Knights")}
CONF = {"E": "Konferencja Wschodnia", "W": "Konferencja Zachodnia"}


# NHL: do play-off wchodzą po trzy najlepsze drużyny z każdej dywizji i dwie kolejne z konferencji (dzikie karty). Pozostałe drużyny konferencji to druga dywizja.
DIVISION = {"BOS", "BUF", "DET", "FLA", "MTL", "OTT", "TBL", "TOR", "CHI", "COL", "DAL", "MIN", "NSH", "STL", "UTA", "WPG"}


def nba_zones(rows: list[dict]) -> None:
    """Miejsca 1–6 w konferencji: play-off, 7–10: play-in."""
    for r in rows:
        if r["pos"] <= 10: r["zone"] = "po" if r["pos"] <= 6 else "playin"


def nhl_zones(rows: list[dict]) -> None:
    code = {v: k for k, v in (NHL["E"] | NHL["W"]).items()}
    for c in CONF:
        conf = sorted((r for r in rows if r["conf"] == c), key=lambda r: r["pos"]); count = {True: 0, False: 0}; left = []
        for r in conf:
            d = code[r["team"]] in DIVISION; count[d] += 1
            if count[d] <= 3: r["zone"] = "po"
            else: left.append(r)
        for r in left[:2]: r["zone"] = "wild"


def streak(seq: str) -> str:
    n = len(seq) - len(seq.rstrip(seq[-1])) if seq else 0
    return f"{seq[-1]}{n}" if n else ""


def nba_rows(played: list[dict], names: dict[str, str], full=True) -> list[dict]:
    st = {}
    for r in played:
        s = st.setdefault(names[r["teamId"]], dict(w=0, l=0, otw=0, otl=0, home=[0, 0], away=[0, 0], diff=0, seq="", vs=defaultdict(int)))
        win = float(r["win"]) == 1; s["w" if win else "l"] += 1; s["otw" if win else "otl"] += bool(r.get("ot")); s["home" if float(r["home"]) else "away"][not win] += 1; s["diff"] += int(float(r["teamScore"])) - int(float(r["opponentScore"]))
        s["seq"] += "w" if win else "l"; s["vs"][names[r["opponentTeamId"]]] += 1 if win else -1
    if full and set(st) != set(NBA["E"]) | set(NBA["W"]): raise ValueError(f"nieznane lub brakujące drużyny: {set(st) ^ (set(NBA['E']) | set(NBA['W']))}")
    out = []
    for c, teams in NBA.items():
        pct = lambda t: st[t]["w"] / (st[t]["w"] + st[t]["l"])
        order = sorted((t for t in teams if t in st), key=lambda t: (-pct(t), -sum(st[t]["vs"][o] for o in teams if o != t and o in st and pct(o) == pct(t)), -st[t]["diff"]))
        top, rows = st[order[0]], []
        for i, t in enumerate(order, 1):
            s = st[t]; n = s["w"] + s["l"]
            rows.append(dict(pos=i, team=teams[t], p=n, w=s["w"], l=s["l"], otw=s["otw"], otl=s["otl"], pct=round(pct(t), 3), gb=((top["w"] - s["w"]) + (s["l"] - top["l"])) / 2, home="{}-{}".format(*s["home"]), away="{}-{}".format(*s["away"]),
                             diff=round(s["diff"] / n, 1), l10=f"{s['seq'][-10:].count('w')}-{s['seq'][-10:].count('l')}", streak=streak(s["seq"])))
        out += [r | {"conf": c} for r in rows]
    return out


def nba(today: date) -> dict:
    y = season_start(today); names = {r["teamId"]: r["teamAbbrev"].strip() for r in rows_of(ARCH / "NBA/kaggle/team-names.csv") if r["seasonActiveTill"] == "2100"}
    names = {k: {"GS": "GSW", "NO": "NOP", "NY": "NYK", "SA": "SAS", "SAN": "SAS", "UTAH": "UTA", "WSH": "WAS", "PHO": "PHX"}.get(v, v) for k, v in names.items()}
    games = {}
    for f in sorted((ARCH / "NBA/kaggle").glob(f"{y}-{str(y + 1)[2:]}-*team-games.csv.gz")):
        for r in rows_of(f):
            # Finał NBA Cup (gameType inny niż „Regular Season”) nie liczy się do tabeli.
            if r["gameType"] == "Regular Season" and r["win"] != "": games[r["gameId"], r["teamId"]] = r
    # Dogrywka: ponad 240 minut drużyny albo punkty zdobyte w dogrywce. Liczy się dla obu stron meczu, nawet gdy ślad jest tylko w jednym wierszu.
    ot = {g for (g, _), r in games.items() if float(r["numMinutes"] or 240) > 240 or float(r["otAllPoints"] or 0) > 0}
    for r in games.values(): r["ot"] = r["gameId"] in ot
    played = sorted(games.values(), key=lambda r: r["gameDate"]); last = {}
    for r in played: last[(NBA["E"] | NBA["W"]).get(names[r["teamId"]])] = r["gameDate"][:10]
    rows = with_moves(nba_rows(played, names), last, lambda d: nba_rows([r for r in played if r["gameDate"][:10] < d], names, False)); nba_zones(rows)
    full = NBA["E"] | NBA["W"]; score = lambda v: int(float(v))
    form.attach(rows, form.team_games([(date.fromisoformat(r["gameDate"][:10]), full[names[r["teamId"]]], full[names[r["opponentTeamId"]]], score(r["teamScore"]), score(r["opponentScore"]), "po dogrywce" if r["ot"] else "") for r in played if float(r["home"])]))
    tables = [dict(title=CONF[c], rows=[{k: v for k, v in r.items() if k != "conf"} for r in rows if r["conf"] == c]) for c in CONF]
    return dict(id="nba", sport="nba", kind="nba", name="NBA", season=f"{y}/{str(y + 1)[2:]}", as_of=max(r["gameDate"] for r in games.values())[:10], source="Kaggle, Eoin A Moore (CC0)", source_url="https://www.kaggle.com/datasets/eoinamoore/historical-nba-data-and-player-box-scores", tables=tables)


def nhl_rows(raw: list[dict], shootout: dict, full=True) -> list[dict]:
    st = {}
    for r in raw:
        s = st.setdefault(r["team"], dict(p=0, w=0, l=0, otl=0, rw=0, row=0, gf=0, ga=0, seq=""))
        f, a, so, ot = int(float(r["goalsFor"])), int(float(r["goalsAgainst"])), r["goalsFor"] == r["goalsAgainst"], float(r["iceTime"]) > 3600.5
        if so:
            if shootout[r["gameDate"], frozenset((r["team"], r["opposingTeam"]))] == r["team"]: f += 1
            else: a += 1
        s["p"] += 1; s["gf"] += f; s["ga"] += a
        if f > a: s["w"] += 1; s["rw"] += not (ot or so); s["row"] += not so; s["seq"] += "w"
        else: s["otl" if ot or so else "l"] += 1; s["seq"] += "o" if ot or so else "l"
    if full and set(st) != set((NHL["E"] | NHL["W"])): raise ValueError(f"nieznane lub brakujące drużyny: {set(st) ^ set((NHL["E"] | NHL["W"]))}")
    out = []
    for c, teams in NHL.items():
        pts = lambda t: 2 * st[t]["w"] + st[t]["otl"]
        order = sorted((t for t in teams if t in st), key=lambda t: (-pts(t), st[t]["p"], -st[t]["rw"], -st[t]["row"], -st[t]["w"], -(st[t]["gf"] - st[t]["ga"])))
        rows = []
        for i, t in enumerate(order, 1):
            s = st[t]; q = s["seq"]; ten = q[-10:]
            rows.append(dict(pos=i, team=teams[t], p=s["p"], w=s["w"], otw=s["w"] - s["rw"], l=s["l"], otl=s["otl"], pts=pts(t), gf=s["gf"], ga=s["ga"], l10=f"{ten.count('w')}-{ten.count('l')}-{ten.count('o')}", streak=streak(q)))
        out += [r | {"conf": c} for r in rows]
    return out


def more_shootouts(path: Path, known: dict) -> dict:
    """Dokłada zwycięzców karnych z MoneyPuck, jeśli zgadzają się z tymi, których już znamy."""
    if not path.exists(): return known
    new = {(r["gameDate"], frozenset((r["home"], r["away"]))): r["winner"] for r in rows_of(path)}
    both = [k for k in new if k in known]; bad = [k for k in both if new[k] != known[k]]
    print(f"nhl: zwycięzcy karnych z MoneyPuck {len(new)}, zgodni {len(both) - len(bad)}/{len(both)}")
    if len(bad) > max(1, len(both) // 20): print("::warning::nhl: zwycięzcy karnych z MoneyPuck niezgodni, pominięci"); return known
    return new | known


def nhl(today: date) -> dict:
    y = season_start(today); known = NHL["E"] | NHL["W"]; code = {v: k for k, v in known.items()} | {"Montréal Canadiens": "MTL", "St.Louis Blues": "STL", "Utah Hockey Club": "UTA"}
    shootout = {}
    for r in rows_of(ARCH / f"NHL/mecze/nhl_{y}_{str(y + 1)[2:]}_odds.csv.gz"):
        if r["season_type"] == "regular" and r["home_score"] and r["home_team"] in code and r["away_team"] in code:
            shootout[r["date_et"].replace("-", ""), frozenset((code[r["home_team"]], code[r["away_team"]]))] = code[r["home_team"]] if float(r["home_score"]) > float(r["away_score"]) else code[r["away_team"]]
    shootout = more_shootouts(ARCH / f"NHL/mecze/{y}-{str(y + 1)[2:]}-shootouts.csv.gz", shootout)
    raw = sorted((r for r in rows_of(ARCH / f"NHL/mecze/{y}-{str(y + 1)[2:]}-team-games.csv.gz") if r["situation"] == "all" and r["playoffGame"] == "0"), key=lambda r: (r["gameDate"], r["gameId"]))
    # Mecz rozstrzygnięty w karnych bez znanego zwycięzcy: tabela kończy się dzień wcześniej, zamiast zgadywać punkt.
    unknown = [r["gameDate"] for r in raw if r["goalsFor"] == r["goalsAgainst"] and (r["gameDate"], frozenset((r["team"], r["opposingTeam"]))) not in shootout]
    if unknown: raw = [r for r in raw if r["gameDate"] < min(unknown)]; print(f"nhl: nieznany zwycięzca karnych z {min(unknown)}, tabela do dnia wcześniej")
    last = {known[r["team"]]: r["gameDate"] for r in raw}
    rows = with_moves(nhl_rows(raw, shootout), last, lambda d: nhl_rows([r for r in raw if r["gameDate"] < d], shootout, False)); nhl_zones(rows)
    games = []
    for r in raw:
        if r["home_or_away"] != "HOME": continue
        x, z, note = int(float(r["goalsFor"])), int(float(r["goalsAgainst"])), "po dogrywce" if float(r["iceTime"]) > 3600.5 else ""
        if x == z:
            note = "po karnych"
            if shootout[r["gameDate"], frozenset((r["team"], r["opposingTeam"]))] == r["team"]: x += 1
            else: z += 1
        games.append((datetime.strptime(r["gameDate"], "%Y%m%d").date(), known[r["team"]], known[r["opposingTeam"]], x, z, note))
    form.attach(rows, form.team_games(games))
    tables = [dict(title=CONF[c], rows=[{k: v for k, v in r.items() if k != "conf"} for r in rows if r["conf"] == c]) for c in CONF]
    d = raw[-1]["gameDate"]
    return dict(id="nhl", sport="nhl", kind="nhl", name="NHL", season=f"{y}/{str(y + 1)[2:]}", as_of=f"{d[:4]}-{d[4:6]}-{d[6:]}", source="MoneyPuck, minmaxxxer (CC BY 4.0)", source_url="https://moneypuck.com/", tables=tables)


# ---------- tenis i CS2 ----------
RACE_DAYS = 30


def parse_race(text: str, tour: str) -> tuple[date, list[dict]]:
    """Pierwsza dwudziestka ATP Race albo WTA Race z artykułu „Current tennis rankings” (właściciel, 27.12.2026, 23:03: źródłem jest Wikipedia, nie strony ATP i WTA)."""
    part = re.search(rf"<section begin=\"?{tour} singles race\"?\s*/>(.*?)<section end=\"?{tour} singles race", text, re.S)
    day = part and re.search(r"\{\{\s*as of\s*\|\s*(\d{4})\s*\|\s*(\d+)\s*\|\s*(\d+)", part[1], re.I); year = part and re.search(rf"\[\[(\d{{4}}) {tour} Finals", part[1])
    if not day or not year or day[1] != year[1]: raise ValueError("nie znaleziono tabeli albo jej daty")
    rows = []
    for row in re.split(r"\n\|-[^\n]*", re.sub(r"<!--.*?-->|<ref[^>]*/>|<ref.*?</ref>", "", part[1], flags=re.S).split("\n|}")[0])[1:]:
        who, cc = re.search(r"\[\[(?:[^\]|#]*\|)?([^\]|#]+)\]\](?!.*\[\[)", row, re.S), re.search(r"\|\s*([A-Z]{3})\s*\}\}", row)
        cells = [c.strip() for c in re.split(r"\n\s*\||\|\|", row[who.end():])][1:] if who else []
        if re.match(r"\s*\|\s*\d+\s*\n", row) and not (cells and re.fullmatch(r"[\d,]+", cells[0])): raise ValueError(f"nieodczytany wiersz: {row[:120]!r}")
        if cells and re.fullmatch(r"[\d,]+", cells[0]): rows.append(dict(name=re.sub(r" \(.*\)$", "", who[1]).strip(), cc=cc[1] if cc else None, pts=int(cells[0].replace(",", ""))))
    if not 5 <= len(rows) <= 60 or any(a["pts"] < b["pts"] for a, b in zip(rows, rows[1:])): raise ValueError(f"niepełna albo nieuporządkowana tabela ({len(rows)} pozycji)")
    for i, r in enumerate(rows): r["pos"] = rows[i - 1]["pos"] if i and rows[i - 1]["pts"] == r["pts"] else i + 1
    return date(*map(int, day.groups())), rows


def race(tour: str, ranking: list[dict], today: date) -> dict | None:
    """Race dla strony: tylko z ostatnich 30 dni, więc zakończony sezon znika, a nowy pojawia się sam. Nazwisko, kraj, wiek i forma z naszego rankingu."""
    try:
        day, rows = parse_race(get("https://en.wikipedia.org/w/index.php", params={"title": "Current tennis rankings", "action": "raw"}).text, tour)
    except Exception as e: print(f"::warning::{tour.lower()}: Race niedostępny ({str(e)[:120]})"); return None
    missing = []
    for r in rows:
        mine = [x for x in ranking if same_club(x["name"], r["name"])]
        if len(mine) == 1: r |= {k: mine[0][k] for k in ("name", "cc", "age", "form", "m", "x") if k in mine[0]}
        else: missing.append(r["name"])
    show = timedelta(0) <= today - day <= timedelta(days=RACE_DAYS)
    print(f"{tour.lower()}: Race z {day}, {len(rows)} pozycji, bez pary w rankingu: {missing or 'nikt'}, {'na stronie' if show else 'ukryty'}")
    return dict(as_of=day.isoformat(), rows=rows) if show else None


def tennis(tour: str, today: date) -> dict:
    d = json.loads((ROOT / "data/rankings" / tour.lower() / "latest.json").read_text(encoding="utf-8"))
    rows = [dict(pos=p["rank"], prev=p.get("previous_ranking"), name=p["name"], cc=p.get("country_code"), pts=p["points"]) for p in d["players"][:500]]
    if len(rows) < 100 or [r["pos"] for r in rows[:50]] != sorted(r["pos"] for r in rows[:50]): raise ValueError("niepełny ranking")
    form.attach(rows, form.tennis_games(tour, ROOT, [p["name"] for p in d["players"]], today), "name"); print(f"{tour.lower()}: forma dla {sum('m' in r for r in rows)}/{len(rows)} zawodników")
    born = form.births(tour, ROOT, [p["name"] for p in d["players"]], today); missing = [r["name"] for r in rows if r["name"] not in born]
    try:
        if missing: born |= form.wikidata_births(get("https://query.wikidata.org/sparql", params=dict(query=form.wikidata_query(missing, tour), format="json")).json())
    except Exception as e: print(f"::warning::{tour.lower()}: Wikidata niedostępna, wiek tylko z archiwów ({type(e).__name__})")
    for r in rows:
        if r["name"] in born and 12 < (n := form.age(born[r["name"]], today)) < 55: r["age"] = n
    print(f"{tour.lower()}: wiek dla {sum('age' in r for r in rows)}/{len(rows)}, z Wikidata {sum(n in born for n in missing)}")
    now = race(tour, rows, today)
    return dict(id=tour.lower(), sport="tennis", kind="tennis", name=f"Ranking {tour}", season=None, as_of=d["ranking_date"], source=f"{tour}, oficjalny ranking" + (", Wikipedia (CC BY-SA 4.0)" if now else ""), source_url=d["source_url"], tables=[dict(title=None, rows=rows)], **(dict(race=now) if now else {}))


def parse_valve(md: str) -> list[dict]:
    out = []
    for m in re.finditer(r"^\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(.+?)\s*\|\s*(.*?)\s*\|", md, re.M):
        out.append(dict(pos=int(m[1]), team=m[3], pts=int(m[2]), roster=m[4]))
    return out


CS2_TOP = 100
# Nazwa z rankingu Valve -> nazwa u nas i kraj zespołu (flaga). Zespół spoza listy pokazujemy pod nazwą Valve, z flagą neutralną. Uzupełniamy ręcznie, po nowym wydaniu rankingu (raz w miesiącu).
CS2_TEAMS = {v: (n or v, cc) for v, n, cc in (
    ("MOUZ", None, "de"), ("FURIA", None, "br"), ("Vitality", "Team Vitality", "fr"), ("BETBOOM", "BB Team", "ru"), ("Spirit", "Team Spirit", "ru"), ("Aurora", "Aurora Gaming", "tr"), ("Natus Vincere", None, "ua"),
    ("Falcons", "Team Falcons", "sa"), ("The MongolZ", None, "mn"), ("FUT", "FUT Esports", "tr"), ("G2", "G2 Esports", "de"), ("Nemiga", "Nemiga Gaming", "ru"), ("1win", None, "ru"), ("Ninjas in Pyjamas", None, "se"),
    ("PARIVISION", None, "ru"), ("Legacy", None, "br"), ("Astralis", None, "dk"), ("100 Thieves", None, "us"), ("Liquid", "Team Liquid", "nl"), ("BIG", None, "de"), ("MIBR", None, "br"), ("fnatic", "Fnatic", "ua"),
    ("B8", None, "ua"), ("HEROIC", None, "se"), ("FlyQuest", None, "au"), ("Eternal Fire", None, "hu"), ("HOTU", None, "ru"), ("M80", None, "us"), ("SINNERS", "SINNERS Esports", "cz"),
    ("Luminosity", "Luminosity Gaming", "ca"), ("FaZe", "FaZe Clan", "us"), ("magic", None, "ru"), ("Virtus.pro", None, "ru"), ("DENDELE", "DENDELE CS", "br"), ("Sangal", "Sangal Esports", "nl"),
    ("Imperial", "Imperial Esports", "br"), ("Envy", "ENVY", "fr"), ("JiJieHao", None, "cn"), ("K27", None, "ru"), ("GamerLegion", None, "de"), ("Wildcard", None, "us"), ("BBL", "BBL Esports", "dk"), ("9z", "9z Team", "ar"),
    ("Lynn Vision", "Lynn Vision Gaming", "cn"), ("Inner Circle", "Inner Circle Esports", "ua"), ("Nemesis", "Team Nemesis", "ru"), ("Betclic", "Betclic Apogee Esports", "pl"), ("BESTIA", None, "ar"),
    ("Alliance", None, "se"), ("SAW", None, "pt"), ("PRIVATE", None, "ru"), ("Nuclear TigeRES", None, "ru"), ("BC.Game", "BC.Game Esports", None), ("Iberian Soul", None, "es"), ("Metizport", None, "ee"), ("NRG", None, "us"),
    ("Chinggis Warriors", None, "mn"), ("paiN", "paiN Gaming", "br"), ("Nexus", "Nexus Gaming", "ro"), ("TYLOO", None, "cn"), ("FOKUS", None, "de"), ("Phantom", "Phantom Esports", "pl"), ("UNiTY", "UNiTY esports", "sk"),
    ("Fluxo", None, "br"), ("Voca", "Team Voca", "us"), ("WBT", "WhiteBIT Team", "ua"), ("NEXVOID", None, "mn"), ("RBLS", "RBLS Gaming", "pt"), ("Hype Tech", None, "rs"), ("FORZE Reload", None, "ru"),
    ("5star", "5star eSports", "mn"), ("SportsBetExpert", None, "us"), ("33", None, "ru"), ("Galorys", None, "br"), ("BARCA", "BARCA esports", "br"), ("EYEBALLERS", None, "se"), ("INFINITE", None, "ro"),
    ("NAVI Junior", "Natus Vincere Junior", "ua"), ("Omega", "OMEGA", "kz"), ("BRUTE", None, "cz"), ("BASEMENT BOYS", None, "ua"), ("Inner Circle Academy", None, "ua"), ("QUAZAR", None, "ru"),
    ("Spirit Academy", "Team Spirit Academy", "rs"), ("Color", None, "ru"), ("Lazer Cats", None, "ua"), ("Alter Ego", None, "id"), ("WBT Academy", "WhiteBIT Academy", "ua"), ("LAG", "Life's A Game", "us"),
    ("NT", "Nice Try", "ua"), ("Butterfly", None, "ru"), ("Acend", None, "bg"), ("PCIFIC", None, "tr"), ("ShindeN", None, "ar"), ("KOI", "Movistar KOI", "es"), ("GOSH", None, "ae"), ("Team ACES", None, "ru"),
    ("WOPA Esport", None, "dk"), ("VP.Future", None, "ru"), ("Marsborne", None, "us"),
)}


def cs2_valve(today: date) -> dict:
    import os
    import requests
    head = {"Authorization": "Bearer " + os.environ["GITHUB_TOKEN"]} if os.environ.get("GITHUB_TOKEN") else {}
    repo = "ValveSoftware/counter-strike_regional_standings"; files = []
    for y in (today.year, today.year - 1):
        r = requests.get(f"https://api.github.com/repos/{repo}/contents/live/{y}", headers=UA | head, timeout=30)
        if r.ok: files += [(m[1], y) for f in r.json() if (m := re.fullmatch(r"standings_global_(\d{4}_\d\d_\d\d)\.md", f["name"]))]
    files.sort(reverse=True); read = lambda part, f: parse_valve(get(f"https://raw.githubusercontent.com/{repo}/main/live/{f[1]}/standings_{part}_{f[0]}.md").text)
    rows = read("global", files[0]); prev = {r["team"]: r["pos"] for r in read("global", files[1])}
    for r in rows:
        r["prev"] = prev.get(r["team"]); r["team"], r["cc"] = CS2_TEAMS.get(r["team"], (r["team"], None))
    return dict(as_of=files[0][0].replace("_", "-"), rows=rows, source="Valve Regional Standings", source_url=f"https://github.com/{repo}")


def cs2(today: date) -> dict:
    """Tylko oficjalny ranking z GitHuba Valve, nowy raz w miesiącu (właściciel, 27.12.2026). Regulamin API Liquipedii nie pozwala na nasze zastosowanie."""
    best = cs2_valve(today); rows = best.pop("rows")[:CS2_TOP]
    if len(rows) < CS2_TOP or [r["pos"] for r in rows] != sorted(r["pos"] for r in rows): raise ValueError("niepełny ranking")
    print(f"cs2: ranking Valve z {best['as_of']}, bez kraju: {', '.join(r['team'] for r in rows if not r['cc']) or 'nikt'}")
    try:
        import os
        teams = [r["team"] for r in rows]; form.attach(rows, form.cs2_games(teams, form.cs2_matches(teams, os.environ["NEON_DATABASE_URL"])))
        print(f"cs2: forma dla {sum('m' in r for r in rows)}/{len(rows)}, bez formy: {', '.join(r['team'] for r in rows if 'm' not in r) or 'nikt'}")
    except Exception as e: print(f"::warning::cs2: bez formy ({type(e).__name__})")   # bez treści błędu: logi są publiczne
    return dict(id="cs2", sport="cs2", kind="cs2", name="Ranking CS2, top 100", season=None, tables=[dict(title=None, rows=rows)], **best)


def main(out: str) -> None:
    today, folder = datetime.now(timezone.utc).date(), Path(out); folder.mkdir(parents=True, exist_ok=True)
    coming = fixtures()
    jobs = [("atp", lambda: tennis("ATP", today)), ("wta", lambda: tennis("WTA", today)), *((k, lambda k=k: football(k, today, coming)) for k in FOOTBALL), ("nba", lambda: nba(today)), ("nhl", lambda: nhl(today)), ("nfl", lambda: nfl.nfl(get(nfl.URL).text)), ("f1", lambda: f1.download(today.year)), ("cs2", lambda: cs2(today))]
    failed = []
    for key, job in jobs:
        try:
            d = paint(job()); d["generated_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
            (folder / f"{key}.json").write_text(json.dumps(d, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
            print(f"{key}: ok, {sum(len(t['rows']) for t in d['tables'])} pozycji, stan na {d['as_of']}")
            limit = {"tennis": 21, "cs2": 45, "nba": 3, "nhl": 3}.get(d["sport"])
            if limit and today - date.fromisoformat(d["as_of"]) > timedelta(days=limit): print(f"::warning::{key}: dane z {d['as_of']}, starsze niż {limit} dni")
        except Exception as e:
            failed.append(key); print(f"::warning::{key}: bez zmian ({type(e).__name__}: {str(e)[:200]})")
    if len(failed) > len(jobs) // 2: sys.exit("większość rankingów nie powstała: " + ", ".join(failed))


if __name__ == "__main__":
    main(sys.argv[1])
