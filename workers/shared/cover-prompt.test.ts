import { describe, expect, it } from "vitest";
import { FALLBACK, fallbackScene, imagePrompt, parseScene, scenePrompt } from "./cover-prompt";
const J = (scene: string, o: any = {}) => JSON.stringify({ scene, alt: "Pusta szatnia z butami na podłodze", ...o }), room = "Empty dressing room with plain shirts on hooks and boots on the floor, soft morning light";
const text = "Richarlison przechodzi z Tottenhamu do Trabzonsporu";
describe("zdjęcie główne z AI", () => {
  it("herby, nazwy klubów i napisy wolno, prawdziwej osoby nie", () => {
    expect(parseScene("```json\n" + J(room) + "\n```", text).scene).toEqual({ scene: room, alt: "Pusta szatnia z butami na podłodze" });
    expect(parseScene(J("Tottenham scarf with the club crest and the word TRANSFER on a wooden bench"), text).scene).not.toBeNull();
    const who = { subject: "Richarlison", subject_type: "person" };
    for (const s of ["Footballer Richarlison walking through an airport with a suitcase in the evening", "Portrait of a football player looking at the camera in a stadium"]) expect(parseScene(J(s, who), text).scene, s).toBeNull();
    expect(parseScene("nie wiem", text)).toEqual({ subject: null, scene: null }); expect(parseScene(J("ball"), text).scene).toBeNull();
  });
  it("temat newsa: tylko osoba lub klub z tekstu", () => {
    const s = (subject: any, subject_type: any) => parseScene(J(room, { subject, subject_type }), text).subject;
    expect(s("Richarlison", "person")).toEqual({ name: "Richarlison", person: true }); expect(s("Tottenham Hotspur", "club")).toBeNull(); expect(s("Trabzonspor", "club")).toEqual({ name: "Trabzonspor", person: false });
    for (const [n, t] of [["Lionel Messi", "person"], [null, null], ["null", "person"], ["Richarlison", "event"], ["Richarlison<script>", "person"]]) expect(s(n, t)).toBeNull();
  });
  it("zapasowe sceny: pięć dyscyplin, bez powtórki, przechodzą własną kontrolę", () => {
    expect(Object.keys(FALLBACK).sort()).toEqual(["basketball", "esport", "f1", "football", "hockey", "nfl", "tennis"]);
    for (const l of Object.values(FALLBACK)) for (const s of l) expect(parseScene(J(s.scene, { alt: s.alt }), "").scene, s.scene).not.toBeNull();
    const first = fallbackScene("tennis", [], 0); expect(fallbackScene("tennis", [first.scene], 0).scene).not.toBe(first.scene); expect(fallbackScene("???", [], .99).scene).toBeTruthy();
  });
  it("prompt: temat, życzenie redaktora, wcześniejsze sceny; bez zakazu herbów i napisów", () => {
    const p = scenePrompt({ title: "T", category: "tennis", hint: "deszcz" }, [room]); for (const x of ["SPORT: tennis", "deszcz", "ALREADY USED", room]) expect(p).toContain(x);
    expect(imagePrompt(room + ".")).toContain("No recognizable real people"); expect(imagePrompt(room)).not.toMatch(/no logos|crests|readable text/i);
  });
});
