from src.prediction_v2.normalize import normalize_all, write_outputs
import json
if __name__ == "__main__":
    rows, rejected = normalize_all()
    print(json.dumps(write_outputs(rows, rejected), indent=2))
