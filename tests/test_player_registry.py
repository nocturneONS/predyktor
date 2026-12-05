import unittest

from src.player_registry import normalize_player_name, _participant_fields, _initial_surname_key, _name_order_candidates, _player_name_match_score


class PlayerRegistryParserTests(unittest.TestCase):
    def test_normalize_unicode_initials_and_punctuation(self):
        self.assertEqual(normalize_player_name("García-López"), "garcia lopez")
        self.assertEqual(normalize_player_name("C. Gauff"), "c gauff")

    def test_participant_id_and_slug_are_provider_specific(self):
        name, player_id, slug = _participant_fields({
            "participantId": "ufo:plyr:0x-00jh3",
            "participantName": "Dodin O.",
            "seoName": "dodin-o",
            "type": "HOME",
        })
        self.assertEqual(name, "Dodin O.")
        self.assertEqual(player_id, "ufo:plyr:0x-00jh3")
        self.assertEqual(slug, "dodin-o")

    def test_participant_role_is_not_used_as_tour_or_identity(self):
        name, player_id, slug = _participant_fields({
            "participantId": "9479",
            "participantName": "Gonzalo Villanueva",
            "type": "AWAY",
        })
        self.assertEqual(name, "Gonzalo Villanueva")
        self.assertEqual(player_id, "9479")
        self.assertIsNone(slug)

    def test_surname_initial_provider_format(self):
        self.assertEqual(_initial_surname_key("Hodzic M."), ("m", "hodzic"))
        self.assertEqual(_initial_surname_key("M. Hodzic"), ("m", "hodzic"))
        self.assertIsNone(_initial_surname_key("Mina Hodzic"))

    def test_trailing_initial_matches_multitoken_player_name(self):
        self.assertEqual(_initial_surname_key("Meligeni Alves F."), ("f", "meligeni alves"))
        self.assertEqual(_player_name_match_score("Meligeni Alves F.", "Felipe Meligeni Alves"), 1)
        self.assertEqual(_player_name_match_score("Kozlov S.", "Stefan Kozlov"), 1)
        self.assertEqual(_player_name_match_score("Kozlov S.", "Sasha Kozlov"), 1)
        self.assertEqual(_player_name_match_score("Meligeni Alves X.", "Felipe Meligeni Alves"), 0)

    def test_name_order_candidates_cover_reversed_provider_names(self):
        self.assertEqual(_name_order_candidates("Zhang Shuai"), ["zhang shuai", "shuai zhang"])
        self.assertEqual(
            _name_order_candidates("Talan Lopatic Luka"),
            ["talan lopatic luka", "lopatic luka talan", "luka talan lopatic"],
        )

    def test_string_participant(self):
        self.assertEqual(_participant_fields("Player Name"), ("Player Name", None, None))


if __name__ == "__main__":
    unittest.main()
