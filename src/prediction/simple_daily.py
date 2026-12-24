"""Prognozy prostego modelu tenisa na nadchodzące mecze. Tryb próbny: czyta je tylko panel admina.

Uruchamiane w pipeline zaraz po głównych prognozach (python -m src.prediction.simple_daily), na tych samych meczach
i z tą samą kolejnością zawodników A/B co tabela predictions. Wynik i kursy są już przy tamtym wierszu.
Prognoza odświeża się tylko do rozpoczęcia meczu.
"""
from __future__ import annotations

import json
import os
from pathlib import Path

from src.prediction.simple_elo import probability, replay

ROOT = Path(__file__).resolve().parents[2]
MODEL_FILE = ROOT / "models" / "simple_elo.json"
MAX_DAYS = 14
# Godzina z tennis_events: mecz mógł zostać przełożony po zapisaniu głównej prognozy.
UPCOMING = """SELECT p.id, p.provider_match_id AS event_id, p.tour, p.competition_level, p.player_a_id, p.player_b_id, p.surface,
  p.features->>'a_rank_pre' AS rank_a, p.features->>'b_rank_pre' AS rank_b
  FROM public.predictions p JOIN public.tennis_events e ON e.id::text = p.provider_match_id
  WHERE p.provider = 'tennis_events' AND p.status = 'pending' AND e.scheduled_at > now()"""
SAVE = """INSERT INTO public.tennis_simple_predictions AS s (prediction_id, model, p_a, surface)
  SELECT p.id, %(model)s, %(p_a)s, %(surface)s FROM public.predictions p JOIN public.tennis_events e ON e.id::text = p.provider_match_id
  WHERE p.id = %(id)s AND e.scheduled_at > now()
  ON CONFLICT (prediction_id, model) DO UPDATE SET p_a = excluded.p_a, surface = excluded.surface, predicted_at = now()"""


def level_weights(weights: dict[str, list[float]], tour: str, level: str) -> list[float]:
    return weights.get(level) or weights["WTA_TOUR" if tour == "WTA" else "ATP_TOUR"]


def predict_rows(rows: list[dict], surfaces: dict[str, str | None], ratings: dict, weights: dict) -> list[dict]:
    """ratings: {"ATP": Ratings, "WTA": Ratings}. Challengery korzystają z ocen ATP."""
    output = []
    for r in rows:
        a, b = str(r["player_a_id"] or ""), str(r["player_b_id"] or "")
        if not a or not b or a == b:
            continue
        surface = r["surface"] or surfaces.get(str(r["event_id"]))
        x = ratings["WTA" if r["tour"] == "WTA" else "ATP"].features(a, b, surface, r["rank_a"], r["rank_b"])
        output.append({"id": r["id"], "surface": surface,
                       "p_a": round(probability(level_weights(weights, r["tour"], r["competition_level"]), x), 5)})
    return output


def main() -> None:
    import psycopg
    from psycopg.rows import dict_row
    # Nawierzchnia z tych samych sprawdzonych reguł co ML v2 (kalendarz z kontrolą tygodnia i miasta).
    from src.prediction_v2.inference import EVENTS_SQL, _surface

    dsn = os.environ["NEON_DATABASE_URL"]
    with psycopg.connect(dsn, row_factory=dict_row, connect_timeout=30) as conn:
        if not conn.execute("SELECT to_regclass('public.tennis_simple_predictions') IS NOT NULL AS ready").fetchone()["ready"]:
            print("::notice::Brak tabeli tennis_simple_predictions: prosty model pominięty.")
            return
        rows = conn.execute(UPCOMING).fetchall()
        events = conn.execute(EVENTS_SQL, (MAX_DAYS,)).fetchall() if rows else []
    if not rows:
        print("prosty model tenisa: brak nadchodzących meczów")
        return
    artifact = json.loads(MODEL_FILE.read_text(encoding="utf-8"))
    ratings = {tour: replay(ROOT / "training" / f"{tour.lower()}_training.csv")[0] for tour in ("ATP", "WTA")}
    saves = predict_rows(rows, {str(e["event_id"]): _surface(dict(e)) for e in events}, ratings, artifact["weights"])
    with psycopg.connect(dsn, connect_timeout=30) as conn, conn.cursor() as cur:
        cur.executemany(SAVE, [{**s, "model": artifact["model"]} for s in saves])
    # Repozytorium jest publiczne: w logach same liczby.
    print(f"{artifact['model']}: mecze {len(rows)}, prognozy {len(saves)}, z nawierzchnią {sum(bool(s['surface']) for s in saves)}")


if __name__ == "__main__":
    main()
