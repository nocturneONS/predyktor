import { describe, expect, it } from "vitest";
import { classify, decode, matchEvents, parseFeed, upcomingFromCatalogue, validateReview } from "./lib";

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
