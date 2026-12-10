"""Official ATP/WTA result ingestion and idempotent prediction settlement."""
from __future__ import annotations

import json
import logging
import re
import unicodedata
from datetime import date, datetime, timedelta, timezone
from html.parser import HTMLParser
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urljoin
from urllib.request import Request, urlopen

from psycopg.types.json import Jsonb

LOG = logging.getLogger("predyktor.settlement")
ATP_ROOT = "https://www.atptour.com"
WTA_API = "https://api.wtatennis.com"
LOOKBACK_DAYS = 14
MIN_HOURS_AFTER_KICKOFF = 6
MAX_ATP_EVENT_PAGES_PER_PREDICTION = 6


class SourceUnavailable(RuntimeError):
    pass


class Node:
    def __init__(self, tag: str, attrs: dict[str, str] | None = None):
        self.tag = tag
        self.attrs = attrs or {}
        self.children: list[Node | str] = []
        self.parent: Node | None = None

    def text(self) -> str:
        return " ".join(
            part if isinstance(part, str) else part.text()
            for part in self.children
        ).strip()

    def walk(self):
        yield self
        for child in self.children:
            if isinstance(child, Node):
                yield from child.walk()


class TreeParser(HTMLParser):
    VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input",
            "link", "meta", "param", "source", "track", "wbr"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node("root")
        self.stack = [self.root]

    def handle_starttag(self, tag, attrs):
        node = Node(tag, dict(attrs))
        node.parent = self.stack[-1]
        self.stack[-1].children.append(node)
        if tag not in self.VOID:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in self.VOID:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        for index in range(len(self.stack) - 1, 0, -1):
            if self.stack[index].tag == tag:
                del self.stack[index:]
                return

    def handle_data(self, data):
        if data and self.stack:
            self.stack[-1].children.append(data)


def classes(node: Node) -> set[str]:
    return set((node.attrs.get("class") or "").split())


def descendants(node: Node, *, tag: str | None = None, cls: str | None = None) -> list[Node]:
    found = []
    for item in node.walk():
        if tag and item.tag != tag:
            continue
        if cls and cls not in classes(item):
            continue
        found.append(item)
    return found


def normalize_name(value: object) -> str:
    raw = unicodedata.normalize("NFKD", str(value or ""))
    raw = "".join(ch for ch in raw if not unicodedata.combining(ch)).casefold()
    raw = raw.translate(str.maketrans({"ł": "l", "ø": "o", "đ": "d", "ß": "ss", "æ": "ae", "œ": "oe"}))
    raw = raw.replace("’", "'")
    return " ".join(re.sub(r"[^a-z0-9]+", " ", raw).split())


def parse_score_sets(score: object) -> tuple[int, int] | None:
    raw = str(score or "").strip()
    if not raw or re.search(r"\b(ret|retired|retirement|walkover|w\.?o\.?|abandoned|cancelled|canceled)\b", raw, re.I):
        return None
    pairs = re.findall(r"(?<!\d)(\d{1,2})\s*[-:]\s*(\d{1,2})(?!\d)", raw)
    if not pairs:
        return None
    a = b = 0
    for left, right in pairs:
        x, y = int(left), int(right)
        if x == y:
            continue
        if (x >= 6 and x - y >= 2) or (x == 7 and y in (5, 6)):
            a += 1
        elif (y >= 6 and y - x >= 2) or (y == 7 and x in (5, 6)):
            b += 1
    return (a, b) if a != b else None


def completed_score(score: tuple[int, int] | None, best_of: int, *, next_gen: bool = False) -> bool:
    if not score or best_of not in (3, 5):
        return False
    a, b = score
    if next_gen:
        # Next Gen matches are best-of-five sets: first to three sets wins.
        return ((a == 3 and b < 3) or (b == 3 and a < 3)) and a + b <= 5
    required = best_of // 2 + 1
    return ((a == required and b < required) or (b == required and a < required)) and a + b <= best_of


def parse_next_gen_score_sets(score: object) -> tuple[int, int] | None:
    raw = str(score or "").strip()
    if not raw or re.search(r"\b(ret|retired|retirement|walkover|w\.?o\.?|abandoned|cancelled|canceled)\b", raw, re.I):
        return None
    # Tiebreak points are commonly appended in parentheses, e.g.
    # 4-3(7-5). Remove those annotations before counting sets so 7-5
    # is never mistaken for another set.
    set_score_text = re.sub(r"\([^)]*\)", " ", raw)
    pairs = re.findall(r"(?<!\d)(\d{1,2})\s*[-:]\s*(\d{1,2})(?!\d)", set_score_text)
    if not pairs:
        return None
    a = b = 0
    for left, right in pairs:
        x, y = int(left), int(right)
        if x == 4 and y <= 3:
            a += 1
        elif y == 4 and x <= 3:
            b += 1
    return (a, b) if a != b else None


