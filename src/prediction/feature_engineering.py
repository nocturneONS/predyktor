"""Leakage-aware feature generation for the PREDYKTOR archive layout.

Reads only the user's existing CSV archives; it never downloads or copies match archives.
"""
from __future__ import annotations
import csv, json
from collections import defaultdict
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ARCHIVE = ROOT / "archiwum"
OUT = ROOT / "training"
ELO_START, ELO_K = 1500.0, 32.0
LEVELS = {
    "ATP": [("ATP", "ATP_TOUR")],
    "WTA": [("WTA", "WTA_TOUR")],
}
if (ARCHIVE / "Challanger").exists():
    LEVELS["ATP"].append(("Challanger", "ATP_CHALLENGER"))
if (ARCHIVE / "Qualify").exists():
    LEVELS["ATP"].append(("Qualify", "ATP_QUALIFYING"))
LEVEL_PRIORITY = {"ATP_TOUR": 0, "WTA_TOUR": 0, "ATP_QUALIFYING": 1, "ATP_CHALLENGER": 2, "WTA_CHALLENGER": 1}

def parse_date(value):
    value = str(value or "").strip()
    for fmt in ("%Y%m%d", "%Y-%m-%d", "%Y/%m/%d"):
        try: return datetime.strptime(value[:10], fmt).date()
        except ValueError: pass
    return None

def load_archive(tour):
    rows=[]
    for folder, level in LEVELS[tour]:
        for path in sorted((ARCHIVE/folder).glob("*.csv")):
            with path.open(encoding="utf-8-sig", newline="") as f:
                for row_no, raw in enumerate(csv.DictReader(f), start=2):
                    winner=str(raw.get("winner_id") or "").strip()
                    loser=str(raw.get("loser_id") or "").strip()
                    day=parse_date(raw.get("tourney_date") or raw.get("match_date"))
                    if not day or not winner or not loser or winner == loser: continue
                    row=dict(raw)
                    row.update(_day=day, competition_level=level,
                               source_file=path.relative_to(ROOT).as_posix(),
                               source_row=str(row_no))
                    rows.append(row)
    return rows

def deduplicate(rows):
    groups=defaultdict(list); undated=[]
    for row in rows:
        day=row.get("_day")
        if not day: undated.append(row); continue
        pair=tuple(sorted((str(row.get("winner_id") or ""),str(row.get("loser_id") or ""))))
        score=" ".join(str(row.get("score") or "").lower().split())
        groups[(day,pair,score)].append(row)
    output=[]; removed=0
    for items in groups.values():
        sources={x["source_file"] for x in items}
        if len(items)>1 and len(sources)>1:
            items.sort(key=lambda r:(LEVEL_PRIORITY.get(r["competition_level"],99),r["source_file"],int(r["source_row"])))
            output.append(items[0]); removed += len(items)-1
        else: output.extend(items)
    output.extend(undated)
    return output,removed

