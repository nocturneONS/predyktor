import { describe, expect, it } from "vitest";
import { classify, decode, FEEDS, rightSport, matchEvents, parseFeed, upcomingFromCatalogue, validateReview } from "./lib";

const rss = `<?xml version="1.0"?><rss><channel><title>x</title>
<item><title><![CDATA[Alcaraz withdraws from Brisbane with hamstring injury]]></title><link>https://www.bbc.co.uk/sport/tennis/1</link><pubDate>Sat, 19 Dec 2026 10:00:00 GMT</pubDate><description>&lt;p&gt;The world No 1 &amp; ...&lt;/p&gt;</description></item>
<item><title>Rain delays play in Hong Kong</title><link>https://example.com/2</link><pubDate>Sat, 19 Dec 2026 11:00:00 GMT</pubDate></item>
<item><title>No link here</title></item>
</channel></rss>`;

describe("news lib", () => {
  it("parses RSS items with CDATA and entities, skipping items without https links", () => {
    const items = parseFeed(rss);
    expect(items.length).toBe(2);
    expect(items[0].title).toBe("Alcaraz withdraws from Brisbane with hamstring injury");
    expect(items[0].published_at).toBe("2026-12-19T10:00:00.000Z");
    expect(items[0].description).toBe("The world No 1 & ...");
    expect(decode("Ś&#322;&#x105;")).toBe("Śłą");
  });

  it("parses Atom entries", () => {
    const atom = `<feed><entry><title>Coach split</title><link href="https://example.com/a"/><updated>2026-12-19T09:00:00Z</updated><summary>x</summary></entry></feed>`;
    expect(parseFeed(atom)[0].link).toBe("https://example.com/a");
  });

  it("classifies the main entry types", () => {
    expect(classify("Alcaraz withdraws from Brisbane with hamstring injury")).toBe("withdrawal");
    expect(classify("Sinner suffers ankle sprain in practice")).toBe("injury");
    expect(classify("Rain delays play in Hong Kong")).toBe("schedule");
    expect(classify("Rune splits with coach")).toBe("coach");
    expect(classify("Walkover handed to Moriya")).toBe("walkover");
    expect(classify("Best shots of the season")).toBe("other");
  });

  it("sporty drużynowe mają własne reguły: remis i odpadnięcie z pucharu to nie news", () => {
    const c = (t: string, sport: any = "football") => classify(t, "injury transfer", sport);
    expect(c("Bolton draw with Burnley")).toBe("other"); expect(c("Leeds out of the FA Cup after shock defeat")).toBe("other");
    expect(c("West Ham sack manager after five defeats")).toBe("coach"); expect(c("Celtic sign striker on loan")).toBe("transfer"); expect(c("Villa v Leeds postponed because of snow")).toBe("schedule");
    expect(c("Islanders lose top scorer Horvat for 4-6 weeks with lower body injury", "nhl")).toBe("injury"); expect(c("Lakers trade guard to Heat", "nba")).toBe("transfer"); expect(c("Bruins forward suspended five games", "nhl")).toBe("suspension");
  });

  it("sporty drużynowe: tylko potwierdzone informacje (prawdziwe tytuły z 23.12)", () => {
    const c = (t: string) => classify(t, "", "football");
    for (const t of ["Which Premier League players are close to yellow-card suspensions?", "Transfer rumors, news: Monaco open to January exit for Man United target Balogun", "January transfer needs for all 20 Premier League teams",
      "Chelsea desperately need help in winter transfer window as loss to Aston Villa serves as a warning", "Aaron Gordon vows to 'kill Denver' after post-trade debut with Clippers", "Two lost picks, a $15M fine and the GM suspended: Why NBA was hard on Bucks",
      "Knicks mock trade deadline: Four potential deals for reigning champions, including reunion with an old friend", "Josh Hart offers candid response to trade rumors swirling around 'underachieving' Knicks",
      "Aaron Gordon took his Nuggets trade 'personally': 'Looking to kill Denver every time we play'", "How Patriots stunned Chiefs to regain playoff position; Michigan QB Bryce Underwood to enter transfer portal", "Sources: Heat in talks to acquire guard"]) expect([t, c(t)]).toEqual([t, "other"]);
    expect([c("Hincapié joins Rice, Timber by signing long-term Arsenal deal"), c("Marc Bernal extends contract with Barcelona through 2031"), c("Stars forward Robertson exits win in first period with lower-body injury"), c("Defender needs surgery on torn ligament")]).toEqual(["transfer", "transfer", "injury", "injury"]);
    expect([rightSport("https://www.cbssports.com/nfl/news/x/", "nba"), rightSport("https://www.cbssports.com/nba/news/x/", "nba"), rightSport("https://www.espn.com/soccer/story/_/id/1/x", "football"), rightSport("https://www.theguardian.com/sport/2026/dec/23/x", "nhl")]).toEqual([false, true, true, true]);
  });

  it("kanały: cztery dyscypliny, bez niedziałających", () => {
    expect([...new Set(FEEDS.map((f) => f.sport))]).toEqual(["tennis", "football", "nba", "nhl"]); expect(new Set(FEEDS.map((f) => f.id)).size).toBe(FEEDS.length);
    expect(FEEDS.some((f) => /tennis\.com|tennis365/.test(f.url))).toBe(false);
  });

  it("matches articles to upcoming matches by full surname", () => {
    const events = upcomingFromCatalogue([
      { event_id: "11111111-1111-1111-1111-111111111111", event_start: "2026-12-20T05:00:00Z", home_player: "Hiroki Moriya", away_player: "Sharipov Marat" },
      { event_id: "22222222-2222-2222-2222-222222222222", event_start: "2026-12-20T09:00:00Z", home_player: "Alex Hernandez", away_player: "Mateus Alves" },
      { event_id: "33333333-3333-3333-3333-333333333333", event_start: "2027-02-20T09:00:00Z", home_player: "Carlos Alcaraz", away_player: "Jannik Sinner" },
    ], Date.parse("2026-12-19T12:00:00Z"));
    expect(events.length).toBe(2);
    expect(matchEvents({ title: "Moriya pulls out in Hong Kong", description: "" }, events).map((c) => c.player)).toEqual(["Hiroki Moriya"]);
    // „Alves” ma 5 liter i jest sam — za mało pewne, bez dopasowania; „Hernández” z akcentem ≥ 6 liter — dopasowanie.
    expect(matchEvents({ title: "Alves injury update", description: "" }, events)).toEqual([]);
    expect(matchEvents({ title: "Hernández retires", description: "" }, events).length).toBe(1);
    expect(matchEvents({ title: "Morning practice report", description: "" }, events)).toEqual([]);
  });

  it("requires an own summary to publish", () => {
    expect(validateReview({ decision: "publish", type: "injury", summary: "krótko" })).toEqual({ ok: false, error: "summary_length" });
    const ok = validateReview({ decision: "publish", type: "injury", summary: "Moriya zgłosił uraz kostki, start niepewny.", event_id: "11111111-1111-1111-1111-111111111111" });
    expect(ok.ok).toBe(true);
    expect(validateReview({ decision: "reject" }).ok).toBe(true);
    expect(validateReview({ decision: "maybe" }).ok).toBe(false);
  });
});
