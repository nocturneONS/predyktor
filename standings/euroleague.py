"""Tabela Euroligi (właściciel, 29.12.2026, 22:16). Źródło: Wikipedia (CC BY-SA 4.0), artykuł sezonu zasadniczego, aktualizowany po każdej kolejce.

Miejsca, zwycięstwa i punkty są z tabeli w artykule, więc mają oficjalną kolejność przy równych bilansach. Bilans u siebie i na wyjeździe, dogrywki, formę i zmianę miejsca liczymy z listy meczów w tym samym artykule,
a pokazujemy je tylko wtedy, gdy mecze dają ten sam bilans co tabela. Oficjalnego API Euroligi nie używamy: nie ma warunków, które pozwalałyby na użycie komercyjne.
"""
from __future__ import annotations

import re
import unicodedata
from datetime import date, datetime

from standings import form

# Skróty i zapisy te same co w kursach (workers/shared/nba.ts, us-drops.ts).
TEAMS = {"ASV": ("ASVEL", "asvel|villeurbanne"), "BAR": ("Barcelona", "barcelona"), "BAS": ("Baskonia", "baskonia|vitoria"), "BAY": ("Bayern", "bayern"), "BES": ("Beşiktaş", "besiktas"), "CZV": ("Crvena zvezda", "crvena zvezda|red star"),
         "DUB": ("Dubai Basketball", "dubai"), "EFS": ("Anadolu Efes", "efes"), "FEN": ("Fenerbahçe", "fenerbahce"), "HTA": ("Hapoel Tel Aviv", "hapoel( [a-z]+)? tel"), "MIL": ("Olimpia Milano", "milano?"), "MTA": ("Maccabi Tel Aviv", "maccabi"),
         "OLY": ("Olympiacos", "olympiacos|olympiakos"), "PAO": ("Panathinaikos", "panathinaikos"), "PRS": ("Paris Basketball", "paris"), "PTZ": ("Partizan", "partizan"), "RMA": ("Real Madrid", "real madrid"), "VAL": ("Valencia Basket", "valencia"),
         "VIR": ("Virtus Bologna", "virtus|bologna"), "ZAL": ("Žalgiris", "zalgiris")}
NAME = {c: n for c, (n, _) in TEAMS.items()}
ARTICLE = "{y} EuroLeague regular season"


def code(name: str) -> str | None:
    n = unicodedata.normalize("NFKD", str(name).lower().replace("ı", "i")).encode("ascii", "ignore").decode(); n = re.sub(r"[^a-z0-9]+", " ", n).strip()
    hits = [c for c, (_, r) in TEAMS.items() if re.search(rf"(^| )({r})( |$)", n)]
    return hits[0] if len(hits) == 1 else None


def boxes(text: str) -> list[dict[str, str]]:
    """Szablony „basketballbox” (każda odmiana): parametry z najwyższego poziomu, bez rozbierania zagnieżdżonych szablonów i linków."""
    out = []
    for m in re.finditer(r"\{\{\s*[Bb]asketball ?box[^|{}]*", text):
        i, depth, square, part, parts = m.end(), 1, 0, "", []
        while i < len(text) and depth:
            two = text[i:i + 2]
            if two == "{{": depth += 1; part += two; i += 2; continue
            if two == "}}":
                depth -= 1; i += 2
                if depth: part += two
                continue
            if two == "[[": square += 1; part += two; i += 2; continue
            if two == "]]": square -= 1; part += two; i += 2; continue
            if text[i] == "|" and depth == 1 and square <= 0: parts.append(part); part = ""
            else: part += text[i]
            i += 1
        parts.append(part); out.append({k.strip().lower().replace(" ", "").replace("_", ""): v.strip() for p in parts if "=" in p for k, v in [p.split("=", 1)]})
    return out


def day_of(text: str) -> date | None:
    m = re.search(r"\b(\d{1,2}) ([A-Z][a-z]+) (20\d\d)", text) or re.search(r"\b([A-Z][a-z]+) (\d{1,2}),? (20\d\d)", text)
    if m:
        a, b, y = m.groups(); d, mon = (a, b) if a.isdigit() else (b, a)
        try: return datetime.strptime(f"{d} {mon} {y}", "%d %B %Y").date()
        except ValueError: return None
    m = re.search(r"\b(20\d\d)[-|](\d{1,2})[-|](\d{1,2})\b", text)
    return date(*map(int, m.groups())) if m else None


