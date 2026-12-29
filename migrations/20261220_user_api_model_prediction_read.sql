-- OwlTips: predykcja modelu przy typie (także dodanym ręcznie) w GET /tips.
-- User API czyta tylko kolumny potrzebne do wyświetlenia prawdopodobieństw, bez cech i kursów modelu.
GRANT SELECT (event_id, model_family, model_version, probability_a, probability_b, predicted_at)
  ON public.ml_v2_predictions TO predyktor_user_api;
