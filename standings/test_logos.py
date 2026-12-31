"""python -m unittest standings.test_logos"""
import json
import tempfile
import unittest
from pathlib import Path

from standings import kit_away as a, logos as l
from standings.kits import KITS, LEAGUES


SEEN = {
    "de, es, it, pt": "A Coruňa|AC Florenz|AC Mailand|AS Rom|Bolonia|FC Internazionale Milano|FC Turin|Genua CFC|Génova|Inter Mailand|Inter de Milão|Juventus Turin|Lazio Rom|SSC Neapel|Nápoles|OGC Nizza|Niza|Marsella|Marselha|Racing Straßburg|Estrasburgo|OSC Lille|Le Mans UC 72|Sporting Lissabon|Atlético de Madrid|At. Madrid|Club Atletico de Madrid|Betis Sevilla|Bilbao|CD Alaves|RC Celta de Vigo|RC Deportivo A Coruna|RCD Espanyol de Barcelona|Rayo|Real Racing Club|Real Sociedad de Futbol|PSG|Man Utd|Nottm Forest|Sheff Utd",
    "B1": "Anderlecht|Antwerp|Beveren|Cercle Brugge|Cercle Brugge KSV|Charleroi|Club Brugge|Genk|Gent|KAA Gent|KRC Genk|KV Kortrijk|KV Mechelen|KVC Westerlo|Kortrijk|La Louviere|Leuven|Lommel|Lommel SK|Lommel United|Mechelen|OH Leuven|Oud-Heverlee|Oud-Heverlee Leuven|RAAL La Louviere|RSC Anderlecht|Raal La Louviere|Royal Antwerp|Royal Antwerp FC|Royal Antwerpia|Royal Charleroi|Royal Charleroi SC|Royale Union SG|Royale Union Saint-Gilloise|SK Beveren|SV Zulte Waregem|Sint Truidense VV|Sint-Truiden|Sint-Truidense VV|Sporting Charleroi|Sporting de Charleroi|St. Truiden|St.Gilloise|St.Liege|Standard Liege|Truidense|Union Saint-Gilloise|VV Sint-Truiden|Waregem|Westerlo|Zulte Waregem",
    "E0": "Coventry|Hull|Ipswich|Leeds|Man.City|Man.United|Manchester City|Manchester United|Newcastle|Nottingham|Nottingham Forest|Tottenham Hotspur",
    "E1": "Birmingham|Blackburn|Bolton|Cardiff|Charlton|Derby|Lincoln|Millwall FC|Norwich|Portsmouth FC|Preston|Q.P.R.|QPR|Queens Park Rangers|Sheffield United|Sheffield Utd|Stoke|Swansea|WBA|Watford FC|West Bromwich|West Ham|Wolverhampton|Wolverhampton Wanderers|Wrexham AFC|Wrexham FC",
    "F1": "AJ Auxerre|AS Monaco|Angers SCO|ES Troyes|FC Lorient|LOSC Lille|Le Havre AC|Le Mans FC|Marsylia|OGC Nice|Olympique Lyon|Olympique Marsylia|Paris FC|RC Strasbourg|Stade Brest|Stade Brestois|Stade Rennais|Stade Rennes|Toulouse FC|Troyes AC",
    "G1": "AEK Ateny|AEK Athens|Olympiacos|Olympiacos Pireus|Olympiakos|Olympiakos Pireus",
    "I1": "A.Bergamo|AC Milan|AC Monza|AS Roma|Atalanta Bergamo|FC Como|Frosinone Calcio|Inter M.|Inter Mediolan|Lazio Rzym|Torino FC",
    "P1": "Alverca Futebol|Benfica Lizbona|Braga|CD Nacional|CD Nacional Madeira|CS Maritimo|Casa Pia AC|Casa Pia Atletico|Estoril Praia|Estrela|FC Alverca|FC Alverca SAD|FC Arouca|FC Famalicao|FC Porto|Gil Vicente FC|Maritimo Madeira|Moreirense FC|Nacional Madeira|Nacional da Madeira|SL Benfica|Sporting Braga|Sporting CP|Sporting L.|Sporting Lizbona",
    "SC0": "Aberdeen FC|Celtic FC|Celtic Glasgow|Dundee FC|Dundee Utd.|FC Aberdeen|FC Dundee|FC Kilmarnock|FC Motherwell|Falkirk FC|Glasgow Rangers|Heart of Midlothian|Hearts FC|Hearts of Midlothian FC|Hibernian Edinburgh FC|St. Johnstone FC|St. Mirren FC",
    "SP1": "Atl. Madryt|Atletico Madryt|Espanyol Barcelona|FC Barcelona|FC Sevilla|Real M.|Real Madryt|Real Sociedad|Vallecano",
    "D1, T1, N1, POL": "Bayern Monachium|Borussia Mönchengladbach|1. FC Köln|Galatasaray Stambuł|Ajax Amsterdam|Raków Częstochowa|Rakow Czestochowa|Legia Warszawa|Widzew Łódź|Śląsk Wrocław"
}