def fetch_text(url: str, *, origin: str | None = None) -> str:
    headers = {
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36",
        "Accept": "application/json,text/html,application/xhtml+xml,*/*",
        "Accept-Language": "en-US,en;q=0.9",
    }
    if origin:
        headers["Origin"] = origin
        headers["Referer"] = origin + "/"
    else:
        headers["Referer"] = ATP_ROOT + "/"
        headers["Sec-Fetch-Site"] = "same-origin"
    request = Request(url, headers=headers)
    try:
        with urlopen(request, timeout=25) as response:
            status = getattr(response, "status", 200)
            if status != 200:
                raise SourceUnavailable(f"HTTP {status}: {url}")
            return response.read().decode("utf-8", errors="replace")
    except (HTTPError, URLError, TimeoutError, OSError) as exc:
        raise SourceUnavailable(f"Official results request failed for {url}: {exc}") from exc


def _wta_name(match: dict, side: str) -> str:
    first = str(match.get(f"PlayerNameFirst{side}") or "").strip()
    last = str(match.get(f"PlayerNameLast{side}") or "").strip()
    return " ".join(part for part in (first, last) if part)


def fetch_wta_results(start_date: date, end_date: date) -> list[dict]:
    # API timestamps and scheduled kickoff timestamps can fall on adjacent UTC/local dates.
    query_start = start_date - timedelta(days=1)
    query_end = end_date + timedelta(days=1)
    params = urlencode({
        "page": 0, "pageSize": 100, "excludeLevels": "ITF",
        "from": query_start.isoformat(), "to": query_end.isoformat(),
    })
    url = f"{WTA_API}/tennis/tournaments/?{params}"
    payload = json.loads(fetch_text(url, origin="https://www.wtatennis.com"))
    tournaments = list(payload.get("content") or [])
    page_info = payload.get("pageInfo") or {}
    pages = max(1, int(page_info.get("numPages") or 1))
    for page in range(1, pages):
        page_params = urlencode({
            "page": page, "pageSize": 100, "excludeLevels": "ITF",
            "from": query_start.isoformat(), "to": query_end.isoformat(),
        })
        page_payload = json.loads(fetch_text(
            f"{WTA_API}/tennis/tournaments/?{page_params}",
            origin="https://www.wtatennis.com",
        ))
        tournaments.extend(page_payload.get("content") or [])

    results: list[dict] = []
    seen: set[tuple[str, str, str]] = set()
    for tournament in tournaments:
        group = tournament.get("tournamentGroup") or {}
        event_id = str(group.get("id") or tournament.get("liveScoringId") or "")
        year = str(tournament.get("year") or "")
        if not event_id or not year:
            continue
        match_params = urlencode({"from": start_date.isoformat(), "to": end_date.isoformat()})
        match_url = f"{WTA_API}/tennis/tournaments/{event_id}/{year}/matches?{match_params}"
        match_payload = json.loads(fetch_text(match_url, origin="https://www.wtatennis.com"))
        for match in match_payload.get("matches") or []:
            if str(match.get("DrawMatchType") or "").upper() != "S":
                continue
            if str(match.get("MatchState") or "").upper() != "F":
                continue
            stamp = str(match.get("MatchTimeStamp") or "")
            try:
                match_date = datetime.fromisoformat(stamp.replace("Z", "+00:00")).date()
            except ValueError:
                continue
            player_a, player_b = _wta_name(match, "A"), _wta_name(match, "B")
            if not player_a or not player_b:
                continue
            source_id = f"WTA:{event_id}:{year}:{match.get('MatchID') or ''}"
            key = (source_id, match_date.isoformat(), normalize_name(player_a) + "|" + normalize_name(player_b))
            if key in seen:
                continue
            seen.add(key)
            winner_code = str(match.get("Winner") or "")
            winner_side = "A" if winner_code == "2" else "B" if winner_code == "3" else None
            score_raw = str(match.get("ScoreString") or "").strip()
            result_text = str(match.get("ResultString") or "")
            combined = f"{score_raw} {result_text}".casefold()
            result_type = "regular"
            if re.search(r"\b(w\.?o\.?|walkover|walk-over)\b", combined):
                result_type = "walkover"
            elif re.search(r"\b(ret|retired|retirement)\b", combined):
                result_type = "retirement"
            elif re.search(r"\b(abandoned|cancelled|canceled|suspended|interrupted)\b", combined):
                result_type = "interrupted"
            score = parse_score_sets(score_raw) if result_type == "regular" else None
            results.append({
                "tour": "WTA", "match_date": match_date,
                "player_a": player_a, "player_b": player_b,
                "winner_side": winner_side, "score_raw": score_raw,
                "set_score_a": score[0] if score else None,
                "set_score_b": score[1] if score else None,
                "result_type": result_type, "source": "WTA",
                "source_match_id": source_id, "source_url": match_url,
                "source_status": str(match.get("MatchState") or ""),
                "tournament": tournament.get("title") or group.get("name"),
            })
    return results


def _parse_month(value: str) -> int | None:
    try:
        return datetime.strptime(value[:3].title(), "%b").month
    except ValueError:
        return None


