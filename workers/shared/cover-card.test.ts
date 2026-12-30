import { describe, expect, it, vi } from "vitest";
import { cardLicense, clubOf, current, editUser, englishTeam, givenCard, nextMatch, parseCard, parseEdit, personPhotos, sameTeam } from "./cover-card";
import { cleanCredit } from "./commons";
const st = (id: string, o: any = {}) => ({ rank: o.rank ?? "normal", mainsnak: { datavalue: { value: { id } } }, qualifiers: { ...(o.from ? { P580: [{ datavalue: { value: { time: "+" + o.from + "T00:00:00Z" } } }] } : {}), ...(o.to ? { P582: [{ datavalue: { value: { time: "+" + o.to + "T00:00:00Z" } } }] } : {}) } });
describe("grafika newsa z szablonu", () => {
  const text = "Luka Doncic wraca po kontuzji i zagra dla Los Angeles Lakers z Houston Rockets. Przerwa trwała 4 tygodnie.";
  it("szablon i nazwy tylko z tekstu; termin tylko z liczbami z tekstu", () => {
    expect(parseCard('{"template":"return","person":"Luka Doncic","club":"Los Angeles Lakers","other":"Houston Rockets","note":"4 weeks"}', text)).toEqual({ template: "return", person: "Luka Doncic", club: "Los Angeles Lakers", other: "Houston Rockets", note: null, big: null, foot: null });
    expect(parseCard('{"template":"injury","person":"LeBron James","club":null,"other":null,"note":"4 weeks"}', text)).toMatchObject({ person: null, note: "4 weeks" });
    expect(parseCard('{"template":"injury","note":"6 weeks"}', text).note).toBeNull(); expect(parseCard("bzdura", text).template).toBe("preview");
    expect(givenCard({ template: "x" })).toBeNull(); expect(givenCard({ template: "transfer", club: "<b>", person: "Jan Nowak" })).toMatchObject({ club: null, person: "Jan Nowak" });
  });
  it("własny napis do newsa, bez wymyślonych liczb", () => { expect(parseCard('{"template":"free","big":"Contract extended.","foot":"New deal until 2031"}', text)).toMatchObject({ template: "free", big: "Contract extended", foot: null }); });
  it("polecenie redaktora zmienia tylko to, o co prosi, i tylko dozwolone pola", () => {
    const st = { big: "Back in action", foot: "Next game: Houston Rockets, Sat, Jan 2", person: "Luka Dončić", club: "Los Angeles Lakers", other: "Houston Rockets", show_photo: true, back: "auto", side: "right", size: "m", color: "auto", photo_x: 50, photo_y: 15 };
    expect(parseEdit('{"show_photo":false}', st, "usuń zdjęcie zawodnika")).toEqual({ show_photo: false });
    expect(parseEdit('```json\n{"foot":"Next game: Houston Rockets","big":"Back in action","size":"m"}\n```', st, "usuń datę")).toEqual({ foot: "Next game: Houston Rockets" });
    expect(parseEdit('{"foot":""}', st, "usuń dolny wiersz")).toEqual({ foot: "" }); expect(parseEdit('{"foot":"Back in 6 weeks"}', st, "zmień dolny tekst")).toEqual({}); expect(parseEdit('{"foot":"Out for 6 weeks"}', st, "napisz, że pauzuje 6 tygodni")).toEqual({ foot: "Out for 6 weeks" });
    expect(parseEdit('{"back":"http://zly","side":"left","script":"x","big":"<b>x</b>","photo_x":900,"next_photo":true}', st, "zdjęcie na lewo")).toEqual({ side: "left", photo_x: 100, next_photo: true });
    expect(parseEdit('{"show_text":false,"blur":false,"align":"left"}', st, "bez napisów")).toEqual({ show_text: false }); expect(parseEdit('{"align":"center","blur":true}', st, "wyśrodkuj napisy i rozmyj tło")).toEqual({ align: "center", blur: true });
    expect(parseEdit("nie wiem", st, "x")).toEqual({}); expect(editUser(st, "usuń\n\nzdjęcie")).toContain("COMMAND: usuń zdjęcie");
  });
  it("obecny klub: bez zakończonych, bez reprezentacji", async () => {
    const e = { claims: { P54: [st("Q1", { from: "2018-07-01", to: "2025-02-01" }), st("Q2", { from: "2025-02-02" }), st("Q3", { from: "2025-08-01" })] } };
    expect(current(e, "P54").map((x) => x.id)).toEqual(["Q3", "Q2"]);
    const f = vi.fn(async () => Response.json({ entities: { Q3: { labels: { en: { value: "Slovenia" } }, descriptions: { en: { value: "men's national basketball team" } } }, Q2: { labels: { en: { value: "Los Angeles Lakers" } }, descriptions: { en: { value: "American professional basketball team" } } } } }));
    expect(await clubOf(e, f as any)).toEqual({ name: "Los Angeles Lakers", since: "2025-02-02" });
  });
  it("zdjęcia: bez CC BY-SA, nowe barwy i sama osoba najpierw, ostrzeżenie o starych", async () => {
    const file = (n: string, taken: string, l = "CC BY 4.0") => ({ title: "File:" + n, imageinfo: [{ mime: "image/jpeg", width: 2000, height: 1500, thumburl: "https://thumb.wikimedia.org/" + encodeURIComponent(n), descriptionurl: "https://commons.wikimedia.org/wiki/File:" + encodeURIComponent(n), extmetadata: { Artist: { value: "E" }, LicenseShortName: { value: l }, DateTimeOriginal: { value: taken } } }] });
    const e = { id: "Q9", claims: { P373: [{ mainsnak: { datavalue: { value: "Luka" } } }] } }, run = (pages: any[]) => personPhotos(e, "Luka Dončić", "2025-02-02", (async () => Response.json({ query: { pages } })) as any);
    const r = await run([file("Luka Doncic 2022.jpg", "2022-03-01"), file("Luka Doncic and X 2026.jpg", "2026-02-01"), file("Luka Doncic 2026.jpg", "2026-01-28 19:00:00"), file("Luka Doncic SA.jpg", "2026-03-01", "CC BY-SA 4.0")]);
    expect(r.photos.map((p) => decodeURIComponent(p.credit.source).split("File:")[1])).toEqual(["Luka Doncic 2026.jpg", "Luka Doncic and X 2026.jpg", "Luka Doncic 2022.jpg"]); expect(r.old).toBe(false);
    expect((await run([file("Luka Doncic 2022.jpg", "2022-03-01")])).old).toBe(true); expect(cardLicense({ credit: { license: "CC0" } } as any)).toBe(true);
  });
  it("następny mecz: z rywalem z newsa, bez pomyłki Dundee i Dundee United", () => {
    const m = (home: string, away: string, start_at: string) => ({ home, away, start_at, league: "L" }), list = [m("Dundee", "Rangers", "2027-01-01"), m("Los Angeles Lakers", "Utah Jazz", "2027-01-01"), m("Houston Rockets", "Los Angeles Lakers", "2027-01-03")];
    expect(nextMatch(list, "Lakers", null)!.away).toBe("Utah Jazz"); expect(nextMatch(list, "Los Angeles Lakers", "Houston Rockets")!.start_at).toBe("2027-01-03"); expect(nextMatch(list, "Los Angeles Lakers", "Miami Heat")).toBeNull(); expect(nextMatch(list, "Dundee United", null)).toBeNull();
    expect(englishTeam("Man United")).toBe("Manchester United"); expect(sameTeam("Leeds", "Leeds United")).toBe(true); expect(sameTeam("New York Knicks", "New York Rangers")).toBe(false);
  });
  it("podpis pamięta, że to grafika", () => { const c = { author: "A", license: "CC BY 4.0", license_url: null, source: "https://commons.wikimedia.org/wiki/File:Abc.jpg" }; expect(cleanCredit({ ...c, card: true })).toEqual({ ...c, card: true }); expect(cleanCredit({ ...c, card: "x" })).toEqual(c); });
});
