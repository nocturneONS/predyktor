import unittest
from datetime import datetime, timezone

from news.check_sources import LIST, read, sources


class Sources(unittest.TestCase):
    def test_list(self):
        rows = sources(LIST.read_text(encoding="utf-8")); self.assertTrue(all(len(r) == 3 and r[2].startswith("http") for r in rows)); self.assertEqual(len({r[2] for r in rows}), len(rows))

    def test_read(self):
        xml = "<rss><item><title>a</title><pubDate>Tue, 29 Dec 2026 19:18:47 GMT</pubDate></item><item><title>b</title></item></rss>"
        self.assertEqual(read(xml), [datetime(2026, 12, 29, 19, 18, 47, tzinfo=timezone.utc), None])
        self.assertEqual(read("<feed><entry><updated>2026-12-29T10:00:00Z</updated></entry></feed>"), [datetime(2026, 12, 29, 10, tzinfo=timezone.utc)])


if __name__ == "__main__":
    unittest.main()