def games(text: str) -> tuple[list[tuple], list[str]]:
    """(dzień, gospodarz, gość, punkty, punkty, czy dogrywka) rozegranych meczów i zapisy, których nie odczytaliśmy."""
    from standings.build import plain
    out, odd = [], []; text = re.sub(r"<!--.*?-->|<ref[^>]*/>|<ref.*?</ref>", "", text, flags=re.S)
    for b in boxes(text):
        pick = lambda *k: next((b[x] for x in k if b.get(x)), "")
        sa, sb = (re.search(r"\d{2,3}", plain(pick(*k))) for k in (("scorea", "score1", "hscore"), ("scoreb", "score2", "ascore")))
        if not sa or not sb:
            both = re.search(r"(\d{2,3})\s*[–−-]\s*(\d{2,3})", plain(pick("score", "result")))
            if not both: continue  # mecz jeszcze nierozegrany
            x, y = int(both[1]), int(both[2])
        else: x, y = int(sa[0]), int(sb[0])
        h, a, d = code(pick("teama", "team1", "home")), code(pick("teamb", "team2", "away")), day_of(pick("date", "bg date"))
        if not h or not a or h == a or not d or x == y: odd.append(f"{pick('date')[:40]} | {pick('teama', 'team1')[:60]} | {pick('teamb', 'team2')[:60]}"); continue
        out.append((d, h, a, x, y, bool(re.search(r"\d", " ".join(v for k, v in b.items() if re.fullmatch(r"(ot|ot\d|overtime|\dot)", k))))))
    return sorted(set(out)), odd


def table(day: date, rows: list[dict], played: list[tuple]) -> list[dict]:
    """rows: tabela z artykułu w oficjalnej kolejności; played: mecze z listy."""
    from standings.build import with_moves
    codes = [code(r["team"]) for r in rows]
    if len(rows) != 20 or None in codes or len(set(codes)) != 20: raise ValueError(f"nieznane drużyny: {[r['team'] for r, c in zip(rows, codes) if not c]}")
    st = {c: dict(w=0, l=0, otw=0, otl=0, home=[0, 0], away=[0, 0]) for c in codes}
    for _, h, a, x, y, ot in played:
        for t, won, side in ((h, x > y, "home"), (a, y > x, "away")):
            s = st[t]; s["w" if won else "l"] += 1; s["otw" if won else "otl"] += ot; s[side][not won] += 1
    same = all((st[c]["w"], st[c]["l"]) == (r["w"], r["l"]) for c, r in zip(codes, rows)); out = []
    for c, r in zip(codes, rows):
        n = r["w"] + r["l"]; s = st[c]
        out.append(dict(pos=r["pos"], team=NAME[c], p=n, w=r["w"], l=r["l"], gf=r["gf"], ga=r["ga"], diff=round((r["gf"] - r["ga"]) / n, 1) if n else 0, zone="po" if r["pos"] <= 6 else "playin" if r["pos"] <= 10 else None,
                        **(dict(otw=s["otw"], otl=s["otl"], home="{}-{}".format(*s["home"]), away="{}-{}".format(*s["away"])) if same else {})))
    if not same:
        print(f"::warning::euroliga: lista meczów ({len(played)}) nie zgadza się z tabelą: {[(NAME[c], st[c]['w'], st[c]['l'], r['w'], r['l']) for c, r in zip(codes, rows) if (st[c]['w'], st[c]['l']) != (r['w'], r['l'])][:6]}"); return out
    last = {}
    for d, h, a, *_ in played: last[NAME[h]] = last[NAME[a]] = d
    for r in out: last.setdefault(r["team"], date.max)

    def before(d: date) -> list[dict]:
        w, net = {c: [0, 0] for c in codes}, dict.fromkeys(codes, 0)
        for g, h, a, x, y, _ in played:
            if g < d:
                for t, m in ((h, x - y), (a, y - x)): w[t][m < 0] += 1; net[t] += m
        order = sorted(codes, key=lambda c: (-(w[c][0] / max(sum(w[c]), 1)), -net[c])); return [dict(team=NAME[c], pos=i) for i, c in enumerate(order, 1)]
    out = with_moves(out, last, before)
    form.attach(out, form.team_games([(d, NAME[h], NAME[a], x, y, "po dogrywce" if ot else "") for d, h, a, x, y, ot in played]))
    return out


