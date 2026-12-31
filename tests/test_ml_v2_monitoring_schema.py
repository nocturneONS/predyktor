from pathlib import Path

MIGRATION = Path("db/migrations/20261210_ml_v2_monitoring.sql").read_text(encoding="utf-8")
VALIDATION = Path(".github/workflows/ml-v2-validation.yml").read_text(encoding="utf-8")
SCHEMA_WORKFLOW = Path(".github/workflows/database-schema-maintenance.yml").read_text(encoding="utf-8")
MONITORING_WORKFLOW = Path(".github/workflows/ml-v2-monitoring.yml").read_text(encoding="utf-8")


def test_ml_v2_monitoring_uses_isolated_tables_not_legacy_predictions():
    assert "public.ml_v2_model_registry" in MIGRATION
    assert "public.ml_v2_predictions" in MIGRATION
    assert "public.ml_v2_prediction_settlements" in MIGRATION
    assert "model_family TEXT NOT NULL CHECK (model_family IN ('ml_v1','ml_v2'))" in MIGRATION
    assert "ALTER TABLE public.predictions" not in MIGRATION
    assert "$mlv2$" in MIGRATION


def test_prediction_snapshots_are_idempotent_and_append_only():
    assert "UNIQUE (event_id, model_version)" in MIGRATION
    assert "UNIQUE (event_id, model_family)" in MIGRATION
    assert "BEFORE UPDATE OR DELETE ON public.ml_v2_predictions" in MIGRATION
    assert "BEFORE UPDATE OR DELETE ON public.ml_v2_prediction_settlements" in MIGRATION
    assert "ml_v2_validate_prediction_insert" in MIGRATION
    assert "ml_v2_validate_settlement_insert" in MIGRATION


def test_settlement_metrics_exclude_non_regular_results():
    assert "lower(s.result_type) = 'regular'" in MIGRATION
    assert "s.settlement_status = 'settled'" in MIGRATION
    assert "s.winner_side IN ('A','B')" in MIGRATION
    assert "v_ml_v2_weekly_metrics" in MIGRATION
    assert "v_ml_v2_daily_comparison" in MIGRATION
    assert "HAVING count(DISTINCT model_family) = 2" in MIGRATION
    assert "count(DISTINCT scheduled_at) = 1" in MIGRATION
    assert "count(DISTINCT winner_player_id) = 1" in MIGRATION
    assert "max(predicted_at) - min(predicted_at) <= interval '12 hours'" in MIGRATION
    assert "CHECK (predicted_at < scheduled_at)" in MIGRATION
    assert "event_scheduled_at <> NEW.scheduled_at" in MIGRATION


def test_daily_comparison_view_projects_schedule_and_winner_before_pairing():
    daily_view = MIGRATION.split("CREATE OR REPLACE VIEW public.v_ml_v2_daily_comparison AS", 1)[1]
    scored = daily_view.split("),\npaired_events AS", 1)[0]
    assert "p.scheduled_at" in scored
    assert "s.winner_player_id" in scored
    assert "count(DISTINCT scheduled_at) = 1" in daily_view
    assert "count(DISTINCT winner_player_id) = 1" in daily_view


def test_verified_prematch_odds_require_timestamp_before_scheduled_start():
    assert "odds_observed_at < scheduled_at" in MIGRATION
    assert "odds_are_verified_prematch BOOLEAN NOT NULL DEFAULT false" in MIGRATION


def test_schema_migration_is_not_run_by_validation_and_requires_explicit_opt_in():
    assert 'Path("db/migrations/20261210_ml_v2_monitoring.sql")' not in VALIDATION
    assert "apply_ml_v2_monitoring:" in SCHEMA_WORKFLOW
    assert "default: false" in SCHEMA_WORKFLOW
    assert 'APPLY_ML_V2_MONITORING: ${{ inputs.apply_ml_v2_monitoring }}' in SCHEMA_WORKFLOW
    assert 'migrations.append(Path("db/migrations/20261210_ml_v2_monitoring.sql"))' in SCHEMA_WORKFLOW


def test_admin_api_receives_only_daily_view_access():
    assert "REVOKE ALL ON public.ml_v2_predictions FROM PUBLIC" in MIGRATION
    assert "GRANT SELECT ON public.v_ml_v2_daily_comparison TO predyktor_user_api" in MIGRATION


def test_daily_monitoring_is_explicitly_gated_and_checks_schema_first():
    # Owner consent 31.12.2026, 22:31: after every main pipeline run (4 times a day), replacing once a day (18.12.2026).
    assert "cron:" not in MONITORING_WORKFLOW
    assert 'workflows: ["PREDYKTOR production pipeline"]' in MONITORING_WORKFLOW
    # The pipeline's own schedule event is the ranking job only, so it must not trigger the model.
    assert "github.event.workflow_run.event == 'workflow_dispatch'" in MONITORING_WORKFLOW
    assert "github.event.workflow_run.conclusion == 'success'" in MONITORING_WORKFLOW
    assert "inputs.enable_writes == true" in MONITORING_WORKFLOW
    assert "PREDYKTOR_ENABLE_ML_V2_MONITORING_WRITES: \"true\"" in MONITORING_WORKFLOW
    assert "Check that the monitoring migration is installed" in MONITORING_WORKFLOW
    assert "if: steps.schema.outputs.ready == 'true'" in MONITORING_WORKFLOW
    assert "--max-days 2" in MONITORING_WORKFLOW
