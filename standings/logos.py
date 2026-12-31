"""Koszulki drużyn dla strony (właściciel, 31.12.2026, 17:10). Zastępują herby i logo linkowane z Wikipedii: strona ma własne obrazy w /assets/kits (repo predyktor-www), rysowane przez standings/kit_render.py z tabeli standings/kits.py.

Uruchom: python -m standings.logos <folder z rankingami>. Zapis: logos.json, obok rankingów. Nic nie pobiera z sieci. Plik zawiera:
- football, nba, nhl, nfl, euroleague: klucze drużyn, które mają koszulkę; footballkeys: każdy zapis klubu u bukmacherów -> klucz koszulki,
- cs2cc, tennis, f1: kraj (i płeć tenisisty) do flagi przy wspólnej ikonie,
- missing: drużyny bez koszulki i osoby bez kraju, dla panelu admina. Strona pokazuje im ikonę neutralną.
"""
from __future__ import annotations

import json
import os
import re
import sys
import unicodedata
from datetime import datetime, timezone
from pathlib import Path

from football.names import LETTERS, index
from standings.build import ARCH, CLUBS, CS2_TEAMS, FOOTBALL, rows_of, season_start
from standings.clubs import ARTICLES
from standings.kit_away import packed
from standings.kits import KITS, LEAGUES

FOOTBALL_LEAGUES = {c: t for c, t in LEAGUES.items() if c not in KITS}
MIN_KITS = {"football": 260, "nba": 30, "nhl": 32, "nfl": 32, "euroleague": 18}


def key(name: str) -> str:
    """Ten sam klucz co logoKey w src/platform-v3.js: bez wielkości liter, znaków i słów, które bukmacherzy pomijają."""
    n = unicodedata.normalize("NFKD", str(name).lower().translate(LETTERS)).encode("ascii", "ignore").decode().lower()
    words = [w for w in re.findall(r"[a-z0-9]+", n) if w not in {"team", "esports", "esport", "gaming", "clan", "cs", "cs2"}]
    return "".join(words) or re.sub(r"[^a-z0-9]", "", n)


# Zapisy bukmacherów, których nie ma w football/names.py (tam trafiają tylko te potrzebne do prognoz). Także zapisy firm niemieckich, hiszpańskich, włoskich i portugalskich (odczyt z bazy 31.12.2026).
MORE = {t: v.split("|") for t, v in {
    "Atalanta": "a bergamo", "Inter": "inter m|FC Internazionale Milano|Inter Mailand|Inter de Milao|Internazionale", "Frosinone": "frosinone calcio", "Fiorentina": "AC Florenz|Florenz|Florencia|Florenca", "Milan": "AC Mailand|Mailand", "Roma": "AS Rom|Rom", "Lazio": "Lazio Rom", "Napoli": "Neapel|SSC Neapel|Napoles",
    "Torino": "FC Turin|Turin FC|Turin", "Juventus": "Juventus Turin", "Bologna": "Bolonia|Bologna FC 1909|Bolonha", "Genoa": "Genoa CFC|Genua|Genua CFC|Genova", "Sassuolo": "US Sassuolo Calcio", "Udinese": "Udinese Calcio", "Venezia": "Venedig|Venecia",
    "Real Madrid": "real m", "Ath Madrid": "At. Madrid|Atlético de Madrid|Club Atletico de Madrid", "Ath Bilbao": "Bilbao", "Betis": "Betis Sevilla|Real Betis Balompie", "Celta": "Celta de Vigo|RC Celta de Vigo", "Alaves": "CD Alaves", "La Coruna": "A Coruňa|A Coruna|Deportivo A Corunya|Deportivo de A Coruña|RC Deportivo A Coruna|RC Deportivo La Coruna",
    "Espanol": "RCD Espanyol de Barcelona", "Vallecano": "Rayo|Rayo Vallecano de Madrid", "Santander": "Real Racing Club", "Sociedad": "Real Sociedad de Futbol",
    "Marseille": "olympique marsylia|Marselha|Marsella", "Nice": "Niza|Nizza|OGC Nizza", "Lyon": "O. Lyon", "Lille": "OSC Lille", "Strasbourg": "Estrasburgo|Racing Straßburg|Strasbourg Alsace|Straßburg", "Rennes": "Stade Rennais FC 1901", "Auxerre": "Auxerre AJ", "Le Mans": "Le Mans UC 72",
    "Santa Clara": "Santa Clara Azores", "Sp Lisbon": "Sporting Lissabon|Sporting Lisboa|Sporting Lisbon", "Oud-Heverlee Leuven": "oud heverlee",
    "Legia": "legia warsaw", "Rakow": "rks rakow czestochowa", "Cracovia": "cracovia krakow", "Jagiellonia": "jagiellonia bialystok", "Wisla": "wisla krakow", "Zaglebie": "zaglebie lubin", "Pogon Szczecin": "pogon", "Radomiak Radom": "radomiak", "Korona Kielce": "korona", "Piast Gliwice": "piast", "Widzew Lodz": "widzew"}.items()}


