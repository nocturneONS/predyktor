import { describe, expect, it } from "vitest";
import { FALLBACK, fallbackScene, imagePrompt, parseScene, properNames, scenePrompt } from "./cover-prompt";
const J = (scene: string, alt = "Pusta szatnia z butami na podłodze") => JSON.stringify({ scene, alt }), room = "Empty dressing room with plain shirts on hooks and boots on the floor, soft morning light";
describe("zdjęcie główne z AI", () => {
  const names = properNames("Richarlison completes transfer to Trabzonspor from Tottenham", "Brazylijczyk opuszcza Londyn.");
  it("przyjmuje neutralną scenę, odrzuca nazwiska, kluby, twarze i znaki", () => {
    expect(parseScene("```json\n" + J(room) + "\n```", names)).toEqual({ scene: room, alt: "Pusta szatnia z butami na podłodze" });
    for (const s of ["Footballer Richarlison walking through an airport with a suitcase in the evening", "A tottenham shirt hanging in an empty dressing room with soft light", "Portrait of a football player looking at the camera in a stadium", "A football with a club crest on the wet grass of an empty stadium"]) expect(parseScene(J(s), names), s).toBeNull();
    expect(parseScene("nie wiem", names)).toBeNull(); expect(parseScene(J("ball"), names)).toBeNull();
  });
  it("zapasowe sceny: pięć dyscyplin, bez powtórki, przechodzą własną kontrolę", () => {
    expect(Object.keys(FALLBACK).sort()).toEqual(["basketball", "esport", "football", "hockey", "tennis"]);
    for (const l of Object.values(FALLBACK)) for (const s of l) expect(parseScene(J(s.scene, s.alt), []), s.scene).not.toBeNull();
    const first = fallbackScene("tennis", [], 0); expect(fallbackScene("tennis", [first.scene], 0).scene).not.toBe(first.scene); expect(fallbackScene("???", [], .99).scene).toBeTruthy();
  });
  it("prompt: temat, życzenie redaktora, wcześniejsze sceny i stałe zakazy", () => {
    const p = scenePrompt({ title: "T", category: "tennis", hint: "deszcz" }, [room]); for (const x of ["SPORT: tennis", "deszcz", "ALREADY USED", room]) expect(p).toContain(x);
    for (const x of [room, "No readable text", "no logos", "no recognizable people"]) expect(imagePrompt(room + ".")).toContain(x);
  });
});
