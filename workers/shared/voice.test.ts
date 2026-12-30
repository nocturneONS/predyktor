import { describe, expect, it, vi } from "vitest";
import { namesModel, ourFact, ourVoice, writeAsUs } from "./voice";
describe("głos redakcji", () => {
  it("zwroty o modelu zamienia na pierwszą osobę", () => {
    const c: [string, string][] = [
      ["W przypadku Salvona Ahmeda model przewiduje średnio 15,9 jarda biegiem.", "W przypadku Salvona Ahmeda przewidujemy średnio 15,9 jarda biegiem."],
      ["Nasz model daje gospodarzom 57% szans.", "Dajemy gospodarzom 57% szans."], ["Model statystyczny Owltips prognozuje over.", "Prognozujemy over."], ["Według naszego modelu Lakers mają 60%.", "Według naszej prognozy Lakers mają 60%."],
      ["Zdaniem modelu to wyrównany mecz.", "Według naszej prognozy to wyrównany mecz."], ["Model nie przewiduje wielu goli.", "Nie przewidujemy wielu goli."], ["Prognoza modelu to 15,9.", "Nasza prognoza to 15,9."], ["Tak ocenia nasz model.", "Tak oceniamy."]];
    for (const [a, b] of c) { expect(ourVoice(a)).toBe(b); expect(namesModel(b)).toBe(false); }
    expect(ourVoice("Modelowy atak gospodarzy.")).toBe("Modelowy atak gospodarzy."); expect(namesModel("Modelowy atak, ai tak")).toBe(false); expect(namesModel("Tak wynika z danych modeli AI")).toBe(true);
  });
  it("uwagi z propozycji jako fakty redakcji", () => {
    const f = ourFact("Model przewiduje średnio 15,9. Linie bukmacherów: 18,5–20,5. Nie zna zmian roli ani kontuzji z ostatniej chwili; gdy zawodnik nie zagra, zakład jest zwykle zwracany.");
    expect(f).toBe("Przewidujemy średnio 15,9. Linie bukmacherów: 18,5–20,5. Nie uwzględniamy zmian roli ani kontuzji z ostatniej chwili; gdy zawodnik nie zagra, zakład jest zwykle zwracany.");
    expect(ourFact("Model zna spodziewanego rozgrywającego, nie zna innych kontuzji.")).toBe("Uwzględniamy spodziewanego rozgrywającego, nie uwzględniamy innych kontuzji."); expect(ourFact("nasz model 57,7%, kursy bez marży 50,0%")).toBe("nasza prognoza 57,7%, kursy bez marży 50,0%");
  });
  it("jedno ponowienie, potem ostrzeżenie", async () => {
    const q = { task: "tip_analysis", system: "s", user: "u" }, ai = (...t: string[]) => ({ generate: vi.fn(async () => ({ ok: true, text: t.shift()! })) });
    const a = ai("Model przewiduje 2 gole."); expect(await writeAsUs(a, q)).toMatchObject({ text: "Przewidujemy 2 gole.", warning: null }); expect(a.generate).toHaveBeenCalledTimes(1);
    expect(await writeAsUs(ai("Dane z modeli są jasne.", "Przewidujemy 2 gole."), q)).toMatchObject({ text: "Przewidujemy 2 gole.", warning: null });
    expect((await writeAsUs(ai("Dane z modeli.", "Nadal modele."), q)).warning).toContain("przewidujemy"); expect((await writeAsUs({ generate: async () => ({ ok: false, error: "daily_limit" }) }, q)).res.error).toBe("daily_limit");
  });
});