def football_keys() -> dict[str, str]:
    """Klucz każdego znanego zapisu klubu (tabele, bukmacherzy) -> klucz nazwy z archiwum. Zapis pasujący do dwóch klubów wypada."""
    out: dict[str, str] = {}; clash = set()
    for code, clubs in FOOTBALL_LEAGUES.items():
        forms = [(k, t) for k, t in index(code, clubs).items()] + [(x, t) for t in clubs for x in (t, CLUBS.get(t, t), ARTICLES.get(code, {}).get(t, t).split(" (")[0], *MORE.get(t, ()))]
        for form, t in forms:
            if out.setdefault(key(form), key(t)) != key(t): clash.add(key(form))
    return {k: v for k, v in out.items() if k not in clash}


NOISE = re.compile(r"(^|[\s.])(?:fc|cf|afc|sc|ac)(?=$|[\s.])", re.I)


def club(name: str, keys: dict[str, str]) -> str | None:
    """Tak samo szuka strona (kitOf w src/platform-v3.js)."""
    return keys.get(key(name)) or keys.get(key(NOISE.sub(r"\1", name)))


def unlisted(today) -> list[str]:
    """Kluby z tabel bieżącego sezonu bez wpisu w kits.py (po awansach)."""
    y = season_start(today); out = []
    for code, folder, *_ in FOOTBALL.values():
        path = ARCH / "Football" / folder
        teams = {r["Home"] for r in rows_of(path) if r["Season"] == f"{y}/{y + 1}"} if code == "POL" else {r["HomeTeam"] for r in rows_of(path / f"{y}_{y + 1}.csv")}
        out += sorted(t.strip() for t in teams if t and t.strip() not in LEAGUES[code])
    path = ARCH / "Football" / "USA" / "USA.csv"; out += sorted(t for t in {r["Home"].strip() for r in rows_of(path) if r["Season"].strip() >= str(today.year - 1)} if t not in LEAGUES["MLS"])
    return out


def countries() -> dict[str, str]:
    """CS2: klucz nazwy (z rankingu Valve i ze strony) -> kod kraju."""
    return {key(n): cc for v, (name, cc) in CS2_TEAMS.items() if cc for n in (v, name)}


def people(folder: Path) -> tuple[dict, dict]:
    """Kraje z gotowych rankingów: tenisista -> [kraj, m albo w], kierowca -> kraj."""
    tennis, f1 = {}, {}
    for tour, sex in (("atp", "m"), ("wta", "w")):
        for t in _tables(folder / f"{tour}.json"): tennis |= {key(r["name"]): [r["cc"], sex] for r in t["rows"] if r.get("cc")}
    for t in _tables(folder / "f1.json"): f1 |= {key(r.get("name") or r["team"]): r["cc"] for r in t["rows"] if r.get("cc")}
    return tennis, f1


def _tables(path: Path) -> list[dict]:
    try: return json.loads(path.read_text(encoding="utf-8")).get("tables", [])
    except (OSError, ValueError): return []


