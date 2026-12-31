import { beforeEach, describe, expect, it, vi } from "vitest";

const drop = { event_id: "e1", event_start: "2026-12-27T15:00:00Z", home_player: "Iga", away_player: "Coco", tournament_name: "WTA",
  drops: [{ market: { canonical_market_id: "TENNIS_MATCH_WINNER", canonical_line: null }, selection: "player_a", bookmaker_count: 3, best_drop: { provider: "sts", opening_odds: 2, current_odds: 1.8, drop_pct: 10 }, bookmakers: [{ provider: "sts", opening_odds: 2, current_odds: 1.8 }, { provider: "betclic", opening_odds: 2, current_odds: 1.9 }], others: [{ provider: "lvbet", opening_odds: 2, current_odds: 1.88 }] }] };
let tennis: any = { ok: true, events: [drop] }, others: any[] = [];
vi.mock("../shared/dropping-odds", async (load) => ({ ...await load<object>(), readDroppingOddsFromSnapshots: async () => tennis }));
vi.mock("../shared/football-drops", async (load) => ({ ...await load<object>(), readFootballDrops: async () => others.slice(0, 1) }));
vi.mock("../shared/us-drops", async (load) => ({ ...await load<object>(), readUsDrops: async () => others.slice(1) }));
vi.mock("../shared/tennis-country", async (load) => ({ ...await load<object>(), readTennisDrops: async (_b: unknown, scope: string) => ({ generated_at: "x", events: scope === "de" ? [{ ...drop, drops: [{ ...drop.drops[0], best_drop: { provider: "betano_de", drop_pct: 12 } }] }] : [drop] }) }));
vi.mock("./value-track", () => ({ trackValue: async () => ({ ok: true }), trackRows: async () => [] }));
import { AlertsRpc } from "./index";
import { normalizePrefs, tipCandidates, tipDigest } from "./lib";

const sub = (id: string) => ({ auth_user_id: id, chat_id: "chat-" + id, plan: "premium", is_owner: 0, active: 1, linked_at: 1,
  prefs: JSON.stringify({ quiet: { enabled: false }, move: { enabled: true }, news: { enabled: true } }) });
let region = ["ma", "wygaslo"], saved = "pl";
const DB = { batch: async () => [], prepare: (q: string) => { const st: any = { bind: () => st, run: async () => ({}), first: async () => null,
  all: async () => ({ results: q.includes("FROM bot_state") ? region.map((id) => ({ k: "books:" + id, v: saved })) : q.includes("FROM subscriptions") ? [sub("ma"), sub("wygaslo")] : [] }) }; return st; } };
const sent: Array<{ chat: string; text: string }> = [];
beforeEach(() => {
  sent.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (u: string, o: any) => { if (String(u).endsWith("/sendMessage")) { const b = JSON.parse(o.body); sent.push({ chat: b.chat_id, text: b.text }); } return new Response(JSON.stringify({ ok: true })); }));
});
const tip = (id: string, community: boolean, more = {}) => ({ id, community, label: (community ? "SPOLECZNOSC" : "REDAKCJA") + " wygra", market_key: "FOOTBALL_1X2", odds: 2.1, provider: "sts", tournament_name: "L", event_start: "2099-01-01T00:00:00Z", home_player: "A", away_player: "B", side: "up", up: 4, down: 1, fresh: true, enough: true, ...more });
const bot = (premiumUsers: any) => new (AlertsRpc as any)({}, { DB, TELEGRAM_BOT_TOKEN: "1:a", BOT_USERNAME: "b", WEBHOOK_URL: "https://x.invalid", ACCESS: premiumUsers && { premiumUsers, newTips: async () => ({ ok: true, tips: [tip("1", false), tip("2", true)] }) } }) as AlertsRpc;
const run = (premiumUsers: any) => bot(premiumUsers).dispatch(), after = (premiumUsers: any) => bot(premiumUsers).dispatchAbroad();
const kinds = (who: string) => sent.filter((x) => x.chat === "chat-" + who).map((x) => /REDAKCJA/.test(x.text) ? "redakcja" : /SPOLECZNOSC/.test(x.text) ? "spolecznosc" : /: <b>−10%/.test(x.text) ? "spadki" : /: <b>−7%/.test(x.text) ? "srednia" : /: <b>−12%/.test(x.text) ? "niemcy" : "?");

