DELETE FROM public.us_predictions WHERE sport = 'euroleague';
DELETE FROM app_private.model_switches WHERE sport = 'euroleague';
DELETE FROM app_private.model_trials WHERE sport = 'euroleague';
ALTER TABLE public.us_predictions DROP CONSTRAINT us_predictions_sport_check;
ALTER TABLE public.us_predictions ADD CONSTRAINT us_predictions_sport_check CHECK (sport IN ('nba','nhl','nfl'));
ALTER TABLE app_private.model_switches DROP CONSTRAINT model_switches_sport_check;
ALTER TABLE app_private.model_switches ADD CONSTRAINT model_switches_sport_check CHECK (sport IN ('nhl','nfl','cs2','f1'));
ALTER TABLE app_private.model_trials DROP CONSTRAINT model_trials_sport_check;
ALTER TABLE app_private.model_trials ADD CONSTRAINT model_trials_sport_check CHECK (sport IN ('nhl','nfl','cs2','f1'));