def parse_tournament_date_range(text: str, fallback_year: int) -> tuple[date, date] | None:
    pattern = re.compile(
        r"(?P<d1>\d{1,2})(?:\s+(?P<m1>[A-Za-z]+))?,?\s*(?P<y1>\d{4})?"
        r"\s*[-–]\s*(?P<d2>\d{1,2})\s+(?P<m2>[A-Za-z]+),?\s*(?P<y2>\d{4})",
        re.I,
    )
    match = pattern.search(text)
    if not match:
        return None
    month2 = _parse_month(match.group("m2"))
    month1 = _parse_month(match.group("m1") or match.group("m2"))
    if not month1 or not month2:
        return None
    year2 = int(match.group("y2") or fallback_year)
    year1 = int(match.group("y1") or year2)
    try:
        start = date(year1, month1, int(match.group("d1")))
        end = date(year2, month2, int(match.group("d2")))
    except ValueError:
        return None
    if end < start and not match.group("y1"):
        try:
            start = date(year2 - 1, month1, int(match.group("d1")))
        except ValueError:
            return None
    return start, end


def parse_atp_archive_cards(html: str, year: int) -> list[dict]:
    parser = TreeParser()
    parser.feed(html)
    cards = []
    pattern = re.compile(r"/en/scores/archive/([^/]+)/(\d+)/(\d{4})/results", re.I)
    for anchor in descendants(parser.root, tag="a"):
        href = anchor.attrs.get("href") or ""
        match = pattern.search(href)
        if not match:
            continue
        slug, event_id, event_year = match.groups()
        parent = anchor.parent
        card_text = ""
        fallback_text = ""
        while parent:
            candidate = parent.text()
            if len(candidate) >= 45 and re.search(r"\bResults\b", candidate, re.I):
                if not fallback_text:
                    fallback_text = candidate
                if parse_tournament_date_range(candidate, year):
                    card_text = candidate
                    break
            parent = parent.parent
        if not card_text:
            card_text = fallback_text or anchor.text()
        date_range = parse_tournament_date_range(card_text, year)
        cards.append({
            "slug": slug, "event_id": event_id, "year": int(event_year),
            "url": urljoin(ATP_ROOT, href), "text": card_text,
            "date_start": date_range[0] if date_range else None,
            "date_end": date_range[1] if date_range else None,
        })
    # The same Results link can be present in hidden and visible responsive cards.
    unique = {}
    for card in cards:
        unique[card["url"]] = card
    return list(unique.values())


def parse_atp_current_event_cards(html: str, year: int) -> list[dict]:
    """Extract event-specific results pages linked from ATP's current scores hub.

    Active tournaments are not necessarily listed in Results Archive yet. The
    current scores hub links to /scores/current/<slug>/<event-id>/results.
    """
    parser = TreeParser()
    parser.feed(html)
    pattern = re.compile(
        r"/en/scores/current/([^/]+)/(\d+)/(?:results|daily-schedule)(?:[?#].*)?$",
        re.I,
    )
    cards = []
    for anchor in descendants(parser.root, tag="a"):
        href = anchor.attrs.get("href") or ""
        match = pattern.search(href)
        if not match:
            continue
        slug, event_id = match.groups()
        parent = anchor.parent
        card_text = ""
        fallback_text = ""
        while parent:
            candidate = parent.text()
            if len(candidate) >= 20:
                if not fallback_text:
                    fallback_text = candidate
                if parse_tournament_date_range(candidate, year):
                    card_text = candidate
                    break
            parent = parent.parent
        card_text = card_text or fallback_text or anchor.text() or slug.replace("-", " ")
        date_range = parse_tournament_date_range(card_text, year)
        results_url = urljoin(ATP_ROOT, f"/en/scores/current/{slug}/{event_id}/results")
        cards.append({
            "slug": slug, "event_id": event_id, "year": year,
            "url": results_url, "text": card_text,
            "date_start": date_range[0] if date_range else None,
            "date_end": date_range[1] if date_range else None,
        })
    unique = {card["url"]: card for card in cards}
    return list(unique.values())


CITY_ALIASES = {
    "kopenhaga": "copenhagen", "monachium": "munich", "rzym": "rome",
    "londyn": "london", "paryz": "paris", "madryt": "madrid",
    "wieden": "vienna", "genewa": "geneva", "dubaj": "dubai",
    "nowy jork": "new york", "rio de janeiro": "rio de janeiro",
}


def _tournament_tokens(value: str) -> set[str]:
    normalized = normalize_name(value)
    for local, english in CITY_ALIASES.items():
        normalized = normalized.replace(local, english)
    ignored = {
        "atp", "m", "ch", "chall", "challenger", "tour", "singiel",
        "kwalifikacje", "qualifying", "qualification", "qualifications",
        "main", "draw", "results", "tennis",
    }
    return {
        token for token in normalized.split()
        if len(token) >= 3 and token not in ignored and not token.isdigit()
    }


def tournament_name_matches(
    prediction_name: str,
    card_text: str,
    card_slug: str | None = None,
) -> bool:
    """Match an ATP event by its city, not by a fragile tournament title.

    Prediction feeds use localized/short labels (e.g. "Kopenhaga"), while
    ATP URLs use stable English city slugs (e.g. "copenhagen"). The exact
    player pair and date are checked separately before any result is settled.
    """
    target_tokens = _tournament_tokens(prediction_name)
    card_tokens = _tournament_tokens(f"{card_text} {card_slug or ''}")
    if not target_tokens:
        return False
    return bool(target_tokens & card_tokens)


