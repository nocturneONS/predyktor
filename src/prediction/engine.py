"""Inference engine for frozen ATP/WTA models using PREDYKTOR's own archive."""
from __future__ import annotations
import csv, math, pickle
from collections import defaultdict
from functools import lru_cache
from datetime import datetime
from pathlib import Path
from .feature_engineering import ROOT, parse_date
from .market_interpretation import interpret_match

NUMERIC = [
"h2h_matches_prior","a_h2h_wins_prior","b_h2h_wins_prior",
"a_matches_prior","a_win_rate_last5","a_surface_win_rate_last5","a_win_rate_last10","a_surface_win_rate_last10",
"a_level_matches_prior","a_level_win_rate_prior","a_elo_pre","a_surface_elo_pre","a_days_since_previous","a_matches_last7d","a_matches_last30d",
"b_matches_prior","b_win_rate_last5","b_surface_win_rate_last5","b_win_rate_last10","b_surface_win_rate_last10",
"b_level_matches_prior","b_level_win_rate_prior","b_elo_pre","b_surface_elo_pre","b_days_since_previous","b_matches_last7d","b_matches_last30d",
"elo_diff_a_minus_b","surface_elo_diff_a_minus_b","a_rank_pre","b_rank_pre","a_rank_points_pre","b_rank_points_pre",
"rank_diff_a_minus_b","rank_points_diff_a_minus_b"]
CATEGORICAL=["competition_level","surface","indoor","round","best_of"]

def _sigmoid(z):
    if z>=0:
        e=math.exp(-min(z,35)); return 1/(1+e)
    e=math.exp(max(z,-35)); return e/(1+e)

def transform(row, prep):
    x=[]
    for c in NUMERIC:
        try:
            v=float(row.get(c,""))
            if not math.isfinite(v): v=prep["median"][c]
        except (TypeError,ValueError): v=prep["median"][c]
        x.append((v-prep["mean"][c])/prep["std"][c])
    for c in CATEGORICAL:
        value=str(row.get(c) or "").strip(); choices=prep["categories"][c]
        x.extend(1.0 if value==v else 0.0 for v in choices)
        x.append(1.0 if not value or value not in choices else 0.0)
    return x

@lru_cache(maxsize=2)
def load_model(tour):
    path=ROOT/"models"/f"{tour.lower()}_model.pkl"
    with path.open("rb") as f: artifact=pickle.load(f)
    if artifact.get("tour")!=tour: raise ValueError(f"Wrong model in {path}")
    if len(artifact["model"]["weights"])!=len(artifact["preprocessor"]["feature_names"]):
        raise ValueError(f"Corrupt or incompatible model artifact: {path}")
    return artifact