describe("wysyłka alertów", () => {
  it("spadki i typy redakcji tylko do Premium, typy społeczności tylko temu, kto je włączył (31.12.2026)", async () => {
    const ask = vi.fn(async () => ({ ok: true, ids: ["ma"] }));
    expect(await run(ask)).toMatchObject({ ok: true, subscribers: 2, dropping_sent: 1, tips_sent: 1 });
    expect(ask).toHaveBeenCalledWith(["ma", "wygaslo"]); expect(kinds("ma").sort()).toEqual(["redakcja", "spadki"]); expect(kinds("wygaslo")).toEqual([]);
  });
  it("zaraz po publikacji: typ i na dole kurs, bez nagłówka, bukmachera i stopki", async () => {
    expect(await bot(async () => ({ ok: true, ids: ["ma"], locales: { ma: "pl" }, zones: { ma: "Europe/Warsaw" } })).sendTips()).toMatchObject({ tips_sent: 1 }); expect(kinds("ma")).toEqual(["redakcja"]); expect(kinds("wygaslo")).toEqual([]);
    expect(sent[0]!.text).toMatch(/^<b>A – B<\/b>\nL · 01\.01, \d\d:\d\d\n<b>REDAKCJA wygra<\/b>\nKurs: <b>2\.10<\/b>$/);
  });
  it("ostatnie wejście spoza Polski: średni spadek u wszystkich bukmacherów, typ ten sam (30.12.2026, 23:27)", async () => {
    region = []; try { expect(await run(async () => ({ ok: true, ids: ["ma"] }))).toMatchObject({ dropping_sent: 0, tips_sent: 1 }); expect(await after(async () => ({ ok: true, ids: ["ma"] }))).toMatchObject({ dropping_sent: 1 }); } finally { region = ["ma", "wygaslo"]; }
    expect(kinds("ma")).toEqual(["redakcja", "srednia"]); expect(sent[1]!.text).toMatch(/−7%<\/b>\n<s>2\.00<\/s> → <b>1\.86<\/b>$/); expect(kinds("wygaslo")).toEqual([]); const abroad = sent[0]!.text; sent.length = 0;
    expect(await after(async () => ({ ok: true, ids: ["ma"] }))).toMatchObject({ subscribers: 0, dropping_sent: 0 }); expect(sent).toEqual([]);
    expect(await run(async () => ({ ok: true, ids: ["ma"] }))).toMatchObject({ dropping_sent: 1 }); expect(abroad).toMatch(/\d (?:AM|PM) ET\n<b>REDAKCJA to win<\/b>\nOdds: <b>2\.10<\/b>$/); expect(sent.some((x) => x.text === abroad)).toBe(true); /* bez wyboru języka po angielsku, z każdego kraju (31.12.2026, 20:50) */
  });
  it("kraj z ustawień decyduje, czyj to spadek, bez dopisku 18+ (30.12.2026)", async () => {
    const as = async (l: string) => { const who = async () => ({ ok: true, ids: ["ma"], locales: { ma: l } }); await run(who); await after(who); };
    await as("us"); expect(kinds("ma")).toEqual(["redakcja", "srednia"]); sent.length = 0; await as("de"); expect(kinds("ma")).toEqual(["redakcja", "niemcy"]); sent.length = 0;
    saved = "de"; await as("pl-PL"); expect(kinds("ma")).toEqual(["redakcja", "niemcy"]); saved = "pl"; region = []; sent.length = 0;
    try { await as("pl-PL"); expect(kinds("ma")).toEqual(["redakcja", "srednia"]); sent.length = 0; await as("pl"); expect(kinds("ma")).toEqual(["redakcja", "spadki"]); } finally { region = ["ma", "wygaslo"]; }
    for (const x of sent) expect(x.text).not.toMatch(/18\+|gwaranc|STS|betclic|betano/i);
  });
  it("spadki ze wszystkich dyscyplin; brak danych tenisa nie zabiera pozostałych (30.12.2026, 23:32)", async () => {
    others = ["football", "nhl", "f1"].map((sport) => ({ ...drop, sport, event_id: sport, home_player: "Mecz " + sport }));
    try { expect(await run(async () => ({ ok: true, ids: ["ma"] }))).toMatchObject({ dropping_sent: 4 }); sent.length = 0; tennis = { ok: false, error: "x" }; expect(await run(async () => ({ ok: true, ids: ["ma"] }))).toMatchObject({ dropping_sent: 3 }); expect(sent.map((x) => x.text).join()).toMatch(/Mecz football[^]*Mecz nhl[^]*Mecz f1/); }
    finally { others = []; tennis = { ok: true, events: [drop] }; }
  });
  it("próg głosów na TAK, typ na NIE i dwa wywołania naraz (31.12.2026, 21:23)", async () => {
    const list = [tip("1", false, { up: 0, down: 0, enough: false }), tip("2", false, { up: 9, down: 1, fresh: false }), tip("3", true, { up: 17, down: 3 }), tip("4", true, { side: "down", up: 1, down: 9 }), tip("5", true, { up: 79, down: 21 })];
    const ids = (tips: any, crowd: any) => { const p = normalizePrefs({ tips, crowd }); return [tipCandidates(list as any, false, p.tips.min_yes), tipCandidates(list as any, true, p.crowd.min_yes)].map((x) => x.map((c) => c.tip.id).join("")); };
    expect(ids({}, {})).toEqual(["1", "345"]); expect(ids({ min_yes: 80 }, { min_yes: 80 })).toEqual(["2", "3"]); expect(ids({ min_yes: 95 }, { min_yes: 1 })).toEqual(["", "35"]);
    expect(normalizePrefs({ community: { enabled: true }, tips: { min_yes: 300 } })).toMatchObject({ tips: { enabled: true, min_yes: 100 }, crowd: { enabled: false, min_yes: 0 } });
    const last = (i: number) => tipDigest([{ key: "t", tip: list[i] as any }], 0).split("\n").pop(); expect([last(1), last(2), last(3)]).toEqual(["Kurs: <b>2.10</b>", "Społeczność: <b>85% na TAK</b>", "Społeczność: <b>90% na NIE</b>"]);
    const real = DB.batch; (DB as any).batch = async (q: any[]) => q.map(() => ({ meta: { changes: 0 } })); try { expect(await bot(async () => ({ ok: true, ids: ["ma"] })).sendTips()).toMatchObject({ tips_sent: 0 }); expect(sent).toEqual([]); } finally { DB.batch = real; }
  });
  it("gdy nie da się sprawdzić planu, nie wysyła nic", async () => {
    for (const ask of [async () => ({ ok: false, ids: [] }), async () => { throw new Error("down"); }, null]) expect(await run(ask)).toMatchObject({ ok: false, error: "access_unavailable" });
    expect(sent).toEqual([]);
  });
});
