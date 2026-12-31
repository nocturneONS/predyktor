import { describe, expect, it } from "vitest";
import { FEEDS } from "./feeds";
import { restHost, afterFail, aged, byRules, due, fresh, isJunk, offTopic, mark, nextMatch, overflow, parseSort, sameCoach, score, storyKey, trust, type Mention, type Raw, type States } from "./network";

const now = Date.parse("2026-12-30T12:00:00Z"), MIN = 60e3;
it("zegar: najdłużej czekające pierwsze, 8 na minutę wystarcza na wszystkie kanały, po odmowie długa przerwa", () => {
  expect(new Set(FEEDS.map((f) => f.id)).size).toBe(FEEDS.length); expect(FEEDS.every((f) => f.url.startsWith("https://"))).toBe(true);
  expect(FEEDS.some((f) => /cbssports|nbcsports|autosport|motorsport\.com|rotowire|football-italia|onet\.pl|liquipedia/.test(f.url))).toBe(false);
  const s: States = {}; let t = now, worst = 0;
  for (let i = 0; i < 60; i++, t += MIN) for (const f of due(s, t)) { if (i > 15 && f.every === 5) worst = Math.max(worst, t - s[f.id]!.ok!); s[f.id] = { next: t + f.every * MIN, fails: 0, seen: [], ok: t }; }
  expect(worst).toBeLessThanOrEqual(7 * MIN); const all = due({}, now, 40, true).map((f) => new URL(f.url).hostname); expect(all.length).toBeGreaterThan(30); expect(new Set(all).size).toBe(all.length);
  expect(afterFail(undefined, 500, now).next).toBe(now + 15 * MIN); expect(afterFail({ next: 0, fails: 9, seen: [] }, 500, now).next).toBe(now + 360 * MIN); expect(afterFail(undefined, 403, now).next).toBe(now + 360 * MIN);
});

it("nowe wpisy: bez powtórek, relacji i archiwum przy pierwszym odczycie", () => {
  const i = (n: number, h: number, title = "Star forward ruled out for a month " + n) => ({ title, link: "https://x.com/" + n, published_at: new Date(now - h * 60 * MIN).toISOString(), description: "" });
  const first = fresh([i(1, 1), i(2, 10)], undefined, now); expect(first.items.map((x) => x.link)).toEqual(["https://x.com/1"]); expect(first.seen).toHaveLength(2);
  const s = { next: 0, fails: 0, seen: first.seen, ok: now }; expect(fresh([i(1, 1), i(3, 10), i(4, 30), i(5, 1, "Arsenal v Leeds LIVE: goals and updates")], s, now).items.map((x) => x.link)).toEqual(["https://x.com/3"]);
  expect([isJunk("Podcast: What next for Spurs?"), isJunk("Curry out with knee injury")]).toEqual([true, false]); expect(mark("a")).not.toBe(mark("b"));
});

const raw = (id: string, title: string, description = "", sport: Raw["sport"] = "nba"): Raw => ({ id, sport, source: "ESPN", title, description });
it("odpowiedź AI: zmyślone nazwy i liczby odpadają, reszta zostaje na następną próbę", () => {
  const rows = [raw("a", "Curry day-to-day with knee bruise", "Shams Charania reports"), raw("b", "Ten best dunks of the week"), raw("c", "Leeds sack manager", "", "football"), raw("d", "Heat eye guard")];
  const out = parseSort("Oto wynik:\n" + JSON.stringify([{ i: 0, k: "player", s: "nba", w: "Stephen Curry", t: "Golden State Warriors", c: "media", by: "Shams Charania", p: 3, pl: "Curry z urazem kolana, przerwa 12 dni" }, { i: 1, k: "none", s: "nba", p: 0 }, { i: 2, k: "coach", s: "football", w: "Daniel Farke", t: "Leeds", c: "official", by: "", p: 2, pl: "Leeds zwolniło trenera" }]), rows)!;
  expect(out.drop).toEqual(["b"]); expect(out.keep.map((x) => [x.id, x.type, x.who, x.team, x.by, x.title_pl])).toEqual([["a", "injury", "Curry", "", "Shams Charania", null], ["c", "coach", "", "Leeds", "", "Leeds zwolniło trenera"]]);
  expect(parseSort("nie wiem", rows)).toBeNull(); expect(byRules({ ...raw("a", "Sabres forward to miss a month with injury", "", "nhl"), source_id: "espn-nhl" })?.type).toBe("injury"); expect(byRules({ ...raw("a", "Blessure au genou"), source_id: "rmc" })).toBeNull();
});

