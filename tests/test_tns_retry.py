import json
import unittest
from io import BytesIO
from unittest.mock import MagicMock, patch
from urllib.error import HTTPError

from scripts.archive_atp_results_tns import TNSNotFoundError, _fetch_json


class TNSRetryTests(unittest.TestCase):
    def _response(self, payload):
        response = MagicMock()
        response.__enter__.return_value = response
        response.status = 200
        response.read.return_value = json.dumps(payload).encode("utf-8")
        return response

    def test_retries_http_503_then_returns_payload(self):
        error = HTTPError("https://example.test", 503, "Unavailable", {}, None)
        with patch("scripts.archive_atp_results_tns.urlopen",
                   side_effect=[error, self._response({"matches": []})]) as urlopen, \
             patch("scripts.archive_atp_results_tns.time.sleep") as sleep:
            result = _fetch_json("https://example.test", backoff_seconds=0.01)
        self.assertEqual(result, {"matches": []})
        self.assertEqual(urlopen.call_count, 2)
        sleep.assert_called_once()

    def test_does_not_retry_expected_404(self):
        error = HTTPError("https://example.test", 404, "Not Found", {}, None)
        with patch("scripts.archive_atp_results_tns.urlopen", side_effect=error) as urlopen:
            with self.assertRaises(TNSNotFoundError):
                _fetch_json("https://example.test")
        urlopen.assert_called_once()

    def test_fails_after_retry_budget_is_exhausted(self):
        error = HTTPError("https://example.test", 503, "Unavailable", {}, None)
        with patch("scripts.archive_atp_results_tns.urlopen", side_effect=error) as urlopen, \
             patch("scripts.archive_atp_results_tns.time.sleep"):
            with self.assertRaisesRegex(RuntimeError, "after 3 attempts"):
                _fetch_json("https://example.test", max_attempts=3, backoff_seconds=0)
        self.assertEqual(urlopen.call_count, 3)


if __name__ == "__main__":
    unittest.main()
