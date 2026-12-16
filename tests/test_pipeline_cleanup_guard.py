from unittest.mock import MagicMock

from src.pipeline import cleanup_expired_predictions


def test_cleanup_uses_database_guard_and_returns_deleted_count():
    cursor = MagicMock()
    cursor.fetchone.return_value = {"deleted": 7}
    connection = MagicMock()
    connection.cursor.return_value.__enter__.return_value = cursor

    result = cleanup_expired_predictions(connection)

    cursor.execute.assert_called_once_with(
        "SELECT public.cleanup_expired_predictions_for_pipeline() AS deleted"
    )
    connection.commit.assert_called_once()
    assert result == {"expired_deleted": 7}


def test_cleanup_does_not_issue_direct_prediction_delete():
    cursor = MagicMock()
    cursor.fetchone.return_value = {"deleted": 0}
    connection = MagicMock()
    connection.cursor.return_value.__enter__.return_value = cursor

    cleanup_expired_predictions(connection)

    sql = cursor.execute.call_args.args[0]
    assert "DELETE FROM public.predictions" not in sql
    assert "cleanup_expired_predictions_for_pipeline" in sql
