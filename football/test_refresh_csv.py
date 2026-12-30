import json
import tempfile
from pathlib import Path

from football import refresh_csv as r
from football.refresh_csv import EXTRA, FILES, ROOT, merge

HEAD = "Div,Date,Time,HomeTeam,AwayTeam,FTHG,FTAG,FTR,HS,AS,HST,AST\n"
A = "E0,25/10/2026,15:00,Arsenal,Leeds,2,1,H,10,5,6,2\n"
B = "E0,01/11/2026,15:00,Leeds,Hull,0,0,D,9,9,1,1\n"


def bad(*args) -> str:
    try: merge(*args)
    except ValueError as e: return str(e)
    raise AssertionError("powinien być błąd")


def main():
    old = (HEAD + A).encode(); go = lambda new, was=old, lg="E0": merge(was, new.encode(), lg)
    out, i = go(HEAD + A + B); assert out == (HEAD + A + B).encode() and (i["new"], i["filled"]) == (1, 0)  # tylko dopisany wiersz
    assert go(HEAD + A)[0] == old and go(HEAD + B)[0] == (HEAD + A + B).encode()  # ucięty plik nie zabiera zapisanych meczów
    out, i = go(HEAD + A.replace("2,1,H", "2,2,D")); assert out == old and len(i["other"]) == 1  # inny wynik: zostaje nasz
    out, i = go(HEAD + A.replace("25/10", "26/10")); assert out == old and i["new"] == 0  # poprawiona data to ten sam mecz
    out, i = go(HEAD + A + A.replace("25/10/2026", "14/02/2027")); assert i["new"] == 1  # Szkocja: ta sama para gra drugi raz
    gap = (HEAD + A.replace("6,2\n", ",\n") + B).encode(); out, i = go(HEAD + A + B, gap); assert out == (HEAD + A + B).encode() and i["filled"] == 1
    out, i = go(HEAD.strip() + ",HxG\n" + A.strip() + ",1.7\n"); assert out == (HEAD.strip() + ",HxG\n" + A.strip() + ",1.7\n").encode() and i["columns"] == ["HxG"]
    assert go(HEAD + A + "E0,08/11/2026,15:00,Hull,Leeds,,,,,,,\n")[0] == old  # mecz bez wyniku czeka
    assert bad(old, (HEAD + A.replace("E0", "E1")).encode(), "E0") == "inna liga" and bad(old, b"<html>blad</html>", "E0") == "brak wymaganych kolumn"
    crlf = b"\xef\xbb\xbf" + (HEAD + A).replace("\n", "\r\n").encode(); out, _ = go(HEAD + A + B, crlf); assert out == b"\xef\xbb\xbf" + (HEAD + A + B).replace("\n", "\r\n").encode()

    for lg, path in [(k, ROOT / f / "2026_2027.csv") for k, f in FILES.items()] + [(k, ROOT / f / f"{k}.csv") for k, f in EXTRA.items()]:  # prawdziwe pliki
        raw = path.read_bytes(); same, i = merge(raw, raw, lg); assert same == raw and not i["new"] and not i["filled"] and not i["other"], (lg, i)
        end = b"\r\n" if b"\r\n" in raw else b"\n"; body = raw.rstrip(b"\r\n").split(end); short = end.join(body[:-5]) + end; back, i = merge(short, raw, lg)
        assert i["new"] == 5 and back.startswith(short) and len(back.rstrip(b"\r\n").split(end)) == len(body), (lg, i)

    class Answer:  # drugi raz strona mówi 304, więc pliku nie pobieramy
        def __init__(self, code): self.status_code, self.content, self.headers = code, b"x", {"ETag": '"a"', "Last-Modified": "Wed"}
        def raise_for_status(self): pass
    asked = []; keep = r.requests.get
    try:
        r.requests.get = lambda url, timeout, headers: asked.append(headers) or Answer(304 if headers else 200)
        raw, mark = r.fetch("u", {}); assert raw == b"x" and r.fetch("u", mark) == (None, mark) and asked[1] == {"If-None-Match": '"a"', "If-Modified-Since": "Wed"}
    finally: r.requests.get = keep
    print("refresh_csv: OK")


if __name__ == "__main__":
    main()
