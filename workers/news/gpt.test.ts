import { afterEach, describe, expect, it, vi } from "vitest";
import { ask, outputText, usageOf } from "./gpt";
import { tipBody } from "./tip-editor";
afterEach(() => vi.unstubAllGlobals());
const q = { system: "s", input: "i", schema: { type: "object" } };
describe("GPT", () => {
  it("koszt: powtórzony początek zapytania jest tańszy", () => {
    expect(usageOf({ usage: { input_tokens: 1_000_000, input_tokens_details: { cached_tokens: 500_000 }, output_tokens: 100_000 } }).usd).toBeCloseTo(0.05 + 0.005 + 0.05); expect(usageOf({ usage: { input_tokens: 1000, input_tokens_details: { cache_write_tokens: 1000 } } }).usd).toBeCloseTo(0.000125); expect(usageOf(null).usd).toBe(0);
  });
  it("urwana odpowiedź odpada, myśli modelu nie trafiają do tekstu", () => {
    expect(outputText({ status: "incomplete", output: [{ type: "message", content: [{ type: "output_text", text: "{" }] }] })).toBeNull();
    expect(outputText({ status: "completed", output: [{ type: "reasoning", summary: [] }, { type: "message", content: [{ type: "output_text", text: "{}" }] }] })).toBe("{}");
  });
  it("klucz tylko w nagłówku, bez zapisu u OpenAI; błąd bez treści odpowiedzi", async () => {
    let seen: any; vi.stubGlobal("fetch", async (u: string, o: any) => { seen = { u, o }; return new Response(JSON.stringify({ error: { code: "insufficient_quota", message: "tajne" } }), { status: 429 }); });
    expect(await ask(" K\n", q)).toMatchObject({ text: null, error: "429:insufficient_quota" }); expect(seen.o.headers.authorization).toBe("Bearer K"); const b = JSON.parse(seen.o.body); expect([b.store, b.instructions, b.text.format.strict]).toEqual([false, "s", true]); expect(seen.o.body).not.toContain("K");
    vi.stubGlobal("fetch", async () => { throw new TypeError("sieć"); }); expect((await ask("K", q)).error).toBe("TypeError");
  });
  it("ścisły schemat: każdy obiekt zabrania dodatkowych pól i wymaga wszystkich", () => {
    const walk = (s: any): void => { if (s?.type === "object") { expect(s.additionalProperties).toBe(false); expect(s.required).toEqual(Object.keys(s.properties)); Object.values(s.properties).forEach(walk); } if (s?.items) walk(s.items); }; const s = tipBody([], []).schema; expect((s as any).type).toBe("object"); walk(s);
  });
});