def parse_atp_day(text: str) -> date | None:
    match = re.search(
        r"\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,?\s+(\d{1,2})\s+([A-Za-z]+),?\s+(\d{4})",
        text, re.I,
    )
    if not match:
        match = re.search(r"\b(\d{1,2})\s+([A-Za-z]+),?\s+(\d{4})\b", text)
    if not match:
        return None
    month = _parse_month(match.group(2))
    if not month:
        return None
    try:
        return date(int(match.group(3)), month, int(match.group(1)))
    except ValueError:
        return None


def _parse_atp_match(node: Node, match_date: date, tour: str, event_id: str, year: int, page_url: str) -> dict | None:
    sides = descendants(node, cls="stats-item")
    if len(sides) != 2:
        return None

    players = []
    winner_side = None
    for index, side in enumerate(sides):
        links = [
            item for item in descendants(side, tag="a")
            if "/players/" in (item.attrs.get("href") or "")
        ]
        # Singles cards have exactly one player profile per side; doubles have two.
        if len(links) != 1:
            return None
        name = links[0].text()
        if not name or "/" in name:
            return None
        players.append(name)
        if any("winner" in classes(item) for item in side.walk()):
            winner_side = "A" if index == 0 else "B"

    notes_nodes = descendants(node, cls="match-notes")
    notes = notes_nodes[0].text() if notes_nodes else node.text()
    lower = notes.casefold()
    if re.search(r"\b(w\.?o\.?|walkover|walk-over)\b", lower):
        result_type = "walkover"
    elif re.search(r"\b(ret|retired|retirement)\b", lower):
        result_type = "retirement"
    elif re.search(r"\b(abandoned|cancelled|canceled|suspended|interrupted|defaulted)\b", lower):
        result_type = "interrupted"
    else:
        result_type = "regular"

    # Current ATP pages also contain live score cards. Only a match-completion
    # statement is accepted as a regular final result.
    if result_type == "regular" and not re.search(r"\bwins the match\b", lower):
        return None

    score_match = re.search(r"wins the match\s+(.+?)(?:\s*\.)?$", notes, re.I)
    score_raw = score_match.group(1).strip() if score_match else ""
    if not score_raw:
        score_raw = " ".join(
            item.text() for side in sides for item in descendants(side, cls="score-item")
        ).strip()
    slug_match = re.search(r"/scores/(?:archive|current)/([^/]+)/", page_url, re.I)
    tournament_slug = slug_match.group(1) if slug_match else None
    is_next_gen = bool(tournament_slug and "next-gen" in tournament_slug.casefold())
    if result_type == "regular" and is_next_gen:
        score = parse_next_gen_score_sets(score_raw)
    else:
        score = parse_score_sets(score_raw) if result_type == "regular" else None

    stats_links = [
        item.attrs.get("href") or ""
        for item in descendants(node, tag="a")
        if "stats-centre" in (item.attrs.get("href") or "")
    ]
    match_code = ""
    if stats_links:
        found = re.search(r"/(\d{4})/(\d+)/([a-z0-9]+)(?:\?|$)", stats_links[0], re.I)
        if found:
            match_code = found.group(3)
    source_id = f"ATP:{event_id}:{year}:{match_code or normalize_name(players[0]) + ':' + normalize_name(players[1])}"
    return {
        "tour": tour, "match_date": match_date,
        "player_a": players[0], "player_b": players[1],
        "winner_side": winner_side, "score_raw": score_raw,
        "set_score_a": score[0] if score else None,
        "set_score_b": score[1] if score else None,
        "result_type": result_type, "source": "ATP",
        "source_match_id": source_id, "source_url": page_url,
        "source_status": "final" if winner_side else "unknown",
        "tournament": event_id, "tournament_slug": tournament_slug,
    }


def parse_atp_results_page(html: str, tour: str, event_id: str, year: int, page_url: str) -> list[dict]:
    parser = TreeParser()
    parser.feed(html)
    results = []

    current_date: date | None = None

    def visit(node: Node):
        nonlocal current_date
        node_text = node.text()
        is_date_label = (
            node.tag in {"h1", "h2", "h3", "h4", "h5", "h6"}
            or bool({"day", "date"} & classes(node))
            or (len(node_text) <= 100 and parse_atp_day(node_text) is not None)
        )
        if is_date_label:
            parsed_date = parse_atp_day(node_text)
            if parsed_date:
                current_date = parsed_date
        if node.tag == "div" and "match" in classes(node):
            if current_date:
                parsed = _parse_atp_match(node, current_date, tour, event_id, year, page_url)
                if parsed:
                    results.append(parsed)
            return
        for child in node.children:
            if isinstance(child, Node):
                visit(child)

    visit(parser.root)
    match_cards = [
        node for node in descendants(parser.root)
        if node.tag == "div" and "match" in classes(node)
    ]
    singles_cards = []
    for node in match_cards:
        sides = descendants(node, cls="stats-item")
        if len(sides) != 2:
            continue
        player_counts = [
            sum(1 for item in descendants(side, tag="a")
                if "/players/" in (item.attrs.get("href") or ""))
            for side in sides
        ]
        if player_counts == [1, 1]:
            singles_cards.append(node)
    if singles_cards and not results:
        raise SourceUnavailable(
            "ATP results page contains singles cards, but no dated singles results could be parsed"
        )
    return results


