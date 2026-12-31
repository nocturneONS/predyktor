import { afterEach, describe, expect, it, vi } from "vitest";
import { check, DAY_POSTS, dueGroups, from, keepPost, MONTH_POSTS, PEOPLE, postItem, query, read, roll, startTime, type XState } from "./x";
const now = Date.parse("2026-12-30T10:00:00Z");
describe("insiderzy na X", () => {
  it("zapytania mieszczą się w 512 znakach i nie płacą za odpowiedzi ani podania", () => {
    expect(PEOPLE).toHaveLength(12);
    for (const g of ["romano", "football", "us", "f1"] as const) { const q = query(g, PEOPLE.filter((x) => x.group === g)); expect(q.length).toBeLessThanOrEqual(512); expect(q).toContain("-is:reply -is:retweet"); expect((q.match(/\(/g) ?? []).length).toBe((q.match(/\)/g) ?? []).length); }
  });
  it("Romano: konkrety zostają", () => {
    for (const t of ["🚨🇹🇷 BREAKING: Richarlison to Trabzonspor, here we go! Deal in place, medical booked this week.", "HERE WE GO! Striker joins on loan despite interest from three other clubs.", "🚨 Official, confirmed. Club X sign the midfielder until June 2030.",
      "🚨 BREAKING: Club X have sacked the head coach after the defeat tonight.", "🚨 New manager agreed: Club Y appoint Kovac as new head coach, contract until 2028.", "🚨⛔️ ACL injury confirmed for the Barcelona winger, he will undergo surgery on Friday.", "🗣️ Arteta: “Saka is out for three weeks with a hamstring injury”."]) expect([t, keepPost(t)]).toEqual([t, "concrete"]);
  });
  it("Romano: plotki, cytaty i szum odpadają", () => {
    const cases: [string, string][] = [["🚨 Chelsea are monitoring the Lille defender, one of the names on the shortlist.", "rumour"], ["Understand talks are ongoing between Milan and the striker’s camp, new round next week.", "rumour"], ["🚨 Bayern submit opening bid for the winger, no agreement with the club yet.", "rumour"], ["Medical could take place next week if the clubs find a deal.", "rumour"],
      ["🗣️ Mourinho: “We are happy with the squad, the boys were fantastic tonight”.", "quote"], ["Not here we go yet for the deal, clubs still working on the structure.", "noise"], ["Here we go soon! Final details to be sorted for the winger.", "rumour"], ["New podcast episode is out now, here we go! Link below.", "noise"], ["⭐️ 20 goals and assists for him this season, official record in the league.", "nothing"], ["What a night at the Bernabéu, incredible atmosphere.", "nothing"]];
    for (const [t, why] of cases) expect([t, keepPost(t)]).toEqual([t, why]);
  });
  it("ligi amerykańskie i Formuła 1", () => {
    for (const t of ["Warriors star Stephen Curry is out tonight vs. Utah with a left ankle sprain, sources tell ESPN.", "Free agent guard John Doe has agreed to a one-year, $2.9 million deal with the New Orleans Pelicans, sources tell ESPN.", "The 76ers are trading Johni Broome and a second-round pick to the Clippers.", "Jets fired HC John Doe, per sources.", "QB Bo Nix is questionable for Sunday with an ankle injury.", "Haas has signed John Doe on a multi-year contract, replacing his team-mate for 2027."]) expect([t, keepPost(t)]).toEqual([t, "concrete"]);
    for (const t of ["The Lakers are exploring the trade market for a wing.", "Teams are monitoring the situation of the Hawks guard, trade talks expected to pick up.", "Great win for the Rangers tonight at the Garden."]) expect([t, keepPost(t)]).not.toEqual([t, "concrete"]);
  });
  it("tytuł bez emotikonów i linków, reszta w zajawce", () => {
    expect(postItem("🚨🇹🇷 BREAKING: X joins Y &amp; signs. https://t.co/abc")).toEqual({ title: "BREAKING: X joins Y & signs.", description: null });
    const long = postItem("First sentence about the deal is here. " + "More details about the contract. ".repeat(8)); expect(long.title.length).toBeLessThanOrEqual(190); expect(long.title.endsWith(".")).toBe(true); expect(long.description).toContain("More details");
  });
});
describe("limity i odczyt", () => {
  afterEach(() => vi.unstubAllGlobals());
  const state = (x: Partial<XState> = {}): XState => ({ ...roll(undefined, now), checked: now, refused: [], ids: Object.fromEntries(PEOPLE.map((p, i) => [p.id, String(i)])), ...x });
  it("limit miesiąca, doby i kwoty; nowa doba i nowy miesiąc zerują liczniki", () => {
    expect(dueGroups(state(), now)).toEqual(["romano", "football", "us", "f1"]); expect(dueGroups(state({ by: { romano: DAY_POSTS.romano } }), now)).toEqual(["football", "us", "f1"]);
    expect(dueGroups(state({ posts: MONTH_POSTS - 5 }), now)).toEqual([]); expect(dueGroups(state({ usd: 9.99 }), now)).toEqual([]); expect(dueGroups(state({ rest: now + 1 }), now)).toEqual([]);
    const s = roll(state({ posts: 900, usd: 4.5, by: { us: 28 } }), Date.parse("2026-12-31T00:01:00Z")); expect([s.posts, s.by]).toEqual([900, {}]); const m = roll(s, Date.parse("2027-01-01T00:01:00Z")); expect([m.posts, m.usd, m.checked]).toEqual([0, 0, now]);
    expect(startTime(state({ since: { us: now - 86400e3 } }), "us", now)).toBe("2026-12-30T07:00:00Z");
  });
  it("sprawdzenie: konto podszywające się odpada i nic go nie czyta", async () => {
    const urls: string[] = []; vi.stubGlobal("fetch", vi.fn(async (u: string) => { urls.push(u); return new Response(JSON.stringify(u.includes("users/by") ? { data: PEOPLE.map((p, i) => ({ id: String(i), username: p.user, name: p.user === "DiMarzio" ? "Somebody Else" : p.name, public_metrics: { followers_count: 1e6 } })) } : { meta: { total_tweet_count: 7 } })); }));
    const s = roll(undefined, now); await check("t", s, now); expect(s.refused).toEqual(["x-gianluca-di-marzio"]); expect(Object.keys(s.week!)).toHaveLength(11); expect(s.usd).toBeCloseTo(12 * 0.01 + 11 * 0.005); expect(s.checked).toBe(now);
    await read("t", s, "football", now); expect(decodeURIComponent(urls.at(-1)!)).not.toContain("DiMarzio");
  });
  it("odczyt liczy każdy zwrócony post, a odmowa zatrzymuje na 6 godzin", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [{ id: "9", text: "here we go", author_id: "0", created_at: "2026-12-30T09:59:00Z" }, { id: "8", text: "obcy", author_id: "99" }] })))); const s = state(), l = await read("t", s, "romano", now);
    expect(l.map((x) => [x.id, x.person.name])).toEqual([["9", "Fabrizio Romano"]]); expect([s.posts, s.usd, s.by.romano, s.next.romano]).toEqual([2, 0.01, 2, now + 300e3]);
    expect(from(s, "romano", now)).toEqual({ since_id: "9" }); expect(from(s, "us", now)).toHaveProperty("start_time"); expect(from(s, "romano", now + 6 * 86400e3)).toHaveProperty("start_time");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 402 }))); expect(await read("t", s, "us", now)).toEqual([]); expect(s.error).toBe("x:402"); expect(dueGroups(s, now + 5 * 3600e3)).toEqual([]);
  });
});
