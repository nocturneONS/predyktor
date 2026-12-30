"""Nazwy drużyn bukmachera -> nazwy z archiwum. Bez zgadywania: brak pewnego dopasowania = brak prognozy."""
from __future__ import annotations

import re
import unicodedata

# Nazwa z archiwum: inne zapisy (po normalizacji). Zapis identyczny lub różny tylko o FC/AC itp. nie wymaga wpisu.
ALIASES = {
    "B1": {"Cercle Brugge": "cercle brugge ksv", "Club Brugge": "club brugge kv|bruggia", "Genk": "rc genk|krc genk", "Gent": "kaa gent", "Mechelen": "kv mechelen|yellow red mechelen", "Kortrijk": "kv kortrijk",
           "Oud-Heverlee Leuven": "oud heverlee|oh leuven|leuven", "RAAL La Louviere": "la louviere|raal la louviere", "St Truiden": "vv sint truiden|truidense|sint truiden|sint truidense|st truidense|sint truidense vv",
           "St. Gilloise": "saint gilloise|st gilloise|union saint gilloise|union st gilloise|royale union sg|union sg|royale union saint gilloise", "Standard": "st liege|standard liege|standard de liege", "Waregem": "zulte waregem|sv zulte waregem",
           "Lommel SK": "lommel united|lommel", "Westerlo": "kvc westerlo", "Beveren": "kv beveren|sk beveren|waasland beveren", "Antwerp": "royal antwerpia|royal antwerp", "Anderlecht": "rsc anderlecht", "Charleroi": "sporting charleroi|sporting de charleroi|royal charleroi"},
    "D1": {"Bayern Munich": "bayern|bayern monachium|bayern munchen", "Dortmund": "borussia dortmund|bvb", "Ein Frankfurt": "eintracht frankfurt|eintracht", "FC Koln": "1 fc koln|koln|kolonia",
           "Hamburg": "hamburger sv|hsv", "Hoffenheim": "tsg hoffenheim|1899 hoffenheim|tsg 1899 hoffenheim", "Leverkusen": "bayer leverkusen|bayer 04 leverkusen", "M'gladbach": "borussia monchengladbach|monchengladbach|borussia m gladbach|b monchengladbach",
           "Mainz": "mainz 05|1 fsv mainz 05|fsv mainz 05", "Schalke 04": "schalke", "Stuttgart": "vfb stuttgart", "Union Berlin": "1 fc union berlin", "Werder Bremen": "werder|sv werder bremen", "RB Leipzig": "rasenballsport leipzig|lipsk",
           "Augsburg": "fc augsburg", "Freiburg": "sc freiburg", "Elversberg": "sv elversberg|sv 07 elversberg", "Paderborn": "sc paderborn|sc paderborn 07|paderborn 07"},
    "E0": {"Bournemouth": "afc bournemouth", "Brighton": "brighton hove albion|brighton hove|brighton and hove albion", "Coventry": "coventry city", "Hull": "hull city", "Ipswich": "ipswich town", "Leeds": "leeds united|leeds utd",
           "Man City": "manchester city", "Man United": "manchester united|manchester utd|man utd", "Newcastle": "newcastle united|newcastle utd", "Nott'm Forest": "nottingham f|nottingham forest|nottingham|nottm forest",
           "Tottenham": "tottenham hotspur|spurs"},
    "E1": {"Birmingham": "birmingham city", "Blackburn": "blackburn rovers", "Bolton": "bolton wanderers", "Cardiff": "cardiff city", "Charlton": "charlton athletic", "Derby": "derby county", "Lincoln": "lincoln city",
           "Norwich": "norwich city", "Preston": "preston north end", "QPR": "queens park r|q p r|queens park rangers", "Sheffield United": "sheff utd|sheffield utd", "Stoke": "stoke city", "Swansea": "swansea city", "West Brom": "wba|west bromwich albion|west bromwich",
           "West Ham": "west ham united|west ham utd", "Wolves": "wolverhampton|wolverhampton wanderers", "Wrexham": "wrexham afc"},
    "F1": {"Angers": "angers sco", "Auxerre": "aj auxerre", "Brest": "stade brestois|stade brestois 29|stade brest", "Le Havre": "le havre ac|havre", "Le Mans": "le mans fc", "Lens": "rc lens|racing club de lens", "Lille": "lille osc|losc lille|losc",
           "Lyon": "olympique lyon|olympique lyonnais|ol lyon", "Marseille": "olympique marseille|olympique de marseille|marsylia", "Monaco": "as monaco", "Nice": "ogc nice|nicea", "Paris SG": "paris saint germain|psg|paris st germain",
           "Rennes": "stade rennais|stade rennes|stade rennais fc", "Strasbourg": "rc strasbourg|racing strasbourg|rc strasbourg alsace", "Troyes": "estac troyes|es troyes ac", "Toulouse": "toulouse fc"},
    "G1": {"AEK": "aek ateny|aek athens", "Aris": "aris saloniki|aris thessaloniki", "Asteras Tripolis": "asteras tripoli|asteras aktor|asteras", "Atromitos": "atromitos ateny|atromitos athens", "Iraklis": "iraklis saloniki|iraklis thessaloniki",
           "Kifisia": "ae kifisia|kifisias", "Levadeiakos": "apo levadeiakos|levadiakos", "OFI Crete": "ofi|ofi kreta", "Olympiakos": "olympiacos pireus|olympiacos|olympiakos pireus|olympiacos piraeus|olympiakos piraeus", "PAOK": "paok saloniki|paok thessaloniki",
           "Panathinaikos": "panathinaikos ateny", "Volos NFC": "volos|nfc volos|volos nps"},
    "I1": {"Atalanta": "atalanta bergamo|atalanta bc", "Como": "como 1907", "Fiorentina": "acf fiorentina", "Inter": "inter mediolan|internazionale|inter milan", "Juventus": "juventus turyn", "Lazio": "ss lazio|lazio rzym", "Milan": "ac milan",
           "Napoli": "ssc napoli", "Parma": "parma calcio|parma calcio 1913", "Roma": "as roma", "Lecce": "us lecce", "Sassuolo": "us sassuolo", "Torino": "torino fc"},
    "N1": {"AZ Alkmaar": "az", "Ajax": "ajax amsterdam|afc ajax", "Cambuur": "sc cambuur|cambuur leeuwarden|sc cambuur leeuwarden", "Den Haag": "ado den haag", "Feyenoord": "feyenoord rotterdam", "For Sittard": "fortuna sittard", "Groningen": "fc groningen",
           "Heerenveen": "sc heerenveen", "Nijmegen": "nec nijmegen|nec|n e c nijmegen", "PSV Eindhoven": "psv", "Excelsior": "excelsior rotterdam|sbv excelsior", "Telstar": "sc telstar|telstar 1963", "Twente": "fc twente|twente enschede", "Utrecht": "fc utrecht",
           "Zwolle": "pec zwolle", "Willem II": "willem ii tilburg", "Sparta Rotterdam": "sparta"},
    "P1": {"Academico Viseu": "academico de viseu|ac viseu", "Alverca": "alverca futebol|fc alverca sad|fc alverca", "Benfica": "sl benfica|benfica lizbona", "Casa Pia": "casa pia atletico|casa pia ac|casa pia lizbona", "Estoril": "estoril praia|gd estoril praia", "Estrela": "estrela amadora|estrela da amadora|cf estrela amadora",
           "Guimaraes": "vitoria guimaraes|vitoria sc|vitoria de guimaraes", "Maritimo": "maritimo madeira|cs maritimo|maritimo funchal", "Nacional": "nacional da madeira|cd nacional madeira|cd nacional|nacional madeira|nacional funchal", "Porto": "fc porto", "Santa Clara": "cd santa clara", "Sp Braga": "sporting braga|braga|sc braga",
           "Sp Lisbon": "sporting portugal|sporting l|sporting|sporting cp|sporting lizbona|sporting lisbon"},
    "SC0": {"Dundee": "dundee fc", "Dundee United": "dundee utd", "Hearts": "hearts of midlothian|heart of midlothian", "Hibernian": "hibernian edinburgh|hibs", "Rangers": "glasgow rangers|rangers glasgow", "Celtic": "celtic glasgow", "St Johnstone": "saint johnstone", "St Mirren": "saint mirren"},
    "SP1": {"Alaves": "deportivo alaves", "Ath Bilbao": "athletic bilbao|athletic club|athletic", "Ath Madrid": "atletico madryt|atletico madrid|atl madryt|atletico", "Barcelona": "fc barcelona", "Betis": "real betis|betis sewilla|real betis sewilla", "Celta": "celta vigo|rc celta|rc celta vigo",
            "Espanol": "espanyol|espanyol barcelona|rcd espanyol", "Getafe": "getafe cf", "La Coruna": "deportivo la coruna|deportivo|deportivo a coruna|deportivo coruna", "Levante": "levante ud|ud levante", "Real Madrid": "real madryt", "Santander": "racing santander|racing de santander", "Sevilla": "sevilla fc|fc sevilla",
            "Sociedad": "real sociedad|real sociedad san sebastian", "Valencia": "valencia cf", "Vallecano": "rayo vallecano", "Villarreal": "villarreal cf", "Osasuna": "ca osasuna|osasuna pampeluna", "Malaga": "malaga cf"},
    "T1": {"Amedspor": "amed|amed sk|amed sfk|amed sportif", "Besiktas": "besiktas jk|besiktas stambul|besiktas istanbul", "Buyuksehyr": "istanbul basaksehir|basaksehir|basaksehir fk|basaksehir istanbul", "Corum": "corum fk|corumspor", "Erzurumspor": "erzurumspor fk|bb erzurumspor",
           "Fenerbahce": "fenerbahce stambul|fenerbahce istanbul", "Galatasaray": "galatasaray stambul|galatasaray istanbul", "Gaziantep": "gaziantep fk|gaziantep bb", "Goztep": "goztepe|goztepe izmir", "Kasimpasa": "kasimpasa sk|kasimpasa istanbul", "Rizespor": "caykur rizespor",
           "Alanyaspor": "corendon alanyaspor", "Konyaspor": "tumosan konyaspor", "Genclerbirligi": "genclerbirligi ankara", "Eyupspor": "ikas eyupspor"},
    # „los angeles” pasuje też do Los Angeles FC, więc jako niejednoznaczne wypada. Oferty jeszcze nie ma (sezon od 19.02.2027): zapisy przewidziane z góry, nieznane wypisze football.daily.
    "MLS": {"Atlanta Utd": "atlanta united", "CF Montreal": "montreal impact|montreal|cf montreal", "Charlotte": "charlotte fc", "Chicago Fire": "chicago fire fc", "Columbus Crew": "columbus crew sc|columbus", "DC United": "d c united|washington dc united",
            "FC Cincinnati": "cincinnati", "FC Dallas": "dallas", "Houston Dynamo": "houston dynamo fc|houston", "Inter Miami": "inter miami cf|miami", "Los Angeles FC": "lafc|los angeles football club", "Los Angeles Galaxy": "la galaxy|l a galaxy|los angeles", "Minnesota United": "minnesota united fc|minnesota",
            "Nashville SC": "nashville", "New England Revolution": "new england rev|new england", "New York City": "new york city fc|nycfc|nyc fc", "New York Red Bulls": "red bull new york|ny red bulls|new york rb", "Orlando City": "orlando city sc|orlando", "Philadelphia Union": "philadelphia",
            "Portland Timbers": "portland", "Real Salt Lake": "salt lake|rsl", "San Diego FC": "san diego", "San Jose Earthquakes": "san jose", "Seattle Sounders": "seattle sounders fc|seattle", "Sporting Kansas City": "sporting kc|kansas city", "St. Louis City": "st louis city sc|saint louis city|saint louis city sc|st louis",
            "Toronto FC": "toronto", "Vancouver Whitecaps": "vancouver whitecaps fc|vancouver", "Austin FC": "austin", "Colorado Rapids": "colorado"},
}
NOISE = {"fc", "cf", "afc", "sc", "ac"}
LETTERS = str.maketrans({"ł": "l", "ø": "o", "ı": "i", "ß": "ss", "æ": "ae"})


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", str(s).lower().translate(LETTERS))
    s = "".join(c for c in s if not unicodedata.combining(c))
    return " ".join(re.sub(r"[^a-z0-9]+", " ", s.replace("'", "")).split())


def short(s: str) -> str:
    return " ".join(w for w in norm(s).split() if w not in NOISE)


def index(league: str, teams) -> dict[str, str]:
    """Każdy zapis -> jedna drużyna. Zapis pasujący do dwóch drużyn jest usuwany."""
    out, clash = {}, set()
    for t in sorted(teams):
        for key in {norm(t), short(t), *(k for a in ALIASES.get(league, {}).get(t, "").split("|") if a for k in (norm(a), short(a)))}:
            if key and out.setdefault(key, t) != t:
                clash.add(key)
    return {k: v for k, v in out.items() if k not in clash}


def match(ix: dict[str, str], name: str) -> str | None:
    return ix.get(norm(name)) or ix.get(short(name))