def euroleague(today: date) -> dict:
    from standings.build import season_start, wiki
    y = season_start(today); season = f"{y}–{str(y + 1)[2:]}"; title = ARTICLE.format(y=season); day, rows, _, _, text = wiki(title)
    if not rows or not day: raise ValueError("nie ma tabeli w artykule")
    played, odd = games(text); print(f"euroliga: mecze z wynikiem {len(played)}, do {played[-1][0] if played else '—'}, nieodczytane {len(odd)}: {odd[:3]}")
    if not played: print("euroliga: szablony w artykule:", sorted({m.strip() for m in re.findall(r"\{\{\s*([A-Za-z][A-Za-z ]{3,30})", text)})[:40], [sorted(b) for b in boxes(text)[:1]])
    return dict(id="euroleague", sport="euroleague", kind="euroleague", name="Euroliga", season=f"{y}/{str(y + 1)[2:]}", as_of=day.isoformat(), source="Wikipedia (CC BY-SA 4.0)", source_url="https://en.wikipedia.org/wiki/" + title.replace(" ", "_"),
                tables=[dict(title=None, rows=[{k: v for k, v in r.items() if v is not None} for r in table(day, rows, played)])])


SAVE = """INSERT INTO public.us_results AS o (league, source_match_id, start_at, home, away, hs, "as", finish)
SELECT 'euroleague', x.id, x.start_at, x.home, x.away, x.hs, x.as_, x.finish FROM jsonb_to_recordset(%s::jsonb) AS x(id text, start_at timestamptz, home text, away text, hs int, as_ int, finish text)
WHERE NOT EXISTS (SELECT 1 FROM public.us_results r WHERE r.league = 'euroleague' AND r.source_match_id <> x.id AND r.home = x.home AND r.away = x.away AND abs(extract(epoch FROM r.start_at - x.start_at)) < 64800)
ON CONFLICT (league, source_match_id) DO UPDATE SET start_at = excluded.start_at, hs = excluded.hs, "as" = excluded."as", finish = excluded.finish, fetched_at = now()
WHERE (o.start_at, o.hs, o."as", o.finish) IS DISTINCT FROM (excluded.start_at, excluded.hs, excluded."as", excluded.finish)"""


def records(played: list[tuple], today: date, days: int = 30) -> list[dict]:
    """Wyniki do rozliczania typów. Artykuł podaje dzień, a mecze są wieczorem, więc przyjmujemy 18:00 UTC (dopasowanie do typu ma 12 godzin zapasu)."""
    return [dict(id=f"wiki-{d.isoformat()}-{h}-{a}", start_at=f"{d.isoformat()}T18:00:00Z", home=h, away=a, hs=x, as_=y, finish="AOT" if ot else "FT") for d, h, a, x, y, ot in played if 0 <= (today - d).days <= days]


def main() -> None:
    """Zapis wyników z Wikipedii i rozliczenie typów. Nie zależy od API-Sports; gdy tamto zapisało mecz pierwsze, zostaje tamten wiersz."""
    import json
    import os
    from datetime import timezone

    import psycopg

    from basketball.results import MISSING, MOVE, SETTLE
    from standings.build import season_start, wiki
    today = datetime.now(timezone.utc).date(); y = season_start(today); played, odd = games(wiki(ARTICLE.format(y=f"{y}–{str(y + 1)[2:]}"))[4]); rows = records(played, today)
    if not played: raise SystemExit("Euroliga: nie odczytano żadnego meczu")
    with psycopg.connect(os.environ["NEON_DATABASE_URL"], connect_timeout=30) as c, c.cursor() as cur:
        saved = cur.execute(SAVE, (json.dumps(rows),)).rowcount; cur.execute(MOVE.format("euroleague"))
        settled = cur.execute(SETTLE.format("euroleague").replace("'api-sports'", "'wikipedia'")).rowcount; missing = cur.execute(MISSING.format("euroleague")).fetchall()
    print(f"Euroliga: mecze z 30 dni {len(rows)}, zapisane {saved}, mecze z typami rozliczone {settled}, nieodczytane {len(odd)}")
    if missing: print(f"::warning::Euroliga: bez wyniku {[f'{a}@{h}' for h, a in missing]}")


if __name__ == "__main__":
    main()
