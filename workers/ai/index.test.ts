import { describe, expect, it } from "vitest";
import { extractText, MODELS, DEFAULT_MODEL, FALLBACK_MODEL } from "./lib";

describe("AI worker", () => {
  it("czyta tekst z odpowiedzi w obu formatach Workers AI", () => {
    expect(extractText({ choices: [{ message: { content: " Analiza. " } }] })).toBe("Analiza.");
    expect(extractText({ response: "Tekst" })).toBe("Tekst");
    expect(extractText({ choices: [{ message: { content: null, reasoning: "..." } }] })).toBeNull();
  });
  it("domyślnie Gemma bez myślenia, zapasowo Mistral", () => {
    expect(MODELS[DEFAULT_MODEL].id).toBe("@cf/google/gemma-4-26b-a4b-it");
    expect(MODELS[DEFAULT_MODEL].extra).toEqual({ chat_template_kwargs: { enable_thinking: false } });
    expect(MODELS[FALLBACK_MODEL].id).toContain("mistral-small");
  });
});