class History:
    def __init__(self):
        self.matches=defaultdict(list); self.elo=defaultdict(lambda:1500.0)
        self.surface_elo=defaultdict(lambda:1500.0); self.h2h=defaultdict(lambda:[0,0,0])
        self.ranks={}

    def replay(self,tour,cutoff):
        path=ROOT/"training"/f"{tour.lower()}_training.csv"
        if not path.exists():
            raise FileNotFoundError(f"{path} missing. Run: python scripts/build_training_datasets.py")
        rows=[]
        with path.open(encoding="utf-8-sig",newline="") as f:
            for row in csv.DictReader(f):
                day=parse_date(row.get("tourney_date"))
                if day and day<cutoff:
                    a=str(row.get("player_a_id") or "").strip(); b=str(row.get("player_b_id") or "").strip()
                    try: y=int(row.get("target_a_win"))
                    except (TypeError,ValueError): continue
                    if a and b and a!=b and y in (0,1): rows.append((day,row,a,b,y))
        rows.sort(key=lambda z:z[0])
        i=0
        while i<len(rows):
            day=rows[i][0]; batch=[]
            while i<len(rows) and rows[i][0]==day: batch.append(rows[i]); i+=1
            elo_delta=defaultdict(float); se_delta=defaultdict(float)
            for _,r,a,b,y in batch:
                surf=str(r.get("surface") or "")
                delta=32*(y-1/(1+10**((self.elo[b]-self.elo[a])/400)))
                elo_delta[a]+=delta; elo_delta[b]-=delta
                if surf:
                    sd=32*(y-1/(1+10**((self.surface_elo[(b,surf)]-self.surface_elo[(a,surf)])/400)))
                    se_delta[(a,surf)]+=sd; se_delta[(b,surf)]-=sd
            for p,v in elo_delta.items(): self.elo[p]+=v
            for p,v in se_delta.items(): self.surface_elo[p]+=v
            for _,r,a,b,y in batch:
                surf=str(r.get("surface") or ""); level=str(r.get("competition_level") or "")
                self.matches[a].append((day,y,surf,level)); self.matches[b].append((day,1-y,surf,level))
                pair=tuple(sorted((a,b))); h=self.h2h[pair]; h[0]+=1; h[1 if y else 2]+=1
                for pid,rank,pts in ((a,r.get("a_rank_pre"),r.get("a_rank_points_pre")),(b,r.get("b_rank_pre"),r.get("b_rank_points_pre"))):
                    old_rank,old_pts=self.ranks.get(pid,(None,None))
                    if rank not in (None,""): old_rank=rank
                    if pts not in (None,""): old_pts=pts
                    if old_rank is not None or old_pts is not None: self.ranks[pid]=(old_rank,old_pts)

    def features(self,a,b,surface,level,day,round_name="",best_of=3,indoor=""):
        x={}; pair=self.h2h[tuple(sorted((a,b)))]
        x.update(h2h_matches_prior=pair[0],a_h2h_wins_prior=pair[1] if a<b else pair[2],b_h2h_wins_prior=pair[2] if a<b else pair[1])
        for pid,side in ((a,"a"),(b,"b")):
            h=self.matches[pid]; x[f"{side}_matches_prior"]=len(h)
            for n in (5,10):
                z=h[-n:]; x[f"{side}_win_rate_last{n}"]=sum(t[1] for t in z)/len(z) if z else None
                z=[t for t in h if surface and t[2]==surface][-n:]
                x[f"{side}_surface_win_rate_last{n}"]=sum(t[1] for t in z)/len(z) if z else None
            z=[t for t in h if t[3]==level]
            x[f"{side}_level_matches_prior"]=len(z); x[f"{side}_level_win_rate_prior"]=sum(t[1] for t in z)/len(z) if z else None
            x[f"{side}_elo_pre"]=self.elo[pid]; x[f"{side}_surface_elo_pre"]=self.surface_elo[(pid,surface)] if surface else None
            x[f"{side}_days_since_previous"]=(day-h[-1][0]).days if h and day>=h[-1][0] else None
            for n in (7,30): x[f"{side}_matches_last{n}d"]=sum(0<(day-t[0]).days<=n for t in h)
            rank,pts=self.ranks.get(pid,(None,None)); x[f"{side}_rank_pre"]=rank; x[f"{side}_rank_points_pre"]=pts
        x["elo_diff_a_minus_b"]=x["a_elo_pre"]-x["b_elo_pre"]
        x["surface_elo_diff_a_minus_b"]=x["a_surface_elo_pre"]-x["b_surface_elo_pre"] if surface else None
        for left,right,out in (("a_rank_pre","b_rank_pre","rank_diff_a_minus_b"),("a_rank_points_pre","b_rank_points_pre","rank_points_diff_a_minus_b")):
            try: x[out]=float(x[left])-float(x[right]) if x[left] not in (None,"") and x[right] not in (None,"") else None
            except (TypeError,ValueError): x[out]=None
        x.update(competition_level=level,surface=surface or "",indoor=indoor or "",round=round_name or "",best_of=str(best_of or 3))
        return x


@lru_cache(maxsize=4)
def _history_for(tour: str, day):
    """Reuse the chronological history snapshot for events sharing the same match date."""
    history = History()
    history.replay(tour, day)
    return history


def market_probabilities(odds_a,odds_b):
    oa,ob=float(odds_a),float(odds_b)
    if oa<=1 or ob<=1: raise ValueError("Decimal odds must be greater than 1.0")
    pa,pb=1/oa,1/ob; total=pa+pb
    return pa/total,pb/total

def predict_match(*,tour,player_a_id,player_b_id,player_a,player_b,surface,level,match_date,odds_a=None,odds_b=None,round_name="",best_of=3,indoor=""):
    tour=tour.upper()
    if tour not in ("ATP","WTA"): raise ValueError("tour must be ATP or WTA")
    if str(player_a_id)==str(player_b_id): raise ValueError("Players must have different IDs")
    day=datetime.strptime(str(match_date)[:10],"%Y-%m-%d").date()
    # Training always labels the alphabetically/numerically sorted ID as side A.
    if str(player_a_id)>str(player_b_id):
        player_a_id,player_b_id=player_b_id,player_a_id
        player_a,player_b=player_b,player_a
        odds_a,odds_b=odds_b,odds_a
    a,b=str(player_a_id),str(player_b_id)
    history=_history_for(tour,day)
    features=history.features(a,b,surface,level,day,round_name,best_of,indoor)
    artifact=load_model(tour); vector=transform(features,artifact["preprocessor"])
    model=artifact["model"]; p_a=_sigmoid(model["bias"]+sum(w*v for w,v in zip(model["weights"],vector)))
    result={"tour":tour,"player_a":player_a,"player_b":player_b,"player_a_id":a,"player_b_id":b,
            "match_date":day.isoformat(),"surface":surface,"competition_level":level,
            "model_probability_a":p_a,"model_probability_b":1-p_a,"features":features,
            "history_matches_a":features["a_matches_prior"],"history_matches_b":features["b_matches_prior"]}
    if odds_a is not None and odds_b is not None:
        market_a,market_b=market_probabilities(odds_a,odds_b)
        result["odds_a"]=float(odds_a); result["odds_b"]=float(odds_b)
        result["market_probability_a"]=market_a; result["market_probability_b"]=market_b
        result["edge_a"]=p_a-market_a; result["edge_b"]=(1-p_a)-market_b
        result["market_analysis"]=interpret_match(player_a=player_a,player_b=player_b,
            model_p_a=p_a,model_p_b=1-p_a,market_p_a=market_a,market_p_b=market_b,
            odds_a=odds_a,odds_b=odds_b)
    return result
