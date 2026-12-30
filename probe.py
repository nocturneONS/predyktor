import sys, json, numpy as np, pandas as pd
from pathlib import Path
from hockey import players as h
t = h.load(Path(sys.argv[1])); print("mecze", t.game_id.nunique(), "wiersze", len(t), t.day.max(), "drużyny", t[t.season == t.season.max()].team.nunique(), "średnie", t[list(h.STATS)].mean().round(3).to_dict())
def run(tag, full=False, years=(2021, 2022, 2023)):
    for stat in h.STATS:
        d = h.build(t, stat); d = d[d.season >= h.FIRST]; R = []
        for y in years:
            m = h.Player(d[d.season < y], stat); q = d[(d.season == y) & h.usable(d, stat)].copy(); q["mu"] = m.mean(q); q["avg"] = np.maximum(q.slow, .02); q["line"] = np.floor(q.avg) + .5; q["p"] = m.over(q.mu, q.line); q["b"] = np.clip(h.poisson.sf(np.floor(q.line), q.avg), .001, .999); q["o"] = (q.y > q.line).astype(float); R.append(q)
        r = pd.concat(R); ll = lambda p: float(-np.where(r.o == 1, np.log(p), np.log(1 - p)).mean()); print(tag, stat, len(r), "ll %.4f avg %.4f | said %.3f was %.3f | mu %.3f y %.3f extra %.3f" % (ll(r.p), ll(r.b), r.p.mean(), r.o.mean(), r.mu.mean(), r.y.mean(), m.extra))
        if full:
            r["trend"] = r.fast / r.slow.clip(.02)
            for c in ("p", "mu", "trend", "toi", "opp", "n"):
                print("  ", c, " ".join("%.3f/%.3f" % (x.p.mean(), x.o.mean()) for _, x in r.groupby(pd.qcut(r[c], 6, duplicates="drop"), observed=True)))
            if stat == "shots":
                for k in (1.5, 2.5, 3.5): p = m.over(r.mu, k); print("   linia", k, "%.3f/%.3f" % (p.mean(), (r.y > k).mean()), " ".join("%.3f/%.3f" % (p[j].mean(), (r.y > k)[j].mean()) for j in [pd.qcut(r.mu, 5, labels=False) == i for i in range(5)]))
h.main(Path(sys.argv[1]), "exam"); f = [h.Player.saved(k) for k in h.STATS]
# czy dwa ostatnie sezony wystarczą do rozgrzania średnich
for stat, m in zip(h.STATS, f):
    a = h.build(t, stat); b = h.build(t[t.season >= 2025], stat); x = a[a.season == 2026].merge(b[b.season == 2026], on=["game_id", "player_id"], suffixes=("", "_b")); x = x[(x.n_b >= 10)]; u = m.mean(x); w = m.mean(x[[c + "_b" for c in h.FEATURES]].set_axis(h.FEATURES, axis=1)); print("rozgrzewka", stat, "średnia różnica %.3f, największa %.3f, przy średniej %.3f" % (abs(u - w).mean(), abs(u - w).max(), u.mean()))

r = json.loads(h.REPORT.read_text())["stats"]
for k, v in r.items():
    for part in ("tuning", "exam"): print("WYNIK", k, part, v[part]["error"], v[part]["logloss"], v[part]["average_only"], "powyżej", v[part]["over"], [(c["said"], c["happened"], c["n"]) for c in v[part]["calibration"]])
print("REPORT64"); print(json.dumps(r))