UPCOMING = "SELECT DISTINCT league, n FROM (SELECT league, home AS n FROM public.football_matches WHERE start_at > now() UNION SELECT league, away FROM public.football_matches WHERE start_at > now()) x ORDER BY 1, 2"
PLAYERS = """SELECT DISTINCT p.display_name, p.country_code, CASE WHEN COALESCE(p.ranking_tour, '') = 'WTA' OR concat_ws(' ', e.competition_label, e.tournament_name) ~* '\\m(WTA|W[0-9]{2,3}|women)\\M' THEN 'w' ELSE 'm' END
  FROM public.tennis_events e JOIN public.tennis_players p ON p.id IN (e.player_a_id, e.player_b_id) WHERE e.scheduled_at > now() - interval '3 days'"""


def from_base() -> tuple[list, list]:
    """Kluby i tenisiści z nadchodzących meczów. Tylko odczyt; bez bazy zostają same rankingi."""
    if not os.environ.get("NEON_DATABASE_URL"): return [], []
    import psycopg
    with psycopg.connect(os.environ["NEON_DATABASE_URL"], connect_timeout=20) as c:
        c.read_only = True
        return c.execute(UPCOMING).fetchall(), c.execute(PLAYERS).fetchall()


def absent(folder: Path, keys: dict[str, str], clubs: list, players: list, cs2: dict) -> list[dict]:
    """Czego brakuje: wiersz na drużynę albo osobę, bez powtórek."""
    seen: dict[tuple, dict] = {}
    def add(sport, name, league, what): seen.setdefault((sport, key(name)), {"sport": sport, "name": name, "league": league, "what": what})
    for path in sorted(folder.glob("*.json")):
        if path.name == "logos.json": continue
        data = json.loads(path.read_text(encoding="utf-8")); kind = data.get("kind")
        for r in (r for t in data.get("tables", []) for r in t["rows"]):
            if kind == "football" and not club(r["team"], keys): add("football", r["team"], data.get("name") or data["id"], "koszulka")
            elif kind in KITS and kind != "football" and key(r["team"]) not in {key(n) for n in KITS[kind]}: add(kind, r["team"], data.get("name") or data["id"], "koszulka")
            elif kind == "cs2" and key(r["team"]) not in cs2: add("cs2", r["team"], data.get("name") or "CS2", "kraj")
    for league, name in clubs:
        if league in FOOTBALL_LEAGUES and not club(name, keys): add("football", name, league, "koszulka albo zapis nazwy")
    for name, cc, _ in players:
        if not (cc or "").strip(): add("tennis", name, "Tenis", "kraj")
    return list(seen.values())


def main(folder: str) -> None:
    out = Path(folder); out.mkdir(parents=True, exist_ok=True)
    teams: dict = {s: {key(n): 1 for n in t} for s, t in KITS.items()}
    for s, n in MIN_KITS.items():
        if len(teams[s]) < n: sys.exit(f"{s}: za mało koszulek ({len(teams[s])}), zostaje poprzedni plik")
    keys = football_keys(); cs2 = countries(); tennis, f1 = people(out); note = None
    try: clubs, players = from_base()
    except Exception as e: clubs, players, note = [], [], f"baza nie odpowiedziała: {type(e).__name__}"; print("::warning::koszulki: " + note)
    tennis |= {key(n): [(cc or "").strip(), sex] for n, cc, sex in players}
    missing = absent(out, keys, clubs, players, cs2)
    try: missing += [{"sport": "football", "name": n, "league": "nowy sezon", "what": "koszulka"} for n in unlisted(datetime.now(timezone.utc).date()) if not club(n, keys)]
    except (OSError, KeyError) as e: print(f"::warning::koszulki: nie sprawdzono nowego sezonu: {e}")
    if missing: print("::warning::bez koszulki lub kraju: " + ", ".join(f"{m['name']} ({m['sport']})" for m in missing[:60]))
    print("koszulki: " + ", ".join(f"{s} {len(t)}" for s, t in teams.items()) + f"; zapisy klubów: {len(keys)}; tenisiści: {len(tennis)}; kierowcy: {len(f1)}; braki: {len(missing)}")
    body = teams | {"footballkeys": keys, "cs2cc": cs2, "tennis": tennis, "f1": f1, "away": {s: {key(h): v for h, v in packed(s).items()} for s in KITS}, "missing": missing, **({"note": note} if note else {})}
    (out / "logos.json").write_text(json.dumps({"id": "logos", "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "source": "Owltips", "teams": body}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


if __name__ == "__main__":
    main(sys.argv[1])
