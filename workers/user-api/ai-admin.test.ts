import { describe, expect, it, vi } from "vitest";
import { handleAiAdmin } from "./ai-admin";

const deps = (ai: any, body: any) => ({
  json: (b: unknown, status = 200) => new Response(JSON.stringify(b), { status }),
  error: (status: number, code: string) => new Response(JSON.stringify({ error: code }), { status }),
  readJson: async () => body, bucket: undefined, ai, news: { published: async () => ({ items: [{ source: "Owltips", summary: "Alexandrova w półfinale." }] }) },
});
const pid = "11111111-1111-4111-8111-111111111111";
const sql = vi.fn(async () => [{ event_id: "d8e575dd-5938-412f-bc60-c9977d4987f6", selection_key: "player_a", scheduled_at: "2026-12-20T15:00:00Z",
  player_a: "Ekaterina Alexandrova", player_b: "Joanna Garland", tournament: { tournament_name: "Open BLS de Limoges", tour: "WTA", surface: "Hard", indoor: true },
  decision: { chosen: { best_odds: 1.65, best_provider: "sts" }, market: { books: 5 }, sides: [{ side: "A", p_model: 0.68 }, { side: "B", p_model: 0.32 }] } }]) as any;

describe("POST /admin/ai/tip-analysis", () => {
  it("buduje fakty z propozycji, woła AI i zwraca szkic z kontrolą", async () => {

    const ai = { generate: vi.fn(async () => ({ ok: true, text: "Ekaterina Alexandrova ma 68% szans według naszego modelu, a Joanna Garland 32%. Jan Kowalski uważa inaczej.", model: "Gemma 4 26B", neurons: 14 })) };
    const r = await handleAiAdmin(new Request("https://x/admin/ai/tip-analysis", { method: "POST" }), new URL("https://x/admin/ai/tip-analysis"), sql, deps(ai, { proposal_id: pid }) as any);
    expect(r!.status).toBe(200);
    const body = await r!.json() as any;
    const call = (ai.generate.mock.calls[0] as any)[0];
    expect(call.task).toBe("tip_analysis");
    expect(call.user).toContain("TYP: Ekaterina Alexandrova wygra mecz (kurs 1,65).");
    expect(call.user).toContain("Nasza prognoza: prawdopodobieństwo wygranej Ekaterina Alexandrova 68%, rywala 32%.");
    expect(call.user).toContain("News (Owltips): Alexandrova w półfinale.");
    expect(body.model).toBe("Gemma 4 26B");
    expect(body.warnings.join(" ")).toContain("Nazwy spoza danych: Kowalski");
  });
  it("zwraca 429 po wyczerpaniu dziennego limitu i 400 dla złych danych", async () => {
    const ai = { generate: async () => ({ ok: false, error: "daily_limit" }) };
    const r = await handleAiAdmin(new Request("https://x", { method: "POST" }), new URL("https://x/admin/ai/tip-analysis"), sql, deps(ai, { proposal_id: pid }) as any);
    expect(r!.status).toBe(429);
    const bad = await handleAiAdmin(new Request("https://x", { method: "POST" }), new URL("https://x/admin/ai/tip-analysis"), sql, deps(ai, { event_id: "x' OR 1=1" }) as any);
    expect(bad!.status).toBe(400);
  });
  it("propozycja z reguł: zakład, kursy i notatka reguły z bazy, także linia zawodnika", async () => {
    const start = new Date(Date.now() + 864e5).toISOString(), prices = [{ provider: "sts", pick: "home", line: null, price: 1.6, open_line: null, open_price: 1.7 }];
    const rule = { sport: "nba", event_id: null, match_key: "", market_key: "NBA_PLAYER_POINTS", selection_key: "derrick jones|over", line: 7.5, label: "Derrick Jones powyżej 7,5 punktu", odds: 1.85, odds_source: "sts", evidence: [{ note: "Pokrył w 14 z ostatnich 20 meczów", books: [{ provider: "sts", open: 1.95, current: 1.85 }, { provider: "betfan", open: 1.9, current: 1.8 }] }] };
    const { loadOffers } = await import("./sport-tips"), base = async (s: TemplateStringsArray) => { const q = s.join("?"); return q.includes("rule_proposals") ? [rule] : q.includes("nba_matches") ? [{ provider: "sts", id: "1", home_key: "GSW", away_key: "DEN", start_at: start, prices }] : []; };
    rule.match_key = (await loadOffers(base as any, "nba"))[0]!.match_key;
    const row = (id: string, team: string) => ({ id, team, pos: 3, w: 20, l: 10, p: 30 }), ai = { generate: vi.fn(async () => ({ ok: true, text: "Szkic." })) };
    const d = { ...deps(ai, { rule_id: pid }), bucket: { get: async () => ({ text: async () => JSON.stringify({ tables: [{ rows: [row("GSW", "Golden State Warriors"), row("DEN", "Denver Nuggets")] }] }) }) } };
    const url = new URL("https://x/admin/ai/tip-analysis"), r = await handleAiAdmin(new Request(url, { method: "POST" }), url, base as any, d as any); expect(r!.status).toBe(200);
    const user = (ai.generate.mock.calls[0] as any)[0].user as string; expect(user).toContain("TYP: Derrick Jones powyżej 7,5 punktu (Punkty zawodnika), kurs 1,85."); expect(user).toContain("- Pokrył w 14 z ostatnich 20 meczów."); expect(user).toContain("u 2 bukmacherów");
    const gone = await handleAiAdmin(new Request(url, { method: "POST" }), url, (async () => []) as any, d as any); expect(gone!.status).toBe(409);
  });
  it("503 bez wiązania AI", async () => {
    const r = await handleAiAdmin(new Request("https://x", { method: "GET" }), new URL("https://x/admin/ai/settings"), sql, deps(undefined, null) as any);
    expect(r!.status).toBe(503);
  });
});