def fetch_atp_results(predictions: list[dict], tour: str) -> list[dict]:
    if not predictions:
        return []
    all_results: list[dict] = []
    page_cache: dict[str, list[dict]] = {}
    archive_cache: dict[int, list[dict]] = {}
    current_event_cache: dict[int, list[dict]] = {}
    tournament_type = "ch" if tour == "CHALLENGER" else "atpgs"

    for prediction in predictions:
        kickoff = prediction["kickoff_utc"]
        match_date = kickoff.date() if isinstance(kickoff, datetime) else date.fromisoformat(str(kickoff)[:10])
        year = match_date.year
        if year not in archive_cache:
            archive_url = f"{ATP_ROOT}/en/scores/results-archive?{urlencode({'tournamentType': tournament_type, 'year': year})}"
            archive_html = fetch_text(archive_url)
            archive_cache[year] = parse_atp_archive_cards(archive_html, year)
            if not archive_cache[year]:
                raise SourceUnavailable(f"ATP {tour} archive returned no tournament result links for {year}")
            if not any(card.get("date_start") and card.get("date_end") for card in archive_cache[year]):
                raise SourceUnavailable(f"ATP {tour} archive dates could not be parsed for {year}")

        candidates = []
        for card in archive_cache[year]:
            start, end = card.get("date_start"), card.get("date_end")
            if start and end and not (start - timedelta(days=1) <= match_date <= end + timedelta(days=1)):
                continue
            if not tournament_name_matches(str(prediction.get("tourney_name") or ""), card["text"], card.get("slug")):
                continue
            candidates.append(card)

        # Always merge the current-scores hub with the archive. During an
        # ongoing tournament the archive can already expose a matching event
        # card but its results page is stale/incomplete; using the hub only as
        # a fallback silently suppresses the current official results.
        if year not in current_event_cache:
            try:
                hub_url = f"{ATP_ROOT}/en/scores/current"
                hub_html = fetch_text(hub_url)
                current_event_cache[year] = parse_atp_current_event_cards(hub_html, year)
            except SourceUnavailable as exc:
                LOG.info("ATP current scores hub unavailable for %s: %s", tour, exc)
                current_event_cache[year] = []
        for card in current_event_cache[year]:
            start, end = card.get("date_start"), card.get("date_end")
            if start and end and not (start - timedelta(days=1) <= match_date <= end + timedelta(days=1)):
                continue
            if tournament_name_matches(str(prediction.get("tourney_name") or ""), card["text"], card.get("slug")):
                candidates.append(card)
        candidates = list({card["url"]: card for card in candidates}.values())

        # If a localized label still cannot be mapped, keep the conservative
        # small same-week fallback; exact player-pair/date matching follows.
        if not candidates:
            same_week = [
                card for card in archive_cache[year]
                if card.get("date_start") and card.get("date_end")
                and card["date_start"] - timedelta(days=1) <= match_date <= card["date_end"] + timedelta(days=1)
            ]
            if len(same_week) <= MAX_ATP_EVENT_PAGES_PER_PREDICTION:
                candidates = same_week

        for card in candidates[:MAX_ATP_EVENT_PAGES_PER_PREDICTION]:
            page_url = card["url"]
            if page_url not in page_cache:
                page_html = fetch_text(page_url)
                page_cache[page_url] = parse_atp_results_page(
                    page_html, tour, card["event_id"], year, page_url
                )
            all_results.extend(page_cache[page_url])
    # Deduplicate the same official match fetched for multiple predictions.
    unique = {}
    for result in all_results:
        unique[result["source_match_id"]] = result
    return list(unique.values())


def _player_surname(value: object) -> str:
    # Ignore initials at either end: feeds variously emit "A. Player",
    # "Player A." and "Surname Givenname". The last substantive token is
    # the stable surname key for the constrained event/date lookup.
    tokens = [token for token in normalize_name(value).split() if len(token) > 1]
    return tokens[-1] if tokens else ""


