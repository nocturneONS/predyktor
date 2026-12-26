import { describe, expect, it, vi } from "vitest";
import { cleanCredit, findPhotos, LICENSE, mentioned, photosFrom } from "./commons";
const file = (name: string, o: any = {}) => ({ title: "File:" + name, imageinfo: [{ mime: "image/jpeg", width: 2000, height: 1500, thumburl: "https://upload.wikimedia.org/thumb/" + encodeURIComponent(name), thumbwidth: 1280, thumbheight: 960, timestamp: "2024-01-01T00:00:00Z", descriptionurl: "https://commons.wikimedia.org/wiki/File:" + encodeURIComponent(name),
  extmetadata: { Artist: { value: '<a href="//x">Jan &amp; Ola</a>' }, LicenseShortName: { value: "CC BY-SA 4.0" }, LicenseUrl: { value: "https://creativecommons.org/licenses/by-sa/4.0" } }, ...o }] });
describe("zdjęcia z Wikimedia Commons", () => {
  it("tylko wolne licencje z autorem i linkiem", () => {
    for (const l of ["CC0", "CC0 1.0", "Public domain", "CC BY 2.0", "CC BY-SA 4.0", "CC BY-SA 3.0 de"]) expect(LICENSE.test(l), l).toBe(true);
    for (const l of ["CC BY-NC 4.0", "CC BY-ND 2.0", "CC BY-NC-SA 4.0", "Fair use", "GFDL", "", "Copyrighted"]) expect(LICENSE.test(l), l).toBe(false);
    const ok = { author: "A", license: "CC BY 2.0", license_url: "http://creativecommons.org/licenses/by/2.0", source: "https://commons.wikimedia.org/wiki/File:A.jpg" };
    expect(cleanCredit(ok)).toEqual({ ...ok, license_url: "https://creativecommons.org/licenses/by/2.0" }); expect(cleanCredit({ ...ok, license_url: "javascript:x" })!.license_url).toBeNull();
    for (const bad of [null, { ...ok, author: "" }, { ...ok, source: "https://zly.example/File:A.jpg" }, { ...ok, source: 'https://commons.wikimedia.org/wiki/File:A"onx.jpg' }]) expect(cleanCredit(bad)).toBeNull();
  });
  it("odrzuca podpisy, małe pliki, złą licencję i brak autora; główne zdjęcie pierwsze, potem najnowsze", () => {
    const meta = (l: string, a = "X") => ({ extmetadata: { Artist: { value: a }, LicenseShortName: { value: l } } });
    const out = photosFrom([file("Stare.jpg"), file("Nowe.jpg", { timestamp: "2026-01-01T00:00:00Z" }), file("Main.jpg"), file("Main.jpg"), file("X signature.png"), file("Male.jpg", { width: 500 }), file("NC.jpg", meta("CC BY-NC 2.0")), file("Bez.jpg", meta("CC BY 2.0", "")), file("Film.webm", { mime: "video/webm" }), file("Obcy.jpg", { thumburl: "https://zly.example/a.jpg" })], "Main.jpg");
    expect(out.map((p) => decodeURIComponent(p.url.split("/").pop()!))).toEqual(["Main.jpg", "Nowe.jpg", "Stare.jpg"]); expect(out[0]!.credit.author).toBe("Jan & Ola");
  });
  it("nazwisko musi być w newsie, także odmienione", () => {
    expect(mentioned("Hubert Hurkacz", "Zwycięstwo Hurkacza w Brisbane")).toBe(true); expect(mentioned("Iga Świątek", "Trener o Świątek")).toBe(true); expect(mentioned("Jon Dahl Tomasson", "Norwich appoint Tomasson head coach")).toBe(true);
    expect(mentioned("Cristiano Ronaldo", "Norwich appoint Tomasson head coach")).toBe(false); expect(mentioned("", "x")).toBe(false);
  });
  it("wybiera sportowca, a nie imiennika; pyta z naszym podpisem", async () => {
    const ent = (id: string, d: string, img: string | null) => ({ id, labels: { pl: { value: "Jan Kowalski" } }, descriptions: { en: { value: d }, pl: { value: "polski piłkarz" } }, claims: { P31: [{ mainsnak: { datavalue: { value: { id: "Q5" } } } }], ...(img ? { P18: [{ mainsnak: { datavalue: { value: img } } }], P373: [{ mainsnak: { datavalue: { value: "Jan Kowalski" } } }] } : {}) } });
    const f = vi.fn(async (u: string, _o: any) => { const q = new URL(u).searchParams; return Response.json(q.get("action") === "wbsearchentities" ? { search: [{ id: "Q1" }, { id: "Q2" }] } : q.get("action") === "wbgetentities" ? { entities: { Q1: ent("Q1", "Polish politician", "P.jpg"), Q2: ent("Q2", "Polish association football player", "Jan_K.jpg") } } : q.get("titles") ? { query: { pages: [file("Jan K.jpg")] } } : { query: { pages: [file("Mecz.jpg")] } }); });
    const r = await findPhotos("Jan Kowalski", true, f as any); expect(r).toMatchObject({ label: "Jan Kowalski", description: "polski piłkarz" }); expect(r!.photos).toHaveLength(2); expect(f.mock.calls.every((c) => c[1].headers["user-agent"].startsWith("owltips/"))).toBe(true);
    expect(await findPhotos("Jan Kowalski", false, f as any)).toBeNull(); expect(await findPhotos("x", true, (async () => Response.json({ search: [] })) as any)).toBeNull();
  });
});
