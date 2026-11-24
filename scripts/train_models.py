"""Train ATP/WTA logistic models on all generated history; no test split or test metrics."""
import csv, math, pickle, random, sys
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from src.prediction.engine import NUMERIC, CATEGORICAL, transform
DATA={"ATP":ROOT/"training/atp_training.csv","WTA":ROOT/"training/wta_training.csv"}
OUT=ROOT/"models"; SEED=20261102; EPOCHS=18; LR=.025; L2=.0005

def read_rows(path):
    with path.open(encoding="utf-8-sig",newline="") as f: rows=list(csv.DictReader(f))
    if not rows: raise ValueError(f"No training rows in {path}")
    labels={r.get("target_a_win") for r in rows}
    if not labels.issubset({"0","1"}) or labels!={"0","1"}: raise ValueError(f"Both target classes are required: {path}")
    return rows

def fit_preprocessor(rows):
    med={}; means={}; stds={}; cats={}
    for c in NUMERIC:
        vals=[]
        for r in rows:
            try:
                v=float(r.get(c,""))
                if math.isfinite(v): vals.append(v)
            except (TypeError,ValueError): pass
        vals.sort(); med[c]=vals[len(vals)//2] if vals else 0.0
        filled=[]
        for r in rows:
            try:
                v=float(r.get(c,"")); filled.append(v if math.isfinite(v) else med[c])
            except (TypeError,ValueError): filled.append(med[c])
        means[c]=sum(filled)/len(filled)
        stds[c]=math.sqrt(sum((v-means[c])**2 for v in filled)/len(filled)) or 1.0
    for c in CATEGORICAL: cats[c]=sorted({str(r.get(c) or "").strip() for r in rows if str(r.get(c) or "").strip()})
    names=list(NUMERIC)
    for c in CATEGORICAL:
        names.extend(f"{c}={v}" for v in cats[c]); names.append(f"{c}=__MISSING_OR_UNKNOWN__")
    return {"median":med,"mean":means,"std":stds,"categories":cats,"feature_names":names}

def sigmoid(z):
    if z>=0:
        e=math.exp(-min(z,35)); return 1/(1+e)
    e=math.exp(max(z,-35)); return e/(1+e)

def main():
    OUT.mkdir(exist_ok=True)
    for tour,path in DATA.items():
        rows=read_rows(path); prep=fit_preprocessor(rows)
        xs=[transform(r,prep) for r in rows]; ys=[int(r["target_a_win"]) for r in rows]
        weights=[0.0]*len(prep["feature_names"]); bias=0.0; rng=random.Random(SEED)
        for epoch in range(EPOCHS):
            order=list(range(len(ys))); rng.shuffle(order); rate=LR/(1+epoch*.06)
            for i in order:
                pred=sigmoid(bias+sum(w*x for w,x in zip(weights,xs[i]))); err=pred-ys[i]
                bias-=rate*err
                for j,v in enumerate(xs[i]): weights[j]-=rate*(err*v+L2*weights[j])
        artifact={"tour":tour,"model":{"weights":weights,"bias":bias},"preprocessor":prep,
                  "target":"target_a_win; 1=A wins, 0=B wins",
                  "training_config":{"seed":SEED,"epochs":EPOCHS,"learning_rate":LR,"l2":L2,"rows":len(rows)}}
        with (OUT/f"{tour.lower()}_model.pkl").open("wb") as f: pickle.dump(artifact,f,protocol=pickle.HIGHEST_PROTOCOL)
        print(f"{tour}: trained on {len(rows):,} rows -> models/{tour.lower()}_model.pkl")

if __name__=="__main__": main()
