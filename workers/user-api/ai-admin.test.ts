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

    const ai = { generate: vi.fn(async () => ({ ok: true, text: "Ekaterina Alexandrova ma 68% szans według modelu, a Joanna Garland 32%. Jan Kowalski uważa inaczej.", model: "Gemma 4 26B", neurons: 14 })) };
    const r = await handleAiAdmin(new Request("https://x/admin/ai/tip-analysis", { method: "POST" }), new URL("https://x/admin/ai/tip-analysis"), sql, deps(ai, { proposal_id: pid }) as any);
    expect(r!.status).toBe(200);
    const body = await r!.json() as any;
    const call = (ai.generate.mock.calls[0] as any)[0];
    expect(call.task).toBe("tip_analysis");
    expect(call.user).toContain("TYP: Ekaterina Alexandrova wygra mecz (kurs 1,65, STS).");
    expect(call.user).toContain("Model Owltips: prawdopodobieństwo wygranej Ekaterina Alexandrova 68%, rywala 32%.");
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
  it("503 bez wiązania AI", async () => {
    const r = await handleAiAdmin(new Request("https://x", { method: "GET" }), new URL("https://x/admin/ai/settings"), sql, deps(undefined, null) as any);
    expect(r!.status).toBe(503);
  });
});

describe("asystent redaktora (25.12.2026)", () => {
  const post = (path: string, ai: any, body: any) => handleAiAdmin(new Request("https://x" + path, { method: "POST" }), new URL("https://x" + path), sql, deps(ai, body) as any);
  it("zdjęcie główne: scena z tekstu, zapas po złej scenie, kolejna próba omija poprzednie", async () => {
    const scene = "Empty dressing room with plain shirts on hooks and boots on the floor, soft morning light", image = vi.fn(async (_: any) => ({ ok: true, image: "data:image/jpeg;base64,/9j/x", model: "FLUX" })), body = { title: "Richarlison odchodzi z klubu", category: "football", avoid: ["Stara scena"], quality: "best" };
    const ai = { generate: vi.fn(async (_: any) => ({ ok: true, text: JSON.stringify({ scene, alt: "Pusta szatnia piłkarska" }) })), image }, d: any = await (await post("/admin/ai/cover", ai, body))!.json();
    expect(d).toMatchObject({ image: "data:image/jpeg;base64,/9j/x", scene, alt: "Pusta szatnia piłkarska", from_text: true }); expect(image.mock.calls[0]![0]).toMatchObject({ width: 1200, height: 640, quality: "best" }); expect(image.mock.calls[0]![0].prompt).toContain("no recognizable people"); expect(ai.generate.mock.calls[0]![0].user).toContain("Stara scena");
    const bad = { generate: async () => ({ ok: true, text: JSON.stringify({ scene: "Footballer Richarlison waving to the crowd at an airport in the evening", alt: "Richarlison na lotnisku" }) }), image }, e: any = await (await post("/admin/ai/cover", bad, body))!.json(); expect(e.from_text).toBe(false); expect(e.scene + e.alt).not.toContain("Richarlison");
    expect((await post("/admin/ai/cover", ai, { title: "" }))!.status).toBe(422); expect((await post("/admin/ai/cover", { ...ai, image: async () => ({ ok: false, error: "image_limit" }) }, body))!.status).toBe(429); expect((await post("/admin/ai/cover", { ...ai, image: async () => ({ ok: false, error: "image_failed" }) }, body))!.status).toBe(502);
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
});
