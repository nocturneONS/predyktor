"""Regression test for nullable score typing in ML settlement SQL."""

from pathlib import Path


def test_ml_settlement_score_parameter_is_explicitly_typed_as_text():
    source = Path("src/prediction_v2/monitoring.py").read_text(encoding="utf-8")
    settlement = source.split("def _settle(", 1)[1].split(
        "\ndef persist_monitoring_snapshots", 1
    )[0]
    assert "%s::text,'public.predictions'" in settlement
    assert "jsonb_build_object('legacy_prediction_id',%s::text)" in settlement
