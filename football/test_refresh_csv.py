from football.refresh_csv import FILES, ROOT, check

HEAD = "Div,Date,Time,HomeTeam,AwayTeam,FTHG,FTAG,FTR,HS,AS,HST,AST\n"
A = "E0,25/10/2026,15:00,Arsenal,Leeds,2,1,H,10,5,6,2\n"
B = "E0,01/11/2026,15:00,Leeds,Hull,0,0,D,9,9,1,1\n"


def main():
    old = (HEAD + A).encode()
    assert check("E0", old, (HEAD + A + B).encode()) is None
    assert "brakuje" in check("E0", old, (HEAD + B).encode())
    assert "brakuje" in check("E0", old, (HEAD + A.replace("2,1,H", "2,2,D")).encode())
    assert check("E1", old, (HEAD + A).encode()) == "inna liga"
    assert check("E0", old, b"<html>blad</html>") == "brak wymaganych kolumn"
    for league, folder in FILES.items():   # prawdziwe pliki przechodzą własną kontrolę
        raw = (ROOT / folder / "2026_2027.csv").read_bytes()
        assert check(league, raw, raw) is None, league
    print("refresh_csv: OK")


if __name__ == "__main__":
    main()
