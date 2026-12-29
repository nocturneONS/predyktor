DROP FUNCTION IF EXISTS app_private.settle_model_trials();
DROP TABLE IF EXISTS app_private.model_trials, app_private.model_switches, public.f1_predictions, public.cs2_predictions;
DELETE FROM public.us_predictions WHERE sport = 'nfl';
ALTER TABLE public.us_predictions DROP CONSTRAINT us_predictions_sport_check, DROP CONSTRAINT us_predictions_home_check, DROP CONSTRAINT us_predictions_away_check;
ALTER TABLE public.us_predictions ADD CONSTRAINT us_predictions_sport_check CHECK (sport IN ('nba','nhl')), ADD CONSTRAINT us_predictions_home_check CHECK (home ~ '^[A-Z]{3}$'), ADD CONSTRAINT us_predictions_away_check CHECK (away ~ '^[A-Z]{3}$' AND away <> home);