const m = (source: string, c: Mention["c"], by = ""): Mention => ({ id: source, source, url: "https://x", title: "t", by, at: null, c });
it("wiarygodność: ten sam reporter to jedno źródło, a plotek nie potwierdza ich liczba", () => {
  expect([trust([m("ESPN", "media", "Shams Charania")]), trust([m("ESPN", "media", "Shams Charania"), m("Hoops Rumors", "media", "Shams Charania")]), trust([m("ESPN", "media"), m("BBC Sport", "media")]), trust([m("AS", "rumour"), m("RMC", "rumour")]), trust([m("AS", "rumour"), m("BBC", "official")])]).toEqual(["single", "single", "confirmed", "unconfirmed", "official"]);
  const s = { sport: "nba" as const, type: "injury" as const, who: "Stephen Curry", team: "Warriors" }; expect(storyKey(s)).toBe("nba|player|curry"); expect(storyKey({ ...s, sport: "euroleague", who: "Luka Dončić" })).toBe("nba|player|doncic"); expect(storyKey({ ...s, type: "coach", who: "X", team: "West Ham" })).toBe("nba|coach|west ham"); expect(storyKey({ ...s, who: "", team: "" })).toBeNull();
});

it("ten sam trener łączy się mimo różnych zapisów klubu", () => {
  const bbc = { id: "bbc", title: "Farke signs new Leeds deal until 2029", title_pl: "Daniel Farke przedłużył kontrakt z Leeds United." }, city = { id: "city", title: "Bristol City appoint Oxford's Ramsey as head coach", title_pl: null }, rows = [city, bbc];
  const c = (who: string, team: string, type: "coach" | "transfer" = "coach") => sameCoach({ type, who, team }, rows)?.id ?? null;
  expect([c("Daniel Farke", ""), c("Daniel Farke", "Leeds"), c("Aaron Ramsey", "Oxford")]).toEqual(["bbc", "bbc", "city"]);
  expect([c("Ruben Amorim", "Leeds"), c("Leeds", "Leeds United"), c("Manchester United", ""), c("", "Leeds"), c("Daniel Farke", "Leeds", "transfer")]).toEqual([null, null, null, null, null]);
});

it("kolejność: najbliższy mecz i waga, najwyżej 20 na dyscyplinę, piłka 40", () => {
  const list = [{ sport: "nba", home: "Golden State Warriors", away: "Utah Jazz", start_at: "2026-12-31T03:00:00Z" }, { sport: "football", home: "Manchester United", away: "Leeds United", start_at: "2026-12-30T20:00:00Z" }, { sport: "nba", home: "Golden State Warriors", away: "LA Clippers", start_at: "2027-01-04T03:00:00Z" }];
  expect(nextMatch({ sport: "nba", who: "Stephen Curry", team: "Warriors" }, list, now)?.away).toBe("Utah Jazz"); expect(nextMatch({ sport: "football", who: "", team: "Leeds" }, list, now)?.home).toBe("Manchester United"); expect(nextMatch({ sport: "football", who: "", team: "Newcastle United" }, list, now)).toBeNull(); expect(nextMatch({ sport: "nba", who: "", team: "" }, list, now)).toBeNull();
  expect(score(2, [m("ESPN", "media")], true)).toBeGreaterThan(score(3, [m("ESPN", "media")], false)); expect(score(2, [m("AS", "rumour")], false)).toBeLessThan(score(2, [m("AS", "official")], false));
  const rows = Array.from({ length: 23 }, (_, i) => ({ id: "n" + i, sport: i < 22 ? "nba" : "nhl", score: i, at: i })); expect(overflow(rows).sort()).toEqual(["n0", "n1"]); expect(overflow(rows.map((r) => ({ ...r, sport: "football" })))).toEqual([]);
  expect(aged(30, now - 12 * 60 * MIN, now)).toBe(18); expect(aged(30, now + MIN, now)).toBe(30);
});

