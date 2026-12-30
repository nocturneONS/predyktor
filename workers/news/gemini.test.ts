import { afterEach, describe, expect, it, vi } from "vitest";
import { ask, outputText, price, usageOf } from "./gemini";
afterEach(() => vi.unstubAllGlobals());
const q = { system: "s", input: "i", schema: { type: "object" } };
describe("Gemini", () => {
  it("koszt: myślenie liczone jak odpowiedź, od 1.01.2027 dwa razy drożej", () => {
    const r = { usageMetadata: { promptTokenCount: 1_000_000, cachedContentTokenCount: 500_000, candidatesTokenCount: 60_000, thoughtsTokenCount: 40_000 } };
    expect(usageOf(r, Date.UTC(2026, 11, 31)).usd).toBeCloseTo(0.375 + 0.0375 + 0.375); expect(usageOf(r, Date.UTC(2027, 0, 1)).usd).toBeCloseTo(0.75 + 0.075 + 0.75); expect(price(Date.UTC(2027, 5, 1)).input).toBe(1.5); expect(usageOf(null).usd).toBe(0);
  });
  it("urwana odpowiedź odpada, myśli modelu nie trafiają do tekstu", () => {
    expect(outputText({ candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: "{" }] } }] })).toBeNull();
    expect(outputText({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "myślę", thought: true }, { text: "{}" }] } }] })).toBe("{}");
  });
  it("klucz tylko w nagłówku; błąd bez treści od Google", async () => {
    let seen: any; vi.stubGlobal("fetch", async (u: string, o: any) => { seen = { u, o }; return new Response(JSON.stringify({ error: { status: "PERMISSION_DENIED", message: "tajne" } }), { status: 403 }); });
    expect(await ask("K", q)).toMatchObject({ text: null, error: "403:PERMISSION_DENIED" }); expect(seen.u).not.toContain("K="); expect(seen.o.headers["x-goog-api-key"]).toBe("K"); const b = JSON.parse(seen.o.body); expect(b.generationConfig.responseMimeType).toBe("application/json"); expect(b.systemInstruction.parts[0].text).toBe("s");
    vi.stubGlobal("fetch", async () => { throw new TypeError("sieć"); }); expect((await ask("K", q)).error).toBe("TypeError");
  });
});
