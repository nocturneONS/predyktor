"""Build the isolated ML v2 unified dataset; Neon aliases are read-only input."""
import json
import os

from src.prediction_v2.normalize import normalize_all, write_outputs
from src.prediction_v2.features import build_features, write_feature_outputs


def main():
    connection = None
    database_url = os.environ.get("NEON_DATABASE_URL")
    try:
        if database_url:
            import psycopg
            from psycopg.rows import dict_row
            connection = psycopg.connect(database_url, row_factory=dict_row, connect_timeout=15)
            print("Using live NeonDB player aliases/provider IDs (read-only).")
        else:
            print("NEON_DATABASE_URL not set; using local archive identities and reviewed JSON aliases only.")
        rows, rejected, suggestions = normalize_all(identity_connection=connection)
        report = write_outputs(rows, rejected, suggestions)
        feature_rows, feature_report = build_features(rows)
        write_feature_outputs(feature_rows, feature_report)
        print(json.dumps({"dataset": report, "features": feature_report}, indent=2))
    finally:
        if connection is not None:
            connection.close()


if __name__ == "__main__":
    main()
