import { afterEach, describe, expect, it, vi } from "vitest";
import state from "./__fixtures__/state.json";
import { readPrices, toMatch } from "../shared/football";
import worker from "./index";
import { readState, toMatches, toRawMarkets, type WinamaxState } from "./page";

const list = state.list as unknown as WinamaxState, match = state.match as unknown as WinamaxState, now = Date.parse("2026-12-25T08:00:00Z");
const html = (s: unknown) => `<script type="text/javascript">\n var PRELOADED_STATE = ${JSON.stringify(s)};var BETTING = {"a":1};</script>`;
const all = { home: 2.45, draw: 3.6, away: 2.35, over25: 1.56, under25: 1.9, btts_yes: 1.48, btts_no: 2 };
afterEach(() => vi.unstubAllGlobals());

describe("Winamax.fr: publiczna strona", () => {
  it("wycina stan ze strony, także gdy w tekście są nawiasy i cudzysłowy", () => {
    const s = { ...list, teasers: [{ rule: 'a } { "b" \\' }] }; expect(readState(html(s))).toEqual(s);
    expect(() => readState("<html></html>")).toThrow(/brak stanu/); expect(() => readState('PRELOADED_STATE = {"a":{')).toThrow(/ucięty/); expect(() => readState('PRELOADED_STATE = {"a":1}')).toThrow(/niepełny/);
  });
  it("mecze trafiają do naszych lig, zakład na mistrza odpada", () => {
    const m = toMatches(list, 1); expect(m).toHaveLength(3);
    expect(m.map((x) => toMatch(x, now, 12 * 86400e3)?.league)).toEqual(["F1", "F1", "E1"]);
    expect(toMatch(m.find((x) => x.home === "Brest")!, now, 12 * 86400e3)).toMatchObject({ id: "72036364", away: "Marseille", start: "2027-01-02T16:00:00.000Z" });
  });
  it("prawdziwy mecz: 1X2, 2,5 gola i obie strzelą; połowy i rynki drużyn odpadają", () => {
    const r = readPrices(toRawMarkets(match, "72036364", "football"), { home: "Brest", away: "Marseille" });
    expect(Object.fromEntries(r.prices.map((p) => [p.pick, p.price]))).toEqual(all); expect(r.ambiguous).toEqual([]);
  });
  it("Worker tylko czyta i zatrzymuje się po odmowie", async () => {
    const call = (p: string, method = "GET") => worker.fetch(new Request("https://x" + p, { method }), {});
    expect((await call("/football/sync", "POST")).status).toBe(405);
    const f = vi.fn(async (_url: string) => new Response("nie", { status: 403 })); vi.stubGlobal("fetch", f);
    const r = await call("/football/discover"); expect(r.status).toBe(502); expect(await r.json()).toMatchObject({ error: "winamax_fr HTTP 403" }); expect(f).toHaveBeenCalledTimes(1);
  });
});
