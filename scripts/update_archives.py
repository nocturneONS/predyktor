#!/usr/bin/env python3
"""Safely refresh the current TennisMyLife season CSVs; keep last good files."""
from __future__ import annotations
import csv, io, os, sys, tempfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError

ROOT = Path(__file__).resolve().parents[1]
YEAR = datetime.now(timezone.utc).year
REQUIRED = {"tourney_date","tourney_name","winner_id","winner_name","loser_id","loser_name","score"}
SOURCES = [
    ("ATP",f"https://stats.tennismylife.org/data/{YEAR}.csv",ROOT/"archiwum"/"ATP"/f"{YEAR}.csv"),
    ("Challenger",f"https://stats.tennismylife.org/data/{YEAR}_challenger.csv",ROOT/"archiwum"/"Challanger"/f"{YEAR}.csv"),
    ("ATP Quali",f"https://stats.tennismylife.org/data/atp_quali/{YEAR}_atp_quali.csv",ROOT/"archiwum"/"Qualify"/f"{YEAR}.csv"),
    ("WTA",f"https://stats.tennismylife.org/data/{YEAR}_wta.csv",ROOT/"archiwum"/"WTA"/f"{YEAR}.csv"),
]
def fetch(url):
    req=Request(url,headers={"User-Agent":"PREDYKTOR archive refresh/1.0","Accept":"text/csv,*/*"})
    with urlopen(req,timeout=90) as response: data=response.read()
    text=data.decode("utf-8-sig")
    reader=csv.DictReader(io.StringIO(text))
    missing=REQUIRED-set(reader.fieldnames or [])
    if missing: raise ValueError("Missing columns: "+", ".join(sorted(missing)))
    rows=list(reader)
    usable=sum(bool(r.get("winner_id") and r.get("loser_id")) for r in rows)
    if not usable: raise ValueError("No usable match rows")
    return data,usable
def atomic_write(path,data):
    path.parent.mkdir(parents=True,exist_ok=True)
    fd,tmp=tempfile.mkstemp(dir=path.parent,prefix=path.name+".",suffix=".tmp")
    try:
        with os.fdopen(fd,"wb") as f: f.write(data); f.flush(); os.fsync(f.fileno())
        os.replace(tmp,path)
    finally:
        if os.path.exists(tmp): os.unlink(tmp)
def main():
    errors=[]
    for name,url,path in SOURCES:
        try:
            data,count=fetch(url)
            if not path.exists() or path.read_bytes()!=data: atomic_write(path,data); status="updated"
            else: status="unchanged"
            print(f"[OK] {name}: {count} rows, {status}")
        except (HTTPError,URLError,TimeoutError,OSError,UnicodeError,ValueError) as exc:
            if path.exists() and path.stat().st_size:
                print(f"[WARN] {name}: {exc}; keeping previous archive",file=sys.stderr)
            else:
                print(f"[ERROR] {name}: {exc}; no valid fallback",file=sys.stderr)
                return 1
    return 0
if __name__=="__main__": raise SystemExit(main())
