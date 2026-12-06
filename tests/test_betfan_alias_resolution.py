import unittest

from scripts.resolve_betfan_alias import canonical_name_from_registry


class FakeCursor:
    def __init__(self, row):
        self.row = row
        self.query = None
        self.params = None

    def execute(self, query, params):
        self.query = query
        self.params = params

    def fetchone(self):
        return self.row


class BetfanAliasResolutionTests(unittest.TestCase):
    def test_registry_lookup_uses_active_canonical_player(self):
        cursor = FakeCursor({"canonical_name": "Player Example"})

        result = canonical_name_from_registry(cursor, "player-uuid")

        self.assertEqual(result, "Player Example")
        self.assertIn("FROM tennis_players", cursor.query)
        self.assertIn("merged_into_player_id IS NULL", cursor.query)
        self.assertNotIn("predictions", cursor.query.lower())
        self.assertEqual(cursor.params, ("player-uuid",))

    def test_registry_lookup_returns_none_when_profile_is_missing(self):
        cursor = FakeCursor(None)

        self.assertIsNone(canonical_name_from_registry(cursor, "missing-player"))


if __name__ == "__main__":
    unittest.main()
