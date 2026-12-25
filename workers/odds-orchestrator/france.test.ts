import { describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => ({}));
import { collectFrance } from "./france";
const step = { do: async (_n: string, a: any, b?: any) => (b ?? a)() } as any;
describe("partia francuska", () => {
  it("ścieżka firmy, cztery dyscypliny, cała oferta jednym zapytaniem u bet365", async () => {
    const urls: string[] = [], http = { read: async (u: string) => { urls.push("GET " + u); return { events: [{ id: "1" }] }; }, write: async (u: string) => { urls.push("POST " + u); return u.endsWith("sync-all") ? { discovered: 3, read: 3, prices: 9, errors: [] } : { read: 1, prices: 2, changed: 1, errors: [] }; } };
    const r = await collectFrance(step, "https://fr.example/", "t", http, ["winamax", "bet365"]);
    expect(Object.keys(r.winamax_fr!)).toEqual(["football", "nba", "nhl", "tennis"]); expect(r.bet365_fr!.tennis).toMatchObject({ discovered: 3, prices: 9 });
    expect(urls).toContain("GET https://fr.example/winamax/football/discover?horizon_hours=168"); expect(urls).toContain("POST https://fr.example/winamax/tennis/sync"); expect(urls.filter((u) => u.includes("bet365"))).toEqual(["football", "nba", "nhl", "tennis"].map((s) => `POST https://fr.example/bet365/${s}/sync-all`));
  });
  it("odmowa jednej firmy zatrzymuje tylko ją", async () => {
    const http = { read: async (u: string) => { if (u.includes("unibet")) throw new Error("unibet_fr HTTP 403"); return { events: [] }; }, write: async () => ({}) };
    const r = await collectFrance(step, "https://fr.example", "t", http, ["unibet", "betclic"]);
    expect(Object.keys(r.unibet_fr!)).toEqual(["football"]); expect(Object.keys(r.betclic_fr!)).toHaveLength(4);
  });
});
