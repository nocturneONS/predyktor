-- Cofnięcie 20261231_models_more.sql. Funkcje sport_tip_outcome, settle_model_trials i settle_rule_proposals przywraca ponowne uruchomienie 20261230_euroleague.sql, 20261230_euroleague_model.sql (albo 20261230_models.sql) i 20261231_tip_editor.sql.
DROP TABLE IF EXISTS public.nfl_player_lines, public.nhl_player_lines, public.player_predictions, public.player_form;
DELETE FROM public.team_form WHERE sport IN ('nfl','euroleague','f1');
ALTER TABLE public.team_form DROP CONSTRAINT IF EXISTS team_form_sport_check;
ALTER TABLE public.team_form ADD CONSTRAINT team_form_sport_check CHECK (sport IN ('football','nhl'));
DELETE FROM app_private.model_trials t USING app_private.model_trials x WHERE t.sport = x.sport AND t.match_key = x.match_key AND (t.first_seen_at, t.market_key, t.selection_key) > (x.first_seen_at, x.market_key, x.selection_key);
ALTER TABLE app_private.model_trials DROP CONSTRAINT IF EXISTS model_trials_pkey;
ALTER TABLE app_private.model_trials ADD CONSTRAINT model_trials_pkey PRIMARY KEY (sport, match_key);
