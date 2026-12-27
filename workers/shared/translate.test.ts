import { describe, expect, it } from "vitest";
import { checkTranslation, clean, isLang, overlay, parseTranslation, sourceHash, translatePrompt } from "./translate";

const src = { title: "Iga Świątek wycofała się z turnieju w Brisbane", lead: "Według organizatorów Igi Świątek nie zobaczymy 4 stycznia. Kurs na Arynę Sabalenkę spadł z 2,10 do 1,85." };
const ok = { title: "Iga Świątek has withdrawn from the tournament in Brisbane", lead: "According to the organisers we will not see Iga Świątek on 4 January. The odds on Aryna Sabalenka fell from 2.10 to 1.85." };

describe("tłumaczenia", () => {
  it("dobre tłumaczenie przechodzi, przecinek dziesiętny może stać się kropką", () => expect(checkTranslation(src, ok)).toEqual([]));
  it("zmieniona, zgubiona albo dodana liczba zatrzymuje tekst", () => {
    expect(checkTranslation(src, { ...ok, lead: ok.lead.replace("1.85", "1.58") }).join()).toMatch(/brak liczb 1\.85.*nowe liczby 1\.58/);
    expect(checkTranslation(src, { ...ok, lead: ok.lead.replace("4 January", "January") }).join()).toMatch(/brak liczb 4/);
  });
  it("ucięty tekst i obce nazwiska zatrzymują tekst", () => {
    expect(checkTranslation(src, { ...ok, lead: "4 2.10 1.85" }).join()).toMatch(/długość/);
    expect(checkTranslation(src, { ...ok, lead: ok.lead + " So said Roger Federer, then Rafael Nadal and later Andy Murray." }).join()).toMatch(/spoza oryginału/);
  });
  it("odpowiedź AI: wszystkie pola albo nic", () => {
    expect(parseTranslation(`[[title]]\n${ok.title}\n\n[[lead]]\n${ok.lead}`, src)).toEqual(ok);
    expect(parseTranslation(`[[title]]\n${ok.title}`, src)).toBeNull();
    expect(translatePrompt(src, "en").user).toContain("[[lead]]\nWedług");
  });
  it("po zmianie polskiego tekstu stare tłumaczenie nie jest pokazywane; język spoza listy odrzucony", () => {
    const stored = { ref: "1", hash: sourceHash(clean(src)), fields: ok, edited: false };
    expect(overlay({ id: 1, ...src }, src, stored)).toEqual({ id: 1, ...ok });
    expect(overlay({ id: 1, ...src }, { ...src, title: "Inny" }, stored).title).toBe(src.title);
    expect([isLang("en"), isLang("pl"), isLang("constructor")]).toEqual([true, false, false]);
  });
  it("ukraiński: cyrylica przechodzi kontrolę, zmienione liczby i dopisane nazwiska nie (25.12.2026)", () => {
    const pl = { lead: "W ćwierćfinale Australian Open Iga Świątek pokonała Coco Gauff 6:3, 6:4, a w Nowym Jorku i Wielkiej Brytanii oglądano mecz do 3:00." };
    const uk = "У чвертьфіналі Australian Open Iga Świątek перемогла Coco Gauff 6:3, 6:4, а в Нью Йорку та Великій Британії матч дивилися до 3:00.";
    expect(isLang("uk")).toBe(true); expect(checkTranslation(pl, { lead: uk })).toEqual([]);
    expect(checkTranslation(pl, { lead: uk.replace("6:4", "6:2") }).length).toBeGreaterThan(0);
    expect(checkTranslation(pl, { lead: uk.replace("матч", "матч Serena Williams, Venus Williams, Naomi Osaka") }).join()).toContain("nazwy spoza");
    expect(translatePrompt(pl, "uk").system).toContain("Ukrainian");
    const us = translatePrompt(pl, "us").system; expect(us).toContain("American English"); expect(us).toContain("soccer"); expect(us).toContain("decimal point");
  });
  it("nazwa kraju powtórzona w tekście to nie dopisane nazwisko, nazwisko nadal tak", () => {
    const pl = { title: "Od 2027 USA gospodarzem Billie Jean King Cup", lead: "Stany Zjednoczone będą gospodarzem finałów. Turniej trafi do Stanów Zjednoczonych od 2027 roku." };
    const tr = (c: string) => ({ title: `From 2027 the ${c} will host the Billie Jean King Cup`, lead: `In 2027 the ${c} will host the finals. The event moves to the ${c} for years.` });
    for (const c of ["United States", "Vereinigten Staaten", "Estados Unidos", "Stati Uniti"]) expect(checkTranslation(pl, tr(c))).toEqual([]);
    expect(checkTranslation(pl, tr("Roger Federer")).join()).toMatch(/spoza oryginału/);
  });
});

it("linki i zdjęcia w treści muszą zostać bez zmian (25.12.2026)", () => {
  const src = { body_md: "Tekst z [linkiem](https://owltips.app/news/a) i ![opis](w-a-1734800000000.webp)." };
  expect(checkTranslation(src, { body_md: "Text with a [link](https://owltips.app/news/a) and ![alt](w-a-1734800000000.webp)." })).toEqual([]);
  expect(checkTranslation(src, { body_md: "Text with a [link](https://zlodziej.example/a) and ![alt](w-a-1734800000000.webp)." })).toContain("zmienione linki lub zdjęcia");
});