describe("poprawki po pierwszej nocy (30.12.2026)", () => {
  it("filmy, relacje i inne sporty odpadają po adresie", () => {
    for (const [f, u] of [["sportsnet", "https://www.sportsnet.ca/nhl/video/fine-where-we-are/"], ["gazzetta-gr", "https://www.gazzetta.gr/volleyball/volley-league/1/x"], ["gazzetta-gr", "https://www.gazzetta.gr/basketball/eurocup/1/x"], ["as", "https://as.com/masdeporte/fotorrelato/x/"], ["sabah", "https://www.sabah.com.tr/spor/basketbol/2026/12/29/x"], ["lequipe", "https://www.lequipe.fr/explore/video/x"], ["as", "zły adres"]]) expect(offTopic(f!, u!), u).toBe(true);
    for (const [f, u] of [["sportsnet", "https://www.sportsnet.ca/nhl/article/oilers-place/"], ["gazzetta-gr", "https://www.gazzetta.gr/basketball/euroleague/1/x"], ["lequipe", "https://www.lequipe.fr/Football/Actualites/x/1"], ["hltv", "https://www.hltv.org/news/1/x"]]) expect(offTopic(f!, u!), u).toBe(false);
    for (const t of ["Southeast Notes: Green, Wizards", "Papers: Everton and Man Utd keen on Stones", "Championship roundup: Burnley win"]) expect(isJunk(t), t).toBe(true);
  });
  it("„oficjalne” tylko, gdy mówi to tekst, a tytuł tylko po polsku", () => {
    const row = (title: string): Raw => ({ id: "a", sport: "football", source: "Foot Mercato", title, description: null });
    const one = (title: string, pl: string) => parseSort(JSON.stringify([{ i: 0, k: "player", s: "football", w: "Cherki", t: "", c: "official", by: "", p: 2, pl }]), [row(title)])!.keep[0]!;
    expect(one("Rayan Cherki out for a month", "Rayan Cherki nie zagra przez miesiąc")).toMatchObject({ certainty: "media", title_pl: "Rayan Cherki nie zagra przez miesiąc" });
    expect(one("Club statement: Rayan Cherki out for a month", "Cherki sur le banc de Manchester City")).toMatchObject({ certainty: "official", title_pl: null });
  });
});

it("dwa tytuły jednej redakcji nie potwierdzają się nawzajem", () => {
  const m = (source: string): Mention => ({ id: source, source, url: "https://x.com", title: "t", by: "", at: null, c: "media" });
  expect(trust([m("Voetbalkrant"), m("Walfoot")])).toBe("single"); expect(trust([m("Get Football News Italy"), m("Get Football News France")])).toBe("single"); expect(trust([m("TuttoMercatoWeb"), m("SOS Fanta")])).toBe("confirmed");
});

it("po pierwszym dniu: cytaty, sylwetki i nagrania odpadają przed AI, a cytat z faktem zostaje", () => {
  for (const t of ["Napoli, Alisson Santos: \"Indossare questa maglia è un sogno. Vogliamo tornare a vincere\"", "PROFILE | Willian Pacho & Paris – a match made in heaven", "Diego Moreira droomt zonder rem: \"Ballon d'Or winnen\"", "Allenatori, il pagellone del 2026: Alvini tra i top"]) expect([t, isJunk(t)]).toEqual([t, true]);
  for (const t of ["Genoa, De Rossi: \"Messias fuori qualche settimana. Lucca e Osmajic insieme già col Monza\"", "“Si el Liverpool decide no renovarme...”", "Vanoli: \"Problemi per Pedro Goncalves e Joao Mario, come stanno!\"", "Mourinho: \"We played well\""]) expect([t, isJunk(t, t.startsWith("Mourinho") ? "The coach confirmed the winger will undergo surgery." : "")]).toEqual([t, false]);
  expect(offTopic("rmc", "https://rmcsport.bfmtv.com/football/premier-league/video-manchester-city-cherki_VN-202612300418.html")).toBe(true); expect(offTopic("rmc", "https://rmcsport.bfmtv.com/football/mercato-cherki_AV-202612300418.html")).toBe(false);
});
it("imię, którego nie ma w źródle, znika z tytułu i nazwiska", () => {
  const rows = [{ id: "a", sport: "football" as const, source: "TMW", title: "Juventus, Thuram vede la luce in fondo al tunnel", description: "Rientra presto." }, { id: "b", sport: "football" as const, source: "Sabah", title: "Kasımpaşa Alfred Schreuder’e veda etti!", description: null }];
  const r = parseSort(JSON.stringify([{ i: 0, k: "player", s: "football", w: "Marcus Thuram", t: "Juventus", c: "media", p: 2, pl: "Marcus Thuram wróci wkrótce do treningów Juventusu." }, { i: 1, k: "coach", s: "football", w: "Alfred Schreuder", t: "", c: "media", p: 2, pl: "Alfred Schreuder odszedł z Kasımpaşa." }]), rows)!;
  expect(r.keep.map((x) => [x.who, x.title_pl])).toEqual([["Thuram", "Thuram wróci wkrótce do treningów Juventusu."], ["Alfred Schreuder", "Alfred Schreuder odszedł z Kasımpaşa."]]);
});
it("po odmowie czeka cały serwis", () => {
  const s: any = { espn: { next: 900, fails: 1, seen: [] }, "espn-nba": { next: 5, fails: 0, seen: ["x"] }, bbc: { next: 5, fails: 0, seen: [] } }; restHost(s, "espn", 900);
  expect([s["espn-nba"], s["espn-nfl"].next, s.bbc.next]).toEqual([{ next: 900, fails: 0, seen: ["x"] }, 900, 5]);
});
