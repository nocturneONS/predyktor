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
for f, s in ((.12, .03), (.06, .02), (.06, .012), (.12, .012), (.03, .02)): h.FAST, h.SLOW = f, s; run(f"{f}/{s}")
h.FAST, h.SLOW = .12, .03; run("pełny", True)
