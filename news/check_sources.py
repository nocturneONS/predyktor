"""Sprawdzian źródeł newsów: czy kanał odpowiada, jak świeży jest i czy robots.txt serwisu pozwala go czytać.

Czyta tylko publiczne kanały RSS, każdy raz, z naszym podpisem. Zakaz w robots.txt = nie pobieramy. Odmowa (403, 429) = źródło odpada, bez ponawiania.
W logach są tylko liczby, bez treści newsów. Uruchamiane ręcznie: workflow „News sources check”.
"""
from __future__ import annotations

import re
import sys
import urllib.robotparser
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.parse import urlsplit

UA = "OwltipsNews/1 (+https://owltips.app)"
LIST = Path(__file__).with_name("sources.txt")


def sources(text: str) -> list[tuple[str, str, str]]:
    """Wiersz: dyscyplina | nazwa | adres."""
    return [tuple(x.strip() for x in line.split("|", 2)) for line in text.splitlines() if line.strip() and not line.startswith("#")]


def when(text: str) -> datetime | None:
    try: d = parsedate_to_datetime(text)
    except (TypeError, ValueError):
        try: d = datetime.fromisoformat(text.strip().replace("Z", "+00:00"))
        except ValueError: return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def read(xml: str) -> list[datetime | None]:
    blocks = re.findall(r"<item[\s>].*?</item>", xml, re.S | re.I) or re.findall(r"<entry[\s>].*?</entry>", xml, re.S | re.I); out = []
    for b in blocks:
        m = re.search(r"<(pubDate|published|updated|dc:date)[^>]*>\s*(?:<!\[CDATA\[)?\s*(.*?)\s*(?:\]\]>)?\s*</\1>", b, re.S | re.I); out.append(when(m[2]) if m else None)
    return out


def allowed(session, url: str) -> bool | None:
    """None: robots.txt nie dało się przeczytać (inaczej niż brak pliku, który znaczy zgodę)."""
    p = urlsplit(url); r = session.get(f"{p.scheme}://{p.netloc}/robots.txt", timeout=15, headers={"user-agent": UA})
    if r.status_code in (404, 410): return True
    if r.status_code != 200: return None
    rp = urllib.robotparser.RobotFileParser(); rp.parse(r.text.splitlines()); return rp.can_fetch("OwltipsNews", url)


def check(row: tuple[str, str, str], now: datetime) -> str:
    import requests
    sport, name, url = row; s = requests.Session()
    try:
        ok = allowed(s, url)
        if ok is False: return f"{sport} | {name} | ZAKAZ robots.txt"
        r = s.get(url, timeout=20, headers={"user-agent": UA, "accept": "application/rss+xml, application/xml, text/xml, */*;q=0.1"})
        if r.status_code != 200: return f"{sport} | {name} | HTTP {r.status_code}"
        t = read(r.text); known = [x for x in t if x and x <= now]
        if not t: return f"{sport} | {name} | brak wpisów ({r.headers.get('content-type', '?')[:30]})"
        return f"{sport} | {name} | OK{'' if ok else ' (robots nieczytelne)'} | wpisy {len(t)} | najnowszy {round((now - max(known)).total_seconds() / 60) if known else '?'} min | z 24 h {sum((now - x).total_seconds() < 86400 for x in known)}"
    except requests.RequestException as e: return f"{sport} | {name} | błąd {type(e).__name__}"


if __name__ == "__main__":
    rows = sources(LIST.read_text(encoding="utf-8")); now = datetime.now(timezone.utc)
    with ThreadPoolExecutor(8) as pool: lines = list(pool.map(lambda r: check(r, now), rows))
    print("\n".join(lines)); print(f"RAZEM {len(rows)}, działa {sum('| OK' in x for x in lines)}"); sys.exit(0)