def _same_player_pair(
    prediction: dict,
    result: dict,
    *,
    allow_surname_fallback: bool = True,
) -> bool:
    predicted = (
        normalize_name(prediction["player_a"]),
        normalize_name(prediction["player_b"]),
    )
    official = (
        normalize_name(result["player_a"]),
        normalize_name(result["player_b"]),
    )
    if predicted == official or predicted == official[::-1]:
        return True

    # Fallback for abbreviated and differently ordered feed names. This is
    # deliberately surname-only, but it is used only after event selection
    # by city/tour and a +/-1 day date window. Settlement still requires
    # exactly one candidate across all fetched official match cards.
    if not allow_surname_fallback:
        return False
    # Provider and canonical records do not use a consistent name order:
    # some are "Given Surname", others "Surname Given". Compare substantive
    # tokens rather than assuming the final token is always the surname.
    # This fallback is only enabled after the tournament/date scope above;
    # settlement still requires exactly one candidate across all fetched pages.
    def substantive_tokens(value: object) -> set[str]:
        return {token for token in normalize_name(value).split() if len(token) > 1}

    def same_player(left: object, right: object) -> bool:
        left_tokens, right_tokens = substantive_tokens(left), substantive_tokens(right)
        return bool(left_tokens and right_tokens and left_tokens.intersection(right_tokens))

    direct = same_player(prediction["player_a"], result["player_a"]) and same_player(
        prediction["player_b"], result["player_b"]
    )
    reverse = same_player(prediction["player_a"], result["player_b"]) and same_player(
        prediction["player_b"], result["player_a"]
    )
    return direct or reverse


def find_match_candidates(prediction: dict, official_results: list[dict]) -> list[dict]:
    kickoff = prediction["kickoff_utc"]
    match_date = kickoff.date() if isinstance(kickoff, datetime) else date.fromisoformat(str(kickoff)[:10])
    candidates = []
    for result in official_results:
        # ATP archive dates are venue-local; WTA API timestamps are UTC. The
        # city/tour-scoped source lookup plus surname pair makes a one-day
        # boundary tolerance safe while avoiding fuzzy player-name matching.
        if abs((result["match_date"] - match_date).days) > 1:
            continue
        tournament_slug = result.get("tournament_slug")
        if tournament_slug and not tournament_name_matches(
            str(prediction.get("tourney_name") or ""),
            str(result.get("tournament") or ""),
            tournament_slug,
        ):
            continue
        # Surname-only matching is permitted only for ATP pages whose city
        # slug has been checked above. WTA remains exact-name only.
        allow_surname_fallback = result.get("tour") != "WTA" and bool(tournament_slug)
        if _same_player_pair(
            prediction, result,
            allow_surname_fallback=allow_surname_fallback,
        ):
            candidates.append(result)
    return candidates


def _oriented_result(prediction: dict, result: dict) -> dict:
    same_order = normalize_name(prediction["player_a"]) == normalize_name(result["player_a"])
    winner_side = result.get("winner_side")
    if not same_order and winner_side in ("A", "B"):
        winner_side = "B" if winner_side == "A" else "A"
    winner_name = None
    if winner_side == "A":
        winner_name = prediction["player_a"]
    elif winner_side == "B":
        winner_name = prediction["player_b"]
    return {**result, "winner_side": winner_side, "winner_name": winner_name}


def _settlement_relation(model_correct: bool, market_correct: bool) -> str:
    if model_correct and market_correct:
        return "both_correct"
    if model_correct:
        return "model_only_correct"
    if market_correct:
        return "market_only_correct"
    return "both_wrong"


def _record_unresolved(conn, prediction: dict, reason: str, candidates: list[dict]) -> None:
    summary = [{
        "source": item.get("source"),
        "source_match_id": item.get("source_match_id"),
        "date": item.get("match_date").isoformat() if item.get("match_date") else None,
        "player_a": item.get("player_a"), "player_b": item.get("player_b"),
        "score_raw": item.get("score_raw"),
    } for item in candidates[:10]]
    with conn.cursor() as cur:
        cur.execute(
            """UPDATE predictions
               SET status='unresolved', settlement_attempts=settlement_attempts+1,
                   settlement_reason=%s, last_checked_at=now(), updated_at=now()
               WHERE id=%s AND status IN ('pending','unresolved')""",
            (reason, prediction["id"]),
        )
        cur.execute(
            """INSERT INTO settlement_checks(prediction_id,reason,candidate_count,candidate_summary)
               VALUES (%s,%s,%s,%s)""",
            (prediction["id"], reason, len(candidates), Jsonb(summary)),
        )