class Logos(unittest.TestCase):
    def test_key(self):
        self.assertEqual(l.key("Team Vitality"), l.key("Vitality")); self.assertEqual(l.key("FaZe Clan"), "faze"); self.assertNotEqual(l.key("Team Spirit Academy"), l.key("Spirit")); self.assertEqual(l.key("St. Louis Blues"), "stlouisblues")
        cc = l.countries(); self.assertEqual((cc[l.key("Vitality")], cc[l.key("NAVI Junior")], cc[l.key("Betclic")]), ("fr", "ua", "pl"))
        for t in KITS.values(): self.assertEqual(len({l.key(n) for n in t}), len(t), "dwie drużyny mają ten sam klucz")

    def test_football_names(self):
        """Zapisy klubów u bukmacherów trafiają w koszulkę; strona liczy to tak samo."""
        ix = l.football_keys(); hit = lambda n: l.club(n, ix)
        for names in SEEN.values():
            for n in names.split("|"): self.assertIsNotNone(hit(n), n)
        for clubs in l.FOOTBALL_LEAGUES.values():
            for t in clubs: self.assertEqual((hit(t), hit(l.CLUBS.get(t, t))), (l.key(t),) * 2, t)
        self.assertEqual((hit("FC Dundee"), hit("Dundee Utd."), hit("Paris FC"), hit("Man.City"), hit("Sporting Braga")), ("dundee", "dundeeunited", "parisfc", "mancity", "spbraga")); self.assertIsNone(hit("Barcelona Guayaquil"))

    def test_every_team_has_a_kit(self):
        from standings import mls
        from standings.build import NHL
        from standings.clubs import ARTICLES
        from standings.colors import COLORS
        for code, clubs in ARTICLES.items(): self.assertEqual(set(clubs), set(LEAGUES[code]), code)
        self.assertEqual(set(LEAGUES["MLS"]), mls.EAST | mls.WEST); self.assertEqual(set(KITS["nhl"]), set((NHL["E"] | NHL["W"]).values()))
        for s in ("nba", "nfl", "euroleague"): self.assertEqual({l.key(n) for n in KITS[s]}, {l.key(n) for n in COLORS[s]}, s)

    def test_drawing(self):
        from standings import kit_render as k
        for sport, kit in (("football", {"c": ["#ffffff", "#141414", "#d4b15a"]}), ("nba", k.NEUTRAL), ("nhl", KITS["nhl"]["Boston Bruins"]), ("nfl", KITS["nfl"]["Dallas Cowboys"]), *(("football", {"c": ["#ffffff"] * 3, "p": [p, "#d2122e", 7]}) for p in "shvgdbcx")):
            im = k.draw(sport, kit); self.assertEqual((im.size, im.mode), ((k.SIZE, k.SIZE), "RGBA")); self.assertEqual(im.getpixel((0, 0))[3], 0); self.assertEqual(im.getpixel((k.SIZE // 2, k.SIZE // 2))[3], 255)
        r, g, b, _ = k.draw("football", {"c": ["#c8102e"] * 3}).getpixel((k.SIZE // 2, k.SIZE // 2)); self.assertTrue(r > 150 and g < 70 and b < 90)

    def test_missing_teams_are_reported_once(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d); table = lambda kind, *rows: json.dumps({"id": "x", "name": "Liga", "kind": kind, "tables": [{"rows": list(rows)}]})
            (d / "liga.json").write_text(table("football", {"team": "Liverpool"}, {"team": "Nowy Klub"}), encoding="utf-8"); (d / "nba.json").write_text(table("nba", {"team": "Boston Celtics"}, {"team": "Seattle SuperSonics"}), encoding="utf-8")
            (d / "atp.json").write_text(table("tennis", {"name": "Hubert Hurkacz", "cc": "POL"}), encoding="utf-8")
            got = l.absent(d, l.football_keys(), [("E0", "Nowy Klub"), ("E0", "Man Utd"), ("XX", "Inny")], [("Jan Bez Kraju", None, "m"), ("Iga Swiatek", "POL", "w")], l.countries())
            self.assertEqual([(m["sport"], m["name"]) for m in got], [("football", "Nowy Klub"), ("nba", "Seattle SuperSonics"), ("tennis", "Jan Bez Kraju")]); self.assertEqual(l.people(d)[0], {"huberthurkacz": ["POL", "m"]})

    def test_away_kits(self):
        """31.12.2026, 17:44: Cagliari i Genoa miały w meczu identyczne koszulki."""
        for host, guest in (("Cagliari", "Genoa"), ("Genoa", "Cagliari"), ("Everton", "Chelsea"), ("Juventus", "Udinese"), ("Leeds", "Fulham"), ("Arsenal", "Liverpool")):
            self.assertIn(guest, a.changes("football")[host])
        self.assertNotIn("Lech Poznan", a.changes("football")["Legia"])
        for sport, kits in KITS.items():
            for host, guests in a.changes(sport).items():
                for g in guests: self.assertGreater(a.differ(a.away(sport, g), kits[host]), 25, (sport, host, g))
        names = list(KITS["football"]); v = a.packed("football")["Cagliari"]; self.assertIn("Genoa", [names[int(v[i:i + 2], 36)] for i in range(0, len(v), 2)])


if __name__ == "__main__":
    unittest.main()
