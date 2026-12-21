import { describe, expect, it, vi } from "vitest";
import { handleAiAdmin } from "./ai-admin";

const deps = (ai: any, body: any) => ({
  json: (b: unknown, status = 200) => new Response(JSON.stringify(b), { status }),
  error: (status: number, code: string) => new Response(JSON.stringify({ error: code }), { status }),
  readJson: async () => body, bucket: undefined, ai, news: { published: async () => ({ items: [{ source: "OwlTips", summary: "Alexandrova w półfinale." }] }) },
});
const pid = "11111111-1111-4111-8111-111111111111";
const sql = vi.fn(async () => [{ event_id: "d8e575dd-5938-412f-bc60-c9977d4987f6", selection_key: "player_a", scheduled_at: "2026-12-20T15:00:00Z",
  player_a: "Ekaterina Alexandrova", player_b: "Joanna Garland", tournament: { tournament_name: "Open BLS de Limoges", tour: "WTA", surface: "Hard", indoor: true },
  decision: { chosen: { best_odds: 1.65, best_provider: "sts" }, market: { books: 5 }, sides: [{ side: "A", p_model: 0.68 }, { side: "B", p_model: 0.32 }] } }]) as any;

describe("POST /admin/ai/tip-analysis", () => {
  it("buduje fakty z propozycji, woła AI i zwraca szkic z kontrolą", async () => {

    const ai = { generate: vi.fn(async () => ({ ok: true, text: "Ekaterina Alexandrova ma 68% szans według modelu, a Joanna Garland 32%. Jan Kowalski uważa inaczej.", model: "Gemma 4 26B", neurons: 14 })) };
    const r = await handleAiAdmin(new Request("https://x/admin/ai/tip-analysis", { method: "POST" }), new URL("https://x/admin/ai/tip-analysis"), sql, deps(ai, { proposal_id: pid }) as any);
    expect(r!.status).toBe(200);
    const body = await r!.json() as any;
    const call = (ai.generate.mock.calls[0] as any)[0];
    expect(call.task).toBe("tip_analysis");
    expect(call.user).toContain("TYP: Ekaterina Alexandrova wygra mecz (kurs 1,65, STS).");
    expect(call.user).toContain("Model OwlTips: prawdopodobieństwo wygranej Ekaterina Alexandrova 68%, rywala 32%.");
    expect(call.user).toContain("News (OwlTips): Alexandrova w półfinale.");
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
  it("503 bez wiązania AI", async () => {
    const r = await handleAiAdmin(new Request("https://x", { method: "GET" }), new URL("https://x/admin/ai/settings"), sql, deps(undefined, null) as any);
    expect(r!.status).toBe(503);
  });
});