def build(tour):
    source=load_archive(tour)
    matches,removed=deduplicate(source)
    dated=defaultdict(list)
    for row in matches:
        if row.get("_day"): dated[row["_day"]].append(row)
    history=defaultdict(list); elo=defaultdict(lambda:ELO_START); surface_elo=defaultdict(lambda:ELO_START)
    h2h=defaultdict(lambda:[0,0,0]); features={}
    for day in sorted(dated):
        batch=sorted(dated[day],key=lambda r:(r["source_file"],int(r["source_row"])))
        pending=[]; elo_delta=defaultdict(float); surface_delta=defaultdict(float)
        for m in batch:
            winner=str(m.get("winner_id") or "").strip(); loser=str(m.get("loser_id") or "").strip()
            if not winner or not loser or winner==loser: continue
            a,b=sorted((winner,loser)); y=int(winner==a)
            surface=str(m.get("surface") or "").strip(); level=m["competition_level"]
            pair=h2h[(a,b)]
            x={"player_a_id":a,"player_b_id":b,"target_a_win":y,
               "h2h_matches_prior":pair[0],"a_h2h_wins_prior":pair[1],"b_h2h_wins_prior":pair[2],
               "tourney_date":m["_day"].strftime("%Y%m%d"),"match_date":m.get("match_date") or "",
               "competition_level":level,"surface":surface or None,"indoor":m.get("indoor") or None,
               "round":m.get("round") or None,"best_of":m.get("best_of") or None,
               "tourney_id":m.get("tourney_id"),"tourney_name":m.get("tourney_name"),
               "source_file":m["source_file"],"source_row":m["source_row"]}
            for pid,side in ((a,"a"),(b,"b")):
                old=history[pid]
                x[f"{side}_matches_prior"]=len(old)
                for n in (5,10):
                    recent=old[-n:]
                    x[f"{side}_win_rate_last{n}"]=sum(z["win"] for z in recent)/len(recent) if recent else None
                    sr=[z for z in old if surface and z["surface"]==surface][-n:]
                    x[f"{side}_surface_win_rate_last{n}"]=sum(z["win"] for z in sr)/len(sr) if sr else None
                level_hist=[z for z in old if z["level"]==level]
                x[f"{side}_level_matches_prior"]=len(level_hist)
                x[f"{side}_level_win_rate_prior"]=sum(z["win"] for z in level_hist)/len(level_hist) if level_hist else None
                x[f"{side}_elo_pre"]=elo[pid]
                x[f"{side}_surface_elo_pre"]=surface_elo[(pid,surface)] if surface else None
                x[f"{side}_days_since_previous"]=(day-old[-1]["day"]).days if old and day>=old[-1]["day"] else None
                for n in (7,30): x[f"{side}_matches_last{n}d"]=sum(0<=(day-z["day"]).days<=n for z in old)
            x["elo_diff_a_minus_b"]=x["a_elo_pre"]-x["b_elo_pre"]
            x["surface_elo_diff_a_minus_b"]=x["a_surface_elo_pre"]-x["b_surface_elo_pre"] if surface else None
            x["a_rank_pre"]=m.get("winner_rank") if winner==a else m.get("loser_rank")
            x["b_rank_pre"]=m.get("winner_rank") if winner==b else m.get("loser_rank")
            x["a_rank_points_pre"]=m.get("winner_rank_points") if winner==a else m.get("loser_rank_points")
            x["b_rank_points_pre"]=m.get("winner_rank_points") if winner==b else m.get("loser_rank_points")
            for left,right,out in (("a_rank_pre","b_rank_pre","rank_diff_a_minus_b"),("a_rank_points_pre","b_rank_points_pre","rank_points_diff_a_minus_b")):
                try: x[out]=float(x[left])-float(x[right]) if x[left] not in (None,"") and x[right] not in (None,"") else None
                except (TypeError,ValueError): x[out]=None
            features[(m["source_file"],m["source_row"])]=x
            pending.append((m,a,b,y,surface,level))
        # Matches played on the same date all use pre-date ratings.
        for m,a,b,y,surface,level in pending:
            expected=1/(1+10**((elo[b]-elo[a])/400)); change=ELO_K*(y-expected)
            elo_delta[a]+=change; elo_delta[b]-=change
            if surface:
                expected_s=1/(1+10**((surface_elo[(b,surface)]-surface_elo[(a,surface)])/400))
                change_s=ELO_K*(y-expected_s)
                surface_delta[(a,surface)]+=change_s; surface_delta[(b,surface)]-=change_s
        for pid,delta in elo_delta.items(): elo[pid]+=delta
        for key,delta in surface_delta.items(): surface_elo[key]+=delta
        for m,a,b,y,surface,level in pending:
            history[a].append({"day":day,"win":y,"surface":surface,"level":level})
            history[b].append({"day":day,"win":1-y,"surface":surface,"level":level})
            pair=h2h[(a,b)]; pair[0]+=1; pair[1 if y else 2]+=1
    output=[features[(m["source_file"],m["source_row"])] for m in matches if (m["source_file"],m["source_row"]) in features]
    if not output: raise RuntimeError(f"No dated, valid matches found for {tour}. Check archive CSV headers and contents.")
    columns=list(dict.fromkeys(k for row in output for k in row))
    OUT.mkdir(exist_ok=True)
    dest=OUT/f"{tour.lower()}_training.csv"
    with dest.open("w",encoding="utf-8",newline="") as f:
        writer=csv.DictWriter(f,fieldnames=columns,lineterminator="\n"); writer.writeheader(); writer.writerows(output)
    return {"tour":tour,"source_rows":len(source),"training_rows":len(output),"cross_archive_duplicates_removed":removed,"output":str(dest)}

def main():
    reports={}
    for tour in ("ATP","WTA"): reports[tour]=build(tour)
    print(json.dumps(reports,ensure_ascii=False,indent=2))

if __name__=="__main__": main()
