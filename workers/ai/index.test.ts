import { describe, expect, it } from "vitest";
import { IMAGE_CAP, IMAGE_MODELS, imageType, extractText, MODELS, DEFAULT_MODEL, FALLBACK_MODEL } from "./lib";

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
  it("obrazy: rozpoznaje plik i mieści w dziennej puli co najmniej 40 szybkich", () => {
    const pad = "A".repeat(1000); expect([imageType("/9j/" + pad), imageType("iVBORw0KGgo" + pad), imageType("UklGR" + pad), imageType("PHN2Zz4" + pad), imageType("/9j/"), imageType(null)]).toEqual(["image/jpeg", "image/png", "image/webp", null, null, null]);
    expect(Math.floor(IMAGE_CAP / IMAGE_MODELS.fast!.neurons)).toBeGreaterThanOrEqual(40); expect(Math.floor(IMAGE_CAP / IMAGE_MODELS.best!.neurons)).toBe(3);
  });
});
