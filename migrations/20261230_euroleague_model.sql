-- Model Euroligi (właściciel, 29.12.2026, 22:57): predykcje w us_predictions, włącznik i próba na żywo jak w pozostałych silnikach. Same szersze listy dyscyplin, bez zmiany danych.
ALTER TABLE public.us_predictions DROP CONSTRAINT IF EXISTS us_predictions_sport_check;
ALTER TABLE public.us_predictions ADD CONSTRAINT us_predictions_sport_check CHECK (sport IN ('nba','nhl','nfl','euroleague'));
ALTER TABLE app_private.model_switches DROP CONSTRAINT IF EXISTS model_switches_sport_check;
ALTER TABLE app_private.model_switches ADD CONSTRAINT model_switches_sport_check CHECK (sport IN ('nhl','nfl','cs2','f1','euroleague'));
ALTER TABLE app_private.model_trials DROP CONSTRAINT IF EXISTS model_trials_sport_check;
ALTER TABLE app_private.model_trials ADD CONSTRAINT model_trials_sport_check CHECK (sport IN ('nhl','nfl','cs2','f1','euroleague'));
