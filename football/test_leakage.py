"""Cechy meczu nie mogą zależeć od jego wyniku ani od późniejszych meczów, a kursy nie mogą być cechą."""
import numpy as np

from football.data import features, load


def main():
    d = load(); cut = len(d) - 1500
    a, _, _ = features(d)
    e = d.copy(); rng = np.random.default_rng(0)
    for c in ("HG", "AG", "HS", "AS", "HST", "AST"):
        e.loc[cut:, c] = rng.integers(0, 9, len(e) - cut)
    b, _, _ = features(e)
    np.testing.assert_allclose(a.iloc[:cut].values, b.iloc[:cut].values, equal_nan=True)
    first = d.loc[cut, "date"]  # pierwszy zmieniony mecz: cechy znane przed nim bez zmian
    np.testing.assert_allclose(a.iloc[cut].values, b.iloc[cut].values, equal_nan=True)
    same = (d["date"] == first) & (d.index >= cut)  # także pozostałe mecze tego samego dnia
    np.testing.assert_allclose(a[same].values, b[same].values, equal_nan=True)
    assert not [c for c in a if c.startswith(("Avg", "Max", "B365"))], first
    print("leakage: OK")


if __name__ == "__main__":
    main()