describe("asystent redaktora (25.12.2026)", () => {
  const post = (path: string, ai: any, body: any) => handleAiAdmin(new Request("https://x" + path, { method: "POST" }), new URL("https://x" + path), sql, deps(ai, body) as any);
  it("zdjęcie główne: osoba z Wikimedia, bez zdjęcia obraz AI, tryb wybrany ręcznie", async () => {
    const scene = "Empty dressing room with plain shirts on hooks and boots on the floor, soft morning light", image = vi.fn(async (_: any) => ({ ok: true, image: "data:image/jpeg;base64,/9j/x", model: "FLUX" })), body = { title: "Richarlison odchodzi z klubu", category: "football", avoid: ["Stara scena"], quality: "best" };
    const ai = (subject: any) => ({ generate: vi.fn(async (_: any) => ({ ok: true, text: JSON.stringify({ subject, subject_type: subject ? "person" : null, scene, alt: "Pusta szatnia piłkarska" }) })), image }), run = async (a: any, b: any = body) => { const r = (await post("/admin/ai/cover", a, b))!; return { status: r.status, d: await r.json() as any }; };
    const v = (value: any) => [{ mainsnak: { datavalue: { value } } }], wiki = vi.fn(async (u: any) => { const q = new URL(String(u)).searchParams; return Response.json(q.get("action") === "wbsearchentities" ? { search: [{ id: "Q1" }] } : q.get("action") === "wbgetentities" ? { entities: { Q1: { labels: { pl: { value: "Richarlison" } }, descriptions: { en: { value: "Brazilian association football player" } }, claims: { P31: v({ id: "Q5" }), P18: v("R.jpg") } } } }
      : { query: { pages: [{ title: "File:R.jpg", imageinfo: [{ mime: "image/jpeg", width: 2000, height: 1500, url: "https://upload.wikimedia.org/R.jpg", descriptionurl: "https://commons.wikimedia.org/wiki/File:R.jpg", extmetadata: { Artist: { value: "Ola" }, LicenseShortName: { value: "CC BY 2.0" } } }] }] } }); });
    vi.stubGlobal("fetch", wiki);
    try {
      expect((await run(ai("Richarlison"))).d).toMatchObject({ kind: "photos", label: "Richarlison", photos: [{ credit: { author: "Ola", license: "CC BY 2.0" } }] }); expect(image).not.toHaveBeenCalled();
      expect((await run(ai("Richarlison"), { ...body, mode: "ai" })).d).toMatchObject({ kind: "ai", scene, from_text: true }); expect(image.mock.calls[0]![0]).toMatchObject({ width: 1200, height: 640, quality: "best" });
      expect((await run(ai(null))).d.kind).toBe("ai"); expect((await run(ai(null), { ...body, mode: "photo" })).status).toBe(422);
      wiki.mockImplementation(async () => new Response("x", { status: 500 })); expect((await run(ai("Richarlison"))).d.kind).toBe("ai"); expect((await run(ai("Richarlison"), { ...body, mode: "photo" })).status).toBe(502);
      wiki.mockImplementation(async () => Response.json({ search: [] })); expect((await run(ai("Richarlison"), { ...body, mode: "photo" })).status).toBe(404);
    } finally { vi.unstubAllGlobals(); }
    expect((await run(ai(null), { title: "" })).status).toBe(422); expect((await run({ ...ai(null), image: async () => ({ ok: false, error: "image_limit" }) })).status).toBe(429); expect((await run({ ...ai(null), image: async () => ({ ok: false, error: "image_failed" }) })).status).toBe(502);
  });
  it("grafika z szablonu: dane z modelu albo poprawione ręcznie, awaria Wikimedia nie blokuje", async () => {
    const ai = { generate: vi.fn(async (_: any) => ({ ok: true, text: '{"template":"injury","person":"Richarlison","club":"Tottenham","other":null,"note":null}' })) }; vi.stubGlobal("fetch", async () => new Response("x", { status: 500 }));
    try {
      const r = (await post("/admin/ai/cover-card", ai, { title: "Richarlison kontuzjowany, Tottenham bez napastnika", category: "tennis" }))!; expect(await r.json()).toMatchObject({ template: "injury", person: "Richarlison", club: "Tottenham", photos: [], failed: true, next: null });
      ai.generate.mockClear(); const g = (await post("/admin/ai/cover-card", ai, { template: "transfer", club: "Arsenal", other: "Chelsea" }))!; expect(await g.json()).toMatchObject({ template: "transfer", club: "Arsenal", other: "Chelsea" }); expect(ai.generate).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
    expect((await post("/admin/ai/cover-card", ai, { title: "" }))!.status).toBe(422);
    const say = { generate: vi.fn(async (_: any) => ({ ok: true, text: '{"show_photo":false}' })) }; expect(await (await post("/admin/ai/cover-card", say, { command: "usuń zdjęcie zawodnika", state: { big: "Injured" } }))!.json()).toEqual({ patch: { show_photo: false } }); expect((await post("/admin/ai/cover-card", say, { command: " " }))!.status).toBe(422);
  });
  it("szkic newsa: opisy z wszystkich źródeł, tabela i wpisy o tej samej osobie; długość z ilości faktów", async () => {
    const id = "a".repeat(24), long = "Reprezentant kraju podpisał umowę do 2029 roku i od poniedziałku trenuje z zespołem. ".repeat(4), draft = { title: "Doumbia w Marítimo", lead: "Klub potwierdził transfer.", body_markdown: "Doumbia podpisał umowę do 2029 roku.", tags: ["Marítimo"] };
    const ai = { generate: vi.fn(async (x: any) => ({ ok: true, text: x.task === "news_names" ? '{"person":"Idrissa Doumbia","club":"Marítimo","other":null}' : JSON.stringify(draft) })) };
    const news = { itemsByIds: async () => ({ ok: true, items: [{ id, sport: "football", source: "Maisfutebol", url: "https://a.pt/1", title: "Marítimo contrata Idrissa Doumbia", description: "Ex-Sporting", published_at: "2026-12-30T15:48:00Z", candidates: [], mentions: [{ id: "b".repeat(24), source: "Record", title: "Doumbia assina", description: long, at: "2026-12-30T16:00:00Z", c: "official" }], trust: "official" }] }),
      aboutPerson: vi.fn(async () => ({ ok: true, items: [{ id: "c".repeat(24), source: "Bola na Rede", url: "https://b.pt/2", title: "Idrissa Doumbia volta", description: "Médio volta a Portugal" }] })) };
    const bucket = { get: async (k: string) => (k === "standings/liga-portugal.json" ? { json: async () => ({ as_of: "2026-12-29", tables: [{ title: null, rows: [{ id: "Maritimo", team: "Marítimo", pos: 14, pts: 15, p: 16, w: 4, d: 3, l: 9, gf: 14, ga: 25 }] }] }) } : null) };
    vi.stubGlobal("fetch", async (u: string) => Response.json(u.includes("wbsearch") ? { search: [{ id: "Q1" }] } : u.includes("claims") ? { entities: { Q1: { descriptions: { en: { value: "Ivorian association football player" } }, claims: { P31: [{ mainsnak: { datavalue: { value: { id: "Q5" } } } }], P569: [{ mainsnak: { datavalue: { value: { time: "+1998-04-14T00:00:00Z", precision: 11 } } } }] } } } } : { entities: {} }));
    try {
      const r = (await handleAiAdmin(new Request("https://x/admin/ai/news-draft", { method: "POST" }), new URL("https://x/admin/ai/news-draft"), (async () => []) as any, { ...deps(ai, { item_ids: [id] }), news, bucket } as any))!, b = await r.json() as any, user = ai.generate.mock.calls.map((c) => c[0]).find((x: any) => x.task === "news_article").user;
      expect(user).toContain("Reprezentant kraju"); expect(user).toContain("Médio volta a Portugal"); expect(user).toContain("Marítimo: 14. miejsce w tabeli, 15 pkt w 16 meczach"); expect(user).toContain("data urodzenia 14.04.1998"); expect(user).toContain("DZIŚ: "); expect(user).toMatch(/DŁUGOŚĆ: ok\. 80–140 słów/);
      expect(b.source_items.map((x: any) => x.source)).toEqual(["Maisfutebol", "Bola na Rede"]); expect(b.material).toMatchObject({ sources: 3, thin: false }); expect(b.material.facts.length).toBeGreaterThan(2);
    } finally { vi.unstubAllGlobals(); }
  });
  it("poprawia zaznaczenie i ostrzega o liczbach spoza tekstu", async () => {
    const ai = { generate: vi.fn(async () => ({ ok: true, text: "„Bramkarz zagra w 3 meczu.”", model: "m" })) };
    const d: any = await (await post("/admin/ai/edit", ai, { action: "shorten", text: "Bramkarz zagra w najbliższym meczu.", title: "Powrót", body: "Bramkarz wraca." }))!.json();
    expect(d.text).toBe("Bramkarz zagra w 3 meczu."); expect(d.warnings.join()).toContain("Liczby spoza danych: 3");
    expect((await post("/admin/ai/edit", ai, { action: "hack", text: "abc" }))!.status).toBe(400); expect((await post("/admin/ai/edit", ai, { action: "constructor", text: "abc" }))!.status).toBe(400);
    expect((await post("/admin/ai/edit", ai, { action: "fix", text: "a".repeat(3001) }))!.status).toBe(400);
  });
  it("pola: tytuły, kategoria tylko z listy", async () => {
    const ai = { generate: async () => ({ ok: true, text: '```json\n{"titles":["A","B","A"],"lead":"L","seo_title":"S","meta_description":"M","category":"curling","tags":["NHL"]}\n```', model: "m" }) };
    const d: any = await (await post("/admin/ai/fields", ai, { title: "T", body: "x ".repeat(80) }))!.json();
    expect(d.ideas).toMatchObject({ titles: ["A", "B"], category: null, tags: ["NHL"] });
    expect((await post("/admin/ai/fields", ai, { title: "T", body: "krótko" }))!.status).toBe(422);
  });
  it("post na X do pisanego newsa: po angielsku, z miejscem na link, bez obcych liczb", async () => {
    const news = { title: "Iga Świątek wraca do gry", lead: "Polka zagra w Melbourne 12 stycznia.", body: "To jej pierwszy mecz od 3 miesięcy. Nagroda to 1 200 000 dolarów." }, ai = (...t: string[]) => ({ generate: vi.fn(async (_: any) => ({ ok: true, text: t.length > 1 ? t.shift()! : t[0]!, model: "m" })) }), run = async (a: any, b: any = news) => { const r = (await post("/admin/ai/x-post", a, b))!; return [r.status, await r.json() as any] as const; };
    expect(await run(ai('"Iga Świątek returns in Melbourne on 12 January, playing for $1,200,000."'))).toEqual([200, { text: "Iga Świątek returns in Melbourne on 12 January, playing for $1,200,000.", model: "m" }]);
    const second = ai("Iga Świątek returns after 5 months away.", "Iga Świątek is back after 3 months away."); expect((await run(second))[1].text).toContain("3 months"); expect(second.generate).toHaveBeenCalledTimes(2);
    for (const bad of ["Iga wraca do gry po przerwie, znów będzie grała.", "Iga is back #tennis and ready to play.", "x".repeat(256), "Bet on Iga at Superbet before the match."]) expect((await run(ai(bad)))[0], bad).toBe(422);
    expect((await run(ai("x"), { title: "Test", body: "krótko" }))[0]).toBe(422);
  });
});