def _apply_official_result(conn, prediction: dict, result: dict) -> str:
    oriented = _oriented_result(prediction, result)
    result_type = oriented["result_type"]
    status = "settled" if result_type == "regular" else "void" if result_type in ("walkover", "retirement", "cancelled") else "unresolved"
    score_a, score_b = oriented.get("set_score_a"), oriented.get("set_score_b")
    best_of = int(prediction.get("best_of") or 3)

    if status == "settled" and oriented.get("winner_side") not in ("A", "B"):
        _record_unresolved(conn, prediction, "official_winner_missing", [result])
        return "unresolved"

    next_gen = "next gen" in str(prediction.get("tourney_name") or "").casefold()
    if status == "settled" and next_gen and (score_a is None or score_b is None):
        next_score = parse_next_gen_score_sets(oriented.get("score_raw"))
        if next_score:
            score_a, score_b = next_score
            oriented["set_score_a"], oriented["set_score_b"] = score_a, score_b
    if status == "settled" and not completed_score(
        (score_a, score_b) if score_a is not None and score_b is not None else None,
        best_of,
        next_gen=next_gen,
    ):
        _record_unresolved(conn, prediction, "official_score_incomplete", [result])
        return "unresolved"

    model_correct = market_correct = None
    relation = None
    if status == "settled" and oriented.get("winner_side") in ("A", "B"):
        model_correct = oriented["winner_side"] == prediction.get("model_favorite_side")
        market_correct = oriented["winner_side"] == prediction.get("market_favorite_side")
        relation = _settlement_relation(model_correct, market_correct)

    metadata = {
        "source": oriented.get("source"),
        "source_match_id": oriented.get("source_match_id"),
        "source_url": oriented.get("source_url"),
        "source_status": oriented.get("source_status"),
        "tournament": oriented.get("tournament"),
        "fetched_at": datetime.now(timezone.utc).isoformat(),
        "result_type": result_type,
    }
    with conn.cursor() as cur:
        cur.execute(
            """UPDATE predictions
               SET status=%s, match_date=%s, winner_name=%s, winner_side=%s,
                   score_raw=%s, set_score_a=%s, set_score_b=%s, result_type=%s,
                   model_correct=%s, market_correct=%s, model_market_relation=%s,
                   settlement_attempts=settlement_attempts+1,
                   settlement_reason=%s, last_checked_at=now(),
                   settled_at=CASE WHEN %s='settled' THEN now() ELSE settled_at END,
                   source_payload=COALESCE(source_payload,'{}'::jsonb) ||
                     jsonb_build_object('official_result',%s::jsonb),
                   updated_at=now()
               WHERE id=%s AND status IN ('pending','unresolved')""",
            (
                status, oriented["match_date"], oriented.get("winner_name"),
                oriented.get("winner_side"), oriented.get("score_raw") or None,
                score_a, score_b, result_type, model_correct, market_correct,
                relation, f"official_{result_type}", status, json.dumps(metadata),
                prediction["id"],
            ),
        )
        cur.execute(
            """INSERT INTO settlement_checks(prediction_id,reason,candidate_count,candidate_summary)
               VALUES (%s,%s,1,%s)""",
            (prediction["id"], f"official_{result_type}", Jsonb([metadata])),
        )
    return status


def _load_canonical_event_results(conn, predictions: list[dict]) -> dict[str, dict]:
    """Reuse verified results already attached to canonical tennis_events.

    provider_match_id is the event UUID; participant UUIDs determine result
    orientation. This avoids a second, independent scrape for the same match.
    """
    event_ids = sorted({
        str(row.get("provider_match_id"))
        for row in predictions
        if row.get("provider_match_id")
    })
    if not event_ids:
        return {}

    with conn.cursor() as cur:
        cur.execute(
            """SELECT e.id, e.player_a_id, e.player_b_id,
                      pa.display_name AS event_player_a,
                      pb.display_name AS event_player_b,
                      e.scheduled_at, e.metadata->'result' AS result
               FROM tennis_events e
               LEFT JOIN tennis_players pa ON pa.id = e.player_a_id
               LEFT JOIN tennis_players pb ON pb.id = e.player_b_id
               WHERE e.id = ANY(%s::uuid[])
                 AND e.metadata ? 'result'
                 AND COALESCE(e.metadata->'result'->>'source_match_id','') <> ''""",
            (event_ids,),
        )
        events = {str(row["id"]): row for row in cur.fetchall()}

    canonical: dict[str, dict] = {}
    for prediction in predictions:
        event = events.get(str(prediction.get("provider_match_id") or ""))
        if not event:
            continue
        result = event.get("result") or {}
        if isinstance(result, str):
            try:
                result = json.loads(result)
            except (TypeError, ValueError):
                continue
        if not isinstance(result, dict):
            continue

        # Prediction IDs and tennis_events player UUIDs belong to different
        # identity namespaces. Resolve orientation through canonical display names.
        # Provider feeds often reverse "First Last" into "Last First".
        # Compare complete token signatures (not initials or fuzzy substrings).
        signature = lambda value: " ".join(sorted(normalize_name(value).split()))
        pred_a = signature(prediction.get("player_a"))
        pred_b = signature(prediction.get("player_b"))
        event_a = signature(event.get("event_player_a"))
        event_b = signature(event.get("event_player_b"))
        if pred_a and pred_b and event_a and event_b:
            if pred_a == event_a and pred_b == event_b:
                same_order = True
            elif pred_a == event_b and pred_b == event_a:
                same_order = False
            else:
                LOG.warning(
                    "Canonical event participant names conflict with prediction %s / event %s: %s vs %s",
                    prediction["id"], event["id"], event.get("event_player_a"), event.get("event_player_b"),
                )
                continue
        else:
            LOG.warning(
                "Canonical result has no complete participant-name mapping for prediction %s",
                prediction["id"],
            )
            continue

        try:
            match_date = date.fromisoformat(str(result.get("match_date") or "")[:10])
        except ValueError:
            continue
        winner_side = result.get("winner_side")
        result_type = str(result.get("result_type") or "regular").casefold()
        if result_type == "regular" and winner_side not in ("A", "B"):
            continue
        if result_type not in ("regular", "retirement", "walkover", "cancelled"):
            continue
        if not same_order and winner_side in ("A", "B"):
            winner_side = "B" if winner_side == "A" else "A"
        canonical[str(prediction["id"])] = {
            **result,
            "tour": prediction["tour"],
            "match_date": match_date,
            "player_a": prediction["player_a"],
            "player_b": prediction["player_b"],
            "winner_side": winner_side,
            "winner_name": prediction["player_a"] if winner_side == "A" else prediction["player_b"] if winner_side == "B" else None,
            "source": result.get("source") or "canonical_event",
            "source_match_id": result.get("source_match_id"),
            "source_url": result.get("source_url"),
            "source_status": result.get("source_status") or "final",
            "result_type": result_type,
        }
    return canonical


