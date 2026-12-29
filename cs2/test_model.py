"""Uruchom: python -m cs2.test_model (bez sieci i bazy: wymyślone mecze)."""
import numpy as np

from cs2.model import DAY, exam, frame, predict, ratings

rng = np.random.default_rng(5); power = np.linspace(1.5, -1.5, 16); rows, ts = [], 1.7e9
for i in range(5000):
    ts += DAY / 8; h, a = rng.choice(16, 2, replace=False); bo = int(rng.choice([1, 3, 3])); p = 1 / (1 + np.exp(power[a] - power[h])); need = bo // 2 + 1; s = [0, 0]
    while max(s) < need: s[int(rng.random() > p)] += 1
    rows.append((i + 1, ts, bo, int(h), int(a), s[0], s[1], int(s[0] > s[1]), "c"))
soon = [(9001, ts + DAY, 3, 0, 15, -1, -1, None, "c"), (9002, ts + DAY, 3, 15, 0, -1, -1, None, "c"), (9003, ts + DAY, 3, 77, 0, -1, -1, None, "c"), (9004, ts + DAY, 2, 1, 2, -1, -1, None, "c")]
p = {r["match_id"]: r["p_home"] for r in predict(rows, soon, ts + 1)}
assert set(p) == {9001, 9002}, p            # nieznana drużyna i mecz na dwie mapy: bez predykcji
assert p[9001] > .85 and abs(p[9001] + p[9002] - 1) < 1e-3  # kolejność drużyn nie zmienia szansy
a, b = ratings(frame(rows)), ratings(frame([*rows, *soon])); assert np.allclose(a["diff"], b["diff"][:len(a)])
e = exam(rows, since="2024-10-01"); assert e["all"]["logloss"] < .62 and e["all"]["n"] > 1500, e["all"]
assert all(abs(c["said"] - c["happened"]) < .08 for c in e["calibration"] if c["n"] > 150), e["calibration"]
print("ok: model Counter-Strike")
