"""Barwy koszulek drużyn: własne ikony zamiast herbów i logo (właściciel, 31.12.2026, 17:10).

Wpis: „nazwa korpus drugi wykończenia [wzór kolor liczba]”. Kolory HEX, W = biały, K = czarny, „=” = taki sam jak korpus.
Drugi kolor: w piłce rękawy, w koszykówce panele boczne, w hokeju karczek i pasy, w NFL pas na rękawie i panele boczne. Wykończenia: kołnierzyk, mankiety, lamówki.
Wzory: s pasy pionowe, h pasy poziome, v połówki, g połówki po skosie, d szarfa, b pas na piersi, c pas na środku, x krzyż. To ogólny układ barw, a nie kopia stroju z danego sezonu.
Odcienie z Wikipedii (szablony strojów, Module:Sports color, Module:Gridiron color, odczyt 31.12.2026), sprawdzone ręcznie, bo przy strojach z wzorem Wikipedia podaje kolor zastępczy.
Nowa drużyna: dopisz tutaj, a potem uruchom python -m standings.kit_render <folder assets/kits w predyktor-www>. Bez wpisu strona pokazuje neutralną koszulkę, a panel admina zgłasza brak.
"""
from __future__ import annotations

_RAW = {
    "POL": """Cracovia W d2122e W s d2122e 7|GKS Katowice ffe000 = K|Gornik Zabrze W = 0a4ea2|Jagiellonia ffcc00 = d2122e s d2122e 7|Korona Kielce ffdd00 = d2122e|Lech Poznan 0b4ea2 = W|Legia W = 0a7a3b|Motor Lublin f8cb50 = 0a4ea2|Piast Gliwice 0a4ea2 = d2122e
        |Pogon Szczecin 0b1f4b 8a1538 W s 8a1538 7|Radomiak Radom 00852f = W|Rakow d2122e 0a4ea2 W|Slask Wroclaw 00683a = W|Widzew Lodz d2122e = W|Wieczysta Krakow ffdf00 = K|Wisla d2122e = 1b3f94|Wisla Plock 0a5bd3 = W|Zaglebie f26a21 = 0a7a3b""",
    "E0": """Arsenal ef0107 W W|Aston Villa 670e36 95bfe5 95bfe5|Bournemouth da291c = K s K 7|Brentford W e30613 K s e30613 7|Brighton 0057b8 = W s W 7|Chelsea 034694 = W|Coventry 6bb7e8 = W|Crystal Palace 1b458f = W s c4122e 6|Everton 003399 = W|Fulham W = K|Hull f5a12d = K s K 7
        |Ipswich 1f4ea1 = W|Leeds W = 1d428a|Liverpool c8102e = W|Man City 6cabdd = 1c2c5b|Man United da291c = K|Newcastle W K W s K 7|Nott'm Forest dd0000 = W|Sunderland W eb172b K s eb172b 7|Tottenham W = 132257""",
    "E1": """Birmingham 0a4ea2 = W|Blackburn 009ee0 = W v W|Bolton W = 263c7e|Bristol City e21a22 = W|Burnley 6c1d45 99d6ea W|Cardiff 0070b5 = W|Charlton d4021d = W|Derby W = K|Lincoln e30613 = K s W 7|Middlesbrough e11b22 = W b W|Millwall 001d5e = W|Norwich fff200 = 00a650
        |Portsmouth 1c3fae = d2122e|Preston W = 0c1c4a|QPR W 1d5ba4 W h 1d5ba4 9|Sheffield United ee2737 = K s W 7|Southampton W d71920 K s d71920 7|Stoke W e03a3e W s e03a3e 7|Swansea W = K|Watford fbee23 = ed2127|West Brom 122f67 = W s W 7|West Ham 7a263a = 1bb1e7|Wolves fdb913 = K|Wrexham d2122e = W""",
    "SP1": """Alaves 0761af = W s W 7|Ath Bilbao W ee2523 K s ee2523 7|Ath Madrid W cb3524 272e61 s cb3524 7|Barcelona a50044 = edbb00 s 14438c 6|Betis W 0bb363 W s 0bb363 7|Celta 8ac3ee = W|Elche W = 05642c b 05642c|Espanol 007fc8 = W s W 7|Getafe 005999 = W|La Coruna 1b4fa0 = W s W 7
        |Levante 004b95 b4053f W s b4053f 7|Malaga 1f8fd0 = W s W 7|Osasuna d91a21 = 0a346f|Real Madrid W = d4b15a|Santander W = 0a7a3b|Sevilla W = d8061c|Sociedad 0067b1 = W s W 7|Valencia W = K|Vallecano W = e53027 d e53027|Villarreal ffe667 = 005187""",
    "I1": """Atalanta 1e71b8 = K s K 7|Bologna 1a2f48 a21c26 W s a21c26 7|Cagliari a7101e 002350 W v 002350|Como 1e5aa8 = W|Fiorentina 482e92 = W|Frosinone ffd100 = 0a4ea2|Genoa ad1919 = W v 002147|Inter 0068a8 K K s K 7|Juventus W = K s K 7|Lazio 87d8f7 = W|Lecce ffd400 = 0a2a6b s c8102e 7
        |Milan fb090b = K s K 7|Monza e4032e = W|Napoli 12a0d7 = W|Parma W = K x K|Roma 8e1f2f = f0bc42|Sassuolo 00a752 = K s K 7|Torino 7d1a1f = W|Udinese W = K s K 5|Venezia K = f28c28""",
    "D1": """Augsburg W = ba3733|Bayern Munich dc052d = W|Dortmund fde100 = K|Ein Frankfurt K = W s e1000f 7|Elversberg W = K|FC Koln W = ed1c24|Freiburg e2001a = K|Hamburg W = 0a4ea2|Hoffenheim 1961b5 W W|Leverkusen e32221 K K|M'gladbach W = 0a7a3b|Mainz c3141e = W|Paderborn 005ca9 K W|RB Leipzig W = dd0741
        |Schalke 04 004d9d = W|Stuttgart W = e32219 b e32219|Union Berlin eb1923 = W|Werder Bremen 1d9053 = W""",
    "F1": """Angers K = W s W 7|Auxerre W = 1f5fa8|Brest e30613 = W|Le Havre 79bde8 0b2a5b 0b2a5b|Le Mans c8102e ffd400 ffd400|Lens ffe100 = e30613 s e30613 7|Lille e01e13 = 20325f|Lorient f58113 = K|Lyon W 1c3f94 da001a|Marseille W = 2faee0|Monaco e63031 W W g W|Nice c8102e K K s K 7|Paris FC 0b1f4b = 6cb6e8
        |Paris SG 004170 = W c da291c|Rennes e23a2f K K|Strasbourg 009fe3 = W|Toulouse 5b2a86 = W|Troyes 0a5ba8 = W""",
    "N1": """AZ Alkmaar db0021 = W|Ajax W = d2122e c d2122e|Cambuur ffe500 = 0a4ea2|Den Haag ffd800 0a7a3b 0a7a3b s 0a7a3b 7|Excelsior e30613 K K s K 7|Feyenoord e30613 = K v W|For Sittard ffe100 0a7a3b 0a7a3b|Go Ahead Eagles e30613 = ffd800|Groningen W = 00a651 s 00a651 5|Heerenveen 0a5bd3 = W s W 7
        |Nijmegen d2122e = K b 0a7a3b|PSV Eindhoven W ed1c24 W s ed1c24 7|Sparta Rotterdam W = K s e30613 7|Telstar W = 0a4ea2|Twente e30613 = W|Utrecht e30613 W 0a4ea2|Willem II W d2122e W s 0a4ea2 5|Zwolle 0a5bb5 W W""",
    "P1": """Academico Viseu K = W|Alverca d2122e 0a4ea2 0a4ea2|Arouca ffe100 = 0a4ea2|Benfica e30613 = W|Casa Pia K = W|Estoril ffe000 = 0a4ea2|Estrela d2122e = W s 0a7a3b 7|Famalicao W = 0b3d91|Gil Vicente d2122e = 0a4ea2|Guimaraes W = K|Maritimo 0a7a3b = W s d2122e 7|Moreirense W 0a7a3b W s 0a7a3b 7|Nacional K = W s W 7
        |Porto W 0055a5 W s 0055a5 5|Rio Ave W 0a8a3c W s 0a8a3c 7|Santa Clara d2122e = W|Sp Braga d2122e W W|Sp Lisbon W 008057 K h 008057 9""",
    "B1": """Anderlecht 5b2c86 = W|Antwerp d2122e = W|Beveren ffe100 0a4ea2 0a4ea2|Cercle Brugge 0a8a3c K K|Charleroi W K W s K 7|Club Brugge 0a5bb5 K K s K 7|Genk 0a5bd3 = W|Gent 0a4ea2 = W|Kortrijk d2122e = W|Lommel SK 0a8a3c = W|Mechelen ffd700 d2122e K s d2122e 7|Oud-Heverlee Leuven W = 0a7a3b|RAAL La Louviere 0a8a3c = W
        |St Truiden ffe100 = 0a4ea2|St. Gilloise ffe000 0b2a6b 0b2a6b|Standard d2122e = W|Waregem c8102e W 0a8a3c|Westerlo ffe100 = 0a4ea2""",
    "T1": """Alanyaspor f58220 = 0a8a3c|Amedspor 0a8a3c = d2122e|Besiktas W = K s K 7|Buyuksehyr f26a21 = 0b2a5b|Corum d2122e K K|Erzurumspor 0a5bd3 = W|Eyupspor 7a4aa0 = ffe100|Fenerbahce 002d72 = ffed00 s ffed00 7|Galatasaray a90432 = fdb912 v fdb912|Gaziantep d2122e = K s K 7|Genclerbirligi d2122e = K v K
        |Goztep ffe100 = d2122e s d2122e 7|Kasimpasa W = 0b2a5b|Kocaelispor 0a7a3b = K s K 7|Konyaspor 008250 = W|Rizespor 0a5bb5 0a8a3c 0a8a3c|Samsunspor d2122e = W|Trabzonspor 7b1e3a = 4aa3df s 4aa3df 7""",
    "G1": """AEK ffe200 K K|Aris ffdd00 = K|Asteras Tripolis ffe100 = 0a4ea2|Atromitos W = 0a5bb5|Iraklis 0a4ea2 = W|Kalamata W K K|Kifisia 002147 = W|Levadeiakos 0a6a4a = 0a4ea2|OFI Crete K = W s W 7|Olympiakos W d2122e W s d2122e 7|PAOK W K K s K 7|Panathinaikos 007a3d = W|Panetolikos ffe100 = 0a4ea2|Volos NFC d2122e 0a4ea2 0a4ea2""",
    "SC0": """Aberdeen e30613 = W|Celtic W 018749 W h 018749 9|Dundee 172643 = W|Dundee United f16622 K K|Falkirk 0b1f4b = W|Hearts 7a1f3d = W|Hibernian 0a7a3b W W|Kilmarnock 0a4ea2 W W s W 7|Motherwell ffbe00 = 7a1f3d b 7a1f3d|Rangers 1b458f = d2122e|St Johnstone 0a5bb5 = W|St Mirren W = K s K 7""",
    "MLS": """Atlanta Utd 80000a K b9975b s K 6|Austin FC 00b140 = K s K 7|CF Montreal 0033a1 = K s K 7|Charlotte 1a85c8 = K|Chicago Fire 7a1127 = W b W|Colorado Rapids 960a2c = 9cc2ea|Columbus Crew fedd00 = K|DC United K = ef3e42|FC Cincinnati 003087 = fe5000|FC Dallas bf0d3e = W h 002b5c 9|Houston Dynamo ff6b00 = K|Inter Miami f7b5cd = K
        |Los Angeles FC K = c39e6d|Los Angeles Galaxy W = 00245d d 00245d|Minnesota United 2c2526 = 8cd2f4|Nashville SC ece83a = 1f1646|New England Revolution 0a2240 = ce0e2d|New York City 6cace4 = 041e42|New York Red Bulls W ed1e36 ed1e36|Orlando City 633492 = fde192|Philadelphia Union 071b2c = b49759|Portland Timbers 00482b = d69a00
        |Real Salt Lake b30838 013a81 013a81|San Diego FC 02152b = f89e1a|San Jose Earthquakes 0067b1 K K|Seattle Sounders 5d9741 = 005595|Sporting Kansas City 91b0d5 = 002f65|St. Louis City dd004a = 0a1e2c|Toronto FC b81137 = 455560|Vancouver Whitecaps W = 00245e b 00245e""",
    "euroleague": """ASVEL W K K|Barcelona a50044 = edbb00 s 14438c 6|Baskonia 0b2a5b c8102e W|Bayern dc052d W W|Beşiktaş W K K s K 7|Crvena zvezda W d2122e d2122e s d2122e 7|Dubai Basketball 0b1f4b c9a227 c9a227|Anadolu Efes 1d3f8a W W|Fenerbahçe 133a61 = ffed00 s ffed00 7|Hapoel Tel Aviv d2122e W W|Olimpia Milano W e2231a e2231a
        |Maccabi Tel Aviv ffd100 0a4ea2 0a4ea2|Olympiacos d0061f = W s W 7|Panathinaikos 007942 W W|Paris Basketball K W W|Partizan K = W s W 7|Real Madrid W 5b2d8e 5b2d8e|Valencia Basket fe5900 K K|Virtus Bologna K = W|Žalgiris 006d3e W W""",
    "nba": """Atlanta Hawks c8102e fdb927 fdb927|Boston Celtics 007a33 W W|Brooklyn Nets K = W|Charlotte Hornets 00788c 1d1160 1d1160|Chicago Bulls ce1141 K K|Cleveland Cavaliers 860038 bc945c bc945c|Dallas Mavericks 0064b1 bbc4ca 0b1f4b|Denver Nuggets 0e2240 fec524 fec524|Detroit Pistons 1d428a c8102e c8102e
        |Golden State Warriors 1d428a fdb927 fdb927|Houston Rockets ce0e2d W W|Indiana Pacers 0c2340 ffd520 ffd520|Los Angeles Clippers 12173f c8102e W|Los Angeles Lakers fdb927 552583 552583|Memphis Grizzlies 5d76a9 12173f 12173f|Miami Heat K 98002e 98002e|Milwaukee Bucks 00471b eee1c6 eee1c6
        |Minnesota Timberwolves 1d428a 009a44 009a44|New Orleans Pelicans 0c2340 b9975b c8102e|New York Knicks 006bb6 f58426 f58426|Oklahoma City Thunder 007ac1 ef3b24 ef3b24|Orlando Magic 0077c0 K W|Philadelphia 76ers 006bb6 c8102e W|Phoenix Suns 1d1160 e56020 e56020|Portland Trail Blazers K e03a3e e03a3e
        |Sacramento Kings 5a2d81 K K|San Antonio Spurs K c4ced4 c4ced4|Toronto Raptors ce1141 K W|Utah Jazz 4e008e 79a3dc 79a3dc|Washington Wizards 002b5c e31837 W""",
    "nhl": """Anaheim Ducks f05a22 K W|Boston Bruins K ffb81c W|Buffalo Sabres 003087 ffb81c W|Calgary Flames c8102e f1be48 W|Carolina Hurricanes cc0000 K K|Chicago Blackhawks ce1126 K W|Colorado Avalanche 8a2432 236093 W|Columbus Blue Jackets 041e42 c8102e W|Dallas Stars 00693e K W|Detroit Red Wings ce1126 W W
        |Edmonton Oilers 00205b ff4c00 W|Florida Panthers c8102e 041e42 b9975b|Los Angeles Kings K a2aaad W|Minnesota Wild 0e4431 ac1a2e ddc9a3|Montreal Canadiens af1e2d 001e62 W|Nashville Predators ffb81c 041e42 W|New Jersey Devils cc0000 K W|New York Islanders 00539b fc4c02 W|New York Rangers 0038a8 c8102e W
        |Ottawa Senators K c8102e b79257|Philadelphia Flyers e8500a K W|Pittsburgh Penguins K ffb81c ffb81c|San Jose Sharks 00778b K W|Seattle Kraken 001425 96d8d8 c8102e|St. Louis Blues 004f9f ffb81c W|Tampa Bay Lightning 002868 W 002868|Toronto Maple Leafs 00205b W W|Utah Mammoth K 7ab2e0 W|Vancouver Canucks 00205b 046a38 W
        |Vegas Golden Knights b9975b 333f48 W|Washington Capitals c8102e 041e42 W|Winnipeg Jets 041e42 2f6db5 W""",
    "nfl": """Arizona Cardinals 97233f W K|Atlanta Falcons K a71930 W|Baltimore Ravens 241773 K b8912f|Buffalo Bills 00338d c60c30 W|Carolina Panthers K 0085ca 0085ca|Chicago Bears 0b162a c83803 W|Cincinnati Bengals K fb4f14 fb4f14|Cleveland Browns 311d00 ff3c00 W|Dallas Cowboys W 003594 003594|Denver Broncos fb4f14 002244 W
        |Detroit Lions 0076b6 b0b7bc W|Green Bay Packers 203731 ffb612 W|Houston Texans 03202f d0142c W|Indianapolis Colts 013369 W W|Jacksonville Jaguars 006778 K d7a22a|Kansas City Chiefs e31837 ffb81c W|Las Vegas Raiders K a5acaf a5acaf|Los Angeles Chargers 0080c6 ffc20e W|Los Angeles Rams 003594 ffa300 ffa300
        |Miami Dolphins 008e97 fc4c02 W|Minnesota Vikings 4f2683 ffc62f W|New England Patriots 002244 c60c30 b0b7bc|New Orleans Saints K d3bc8d d3bc8d|New York Giants 0b2265 a71930 W|New York Jets 115740 W W|Philadelphia Eagles 004c54 K a5acaf|Pittsburgh Steelers K ffb612 W|San Francisco 49ers aa0000 W b3995d
        |Seattle Seahawks 002244 69be28 69be28|Tampa Bay Buccaneers d50a0a 34302b ff7900|Tennessee Titans 0c2340 4b92db W|Washington Commanders 5a1414 ffb612 ffb612""",
}
SPORT = {"euroleague": "euroleague", "nba": "nba", "nhl": "nhl", "nfl": "nfl"}  # reszta to ligi piłkarskie
PATTERNS = "shvgdbcx"


def _hex(v: str, body: str = "") -> str:
    v = {"W": "ffffff", "K": "141414", "=": body}.get(v, v)
    if len(v) != 6: raise ValueError(f"zły kolor: {v!r}")
    int(v, 16); return "#" + v.lstrip("#")


def _parse(item: str) -> tuple[str, dict]:
    w = item.split(); at = next((i for i, x in enumerate(w) if i >= 4 and x in list(PATTERNS)), None)
    pattern = w[at:] if at else []; w = w[:at] if at else w; name = " ".join(w[:-3]); c1 = _hex(w[-3])
    kit = {"c": [c1, _hex(w[-2], c1[1:]), _hex(w[-1], c1[1:])]}
    if pattern: kit["p"] = [pattern[0], _hex(pattern[1]), int(pattern[2]) if len(pattern) > 2 else 0]
    return name, kit


LEAGUES = {league: dict(_parse(x) for x in raw.split("|")) for league, raw in _RAW.items()}
KITS: dict[str, dict[str, dict]] = {"football": {}, "euroleague": {}, "nba": {}, "nhl": {}, "nfl": {}}
for _league, _teams in LEAGUES.items(): KITS[SPORT.get(_league, "football")].update(_teams)
