"""python -m unittest standings.test_logos"""
import unittest
from unittest import mock

from standings import logos as l


SEEN = {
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
    def test_infobox(self):
        self.assertEqual(l.logo_file("{{Infobox basketball club\n| name = X\n| logo = San Antonio Spurs.svg\n}}"), "San Antonio Spurs.svg")
        self.assertEqual(l.logo_file("{{Infobox NHL team\n| logo_image = [[File:Boston_Bruins.svg|class=skin-invert|200px]]\n}}"), "Boston Bruins.svg")
        self.assertIsNone(l.logo_file("{{Infobox NHL team\n| image = Photo.jpg\n}}"))

    def test_key(self):
        self.assertEqual(l.key("Team Vitality"), l.key("Vitality")); self.assertEqual(l.key("FaZe Clan"), "faze"); self.assertNotEqual(l.key("Team Spirit Academy"), l.key("Spirit")); self.assertEqual(l.key("St. Louis Blues"), "stlouisblues")
        cc = l.countries(); self.assertEqual((cc[l.key("Vitality")], cc[l.key("NAVI Junior")], cc[l.key("Betclic")]), ("fr", "ua", "pl"))
        for t in l.names().values(): self.assertEqual(len({l.key(n) for n in t}), len(t), "dwie drużyny mają ten sam klucz")

    def test_football_names(self):
        """Zapisy klubów u bukmacherów z grudnia 2026 trafiają w herb; skrót bez FC/AC liczy strona tak samo."""
        from standings.build import CLUBS
        from standings.clubs import ARTICLES
        ix = l.football_keys(); noise = {"fc", "cf", "afc", "sc", "ac"}
        def hit(n):
            import re
            k = l.key(n); short = l.key(" ".join(w for w in re.findall(r"[a-z0-9]+", l.unicodedata.normalize("NFKD", n.lower().translate(l.LETTERS)).encode("ascii", "ignore").decode().lower()) if w not in noise) or n)
            return ix.get(k) or ix.get(short)
        for names in SEEN.values():
            for n in names.split("|"): self.assertIsNotNone(hit(n), n)
        for clubs in ARTICLES.values():
            for t in clubs: self.assertEqual((hit(t), hit(CLUBS.get(t, t))), (l.key(t),) * 2, t)
        self.assertEqual((hit("FC Dundee"), hit("Dundee Utd."), hit("Paris FC"), hit("Man.City"), hit("Sporting Braga")), ("dundee", "dundeeunited", "parisfc", "mancity", "spbraga")); self.assertIsNone(hit("Barcelona Guayaquil"))

    def test_free_flag_and_host(self):
        def ask(**p):
            return {"redirects": [{"from": "File:A.svg", "to": "File:B.svg"}], "pages": [{"title": "File:B.svg", "imagerepository": "shared", "imageinfo": [{"thumburl": "https://thumb.wikimedia.org/wikipedia/commons/thumb/a.png?utm_source=x", "thumbwidth": 120, "thumbheight": 90, "descriptionurl": "d"}]},
                    {"title": "File:C.svg", "imagerepository": "local", "imageinfo": [{"thumburl": "https://upload.wikimedia.org/wikipedia/en/thumb/c.png", "thumbwidth": 120, "thumbheight": 90, "descriptionurl": "d", "extmetadata": {"NonFree": {"value": "true"}}}]},
                    {"title": "File:D.svg", "imagerepository": "shared", "imageinfo": [{"thumburl": "https://example.com/d.png", "thumbwidth": 1, "thumbheight": 1, "descriptionurl": "d"}]}]}
        with mock.patch.object(l, "ask", ask): got = l.images(["A.svg", "C.svg", "D.svg"])
        self.assertEqual({k: v["free"] for k, v in got.items()}, {"A.svg": True, "C.svg": False}); self.assertNotIn("?", got["A.svg"]["u"])

    def test_background_and_dark(self):
        from PIL import Image, ImageDraw
        def mark(fill, back=(0, 0, 0, 0)):
            im = Image.new("RGBA", (40, 40), back); ImageDraw.Draw(im).ellipse((8, 8, 32, 32), fill=fill); return im
        self.assertEqual(l.look(mark((0, 0, 0, 255))), (False, 1)); self.assertEqual(l.look(mark((220, 30, 40, 255))), (False, 0))
        self.assertEqual(l.look(mark((220, 30, 40, 255), (255, 255, 255, 255))), (True, 0))
        self.assertEqual(l.look(mark((255, 255, 255, 255), (0, 90, 170, 255))), (False, 0))
        two = mark((0, 0, 0, 255)); ImageDraw.Draw(two).ellipse((15, 15, 24, 24), fill=(196, 206, 212, 255)); self.assertEqual(l.look(two), (False, 2))
        self.assertTrue(l.whitish(mark((255, 255, 255, 255)))); self.assertFalse(l.whitish(mark((220, 30, 40, 255))))


if __name__ == "__main__":
    unittest.main()