def settle_predictions(conn, lookback_days: int = LOOKBACK_DAYS) -> dict:
    """Settle only exact date + exact two-player matches confirmed by official sources."""
    with conn.cursor() as cur:
        cur.execute(
            """SELECT id,tour,competition_level,tourney_name,kickoff_utc,player_a,player_b,
                      player_a_id,player_b_id,provider_match_id,
                      best_of,model_favorite_side,market_favorite_side
               FROM predictions
               WHERE status IN ('pending','unresolved')
                 AND kickoff_utc < now() - (%s * interval '1 hour')
                 AND kickoff_utc >= now() - (%s * interval '1 day')
               ORDER BY kickoff_utc""",
            (MIN_HOURS_AFTER_KICKOFF, lookback_days),
        )
        pending = cur.fetchall()
    if not pending:
        return {"checked": 0, "settled": 0, "void": 0, "unresolved": 0, "source_errors": {}}

    start_date = min(row["kickoff_utc"].date() for row in pending)
    end_date = max(row["kickoff_utc"].date() for row in pending)
    source_results: dict[str, list[dict]] = {}
    source_errors: dict[str, str] = {}
    canonical_results = _load_canonical_event_results(conn, pending)
    pending_without_canonical = [
        row for row in pending if str(row["id"]) not in canonical_results
    ]
    LOG.info(
        "Canonical event results reused: %d/%d pending predictions; external lookup needed: %d",
        len(canonical_results), len(pending), len(pending_without_canonical),
    )

    wta_rows = [row for row in pending_without_canonical if row["tour"] == "WTA"]
    if wta_rows:
        try:
            source_results["WTA"] = fetch_wta_results(
                min(row["kickoff_utc"].date() for row in wta_rows),
                max(row["kickoff_utc"].date() for row in wta_rows),
            )
        except Exception as exc:
            source_errors["WTA"] = str(exc)
            LOG.warning("WTA official results unavailable: %s", exc)

    for tour in ("ATP", "CHALLENGER"):
        rows = [row for row in pending_without_canonical if row["tour"] == tour]
        if rows:
            try:
                source_results[tour] = fetch_atp_results(rows, tour)
            except Exception as exc:
                source_errors[tour] = str(exc)
                LOG.warning("%s official results unavailable: %s", tour, exc)

    for tour, rows in source_results.items():
        LOG.info(
            "Official %s result sample (%d total): %s",
            tour, len(rows),
            [
                (item.get("match_date"), item.get("tournament_slug"),
                 item.get("player_a"), item.get("player_b"))
                for item in rows[:12]
            ],
        )

    counts = {"checked": len(pending), "settled": 0, "void": 0, "unresolved": 0}
    for prediction in pending:
        prediction_id = str(prediction["id"])
        canonical_result = canonical_results.get(prediction_id)
        if canonical_result:
            outcome = _apply_official_result(conn, prediction, canonical_result)
            counts[outcome] = counts.get(outcome, 0) + 1
            continue

        tour = prediction["tour"]
        if tour in source_errors:
            _record_unresolved(conn, prediction, "official_source_unavailable", [])
            counts["unresolved"] += 1
            continue
        candidates = find_match_candidates(prediction, source_results.get(tour, []))
        if len(candidates) != 1:
            reason = "official_result_not_found_yet" if not candidates else "ambiguous_official_match"
            if not candidates:
                same_date = [
                    item for item in source_results.get(tour, [])
                    if abs((item["match_date"] - prediction["kickoff_utc"].date()).days) <= 1
                ][:8]
                LOG.info(
                    "No official candidate for prediction %s (%s / %s - %s, %s): same-date sample=%s",
                    prediction["id"], prediction.get("tourney_name"),
                    prediction.get("player_a"), prediction.get("player_b"),
                    prediction["kickoff_utc"].date(),
                    [(item.get("tournament_slug"), item.get("player_a"), item.get("player_b")) for item in same_date],
                )
            _record_unresolved(conn, prediction, reason, candidates)
            counts["unresolved"] += 1
            continue
        outcome = _apply_official_result(conn, prediction, candidates[0])
        counts[outcome] = counts.get(outcome, 0) + 1

    conn.commit()
    return {**counts, "source_errors": source_errors,
            "canonical_results": len(canonical_results),
            "external_lookup_required": len(pending_without_canonical),
            "wta_results": len(source_results.get("WTA", [])),
            "atp_results": len(source_results.get("ATP", [])),
            "challenger_results": len(source_results.get("CHALLENGER", []))}
