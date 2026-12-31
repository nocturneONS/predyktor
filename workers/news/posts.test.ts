import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkPublishable, cleanPost, isLive, publishPlan, publishState, slugify, COVER_KEY } from "./posts";

describe("wpisy blogowe", () => {
  it("slug po polsku bez znaków diakrytycznych", () => {
    expect(slugify("Świątek wycofuje się z Australian Open 2027!")).toBe("swiatek-wycofuje-sie-z-australian-open-2027");
    expect(slugify("Łódź — żółć")).toBe("lodz-zolc");
  });
  it("czyści szkic i odrzuca zbyt krótki tytuł", () => {
    const cc = { author: "Ola", license: "CC BY 4.0", license_url: "https://creativecommons.org/licenses/by/4.0", source: "https://commons.wikimedia.org/wiki/File:A.jpg" };
    expect((cleanPost({ title: "Tytuł newsa", cover_credit: cc }) as any).post.cover_credit).toEqual(cc); expect((cleanPost({ title: "Tytuł newsa", cover_credit: { ...cc, license: "CC BY-NC 4.0" } }) as any).post.cover_credit).toBeNull();
    // Zapis nowego wpisu: tyle samo kolumn, co wartości.
    const ins = /INSERT INTO news_posts \(([^)]+)\)\s+VALUES \(([^)]+)\)/.exec(readFileSync("workers/news/index.ts", "utf8"))!; expect(ins[1]!.split(",").length).toBe(ins[2]!.split(",").length);
    expect(cleanPost({ title: "abc" })).toEqual({ ok: false, error: "title_length" });
    const r = cleanPost({ title: "  Berrettini   nie zagra w Melbourne ", tags: ["AO", "AO", "tenis", "x"], source_items: [{ id: "a", source: "Tennis Majors", url: "https://x.example/a", title: "t" }, { source: "zly", url: "javascript:alert(1)" }], event_id: "zly" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.post.title).toBe("Berrettini nie zagra w Melbourne");
    expect(r.post.slug).toBe("berrettini-nie-zagra-w-melbourne");
    expect(r.post.tags).toEqual(["AO", "tenis"]);
    expect(r.post.source_items).toHaveLength(1);
    expect(r.post.event_id).toBeNull();
  });
  it("publikacja wymaga leadu, treści, opisu, zdjęcia z alt i źródła", () => {
    expect(checkPublishable({})).toEqual(["lead", "treść (min. 200 znaków)", "opis meta (min. 50 znaków)", "zdjęcie wyróżniające", "źródło", "dyscyplina", "kategoria"]);
    expect(checkPublishable({ lead: "x".repeat(30), body_md: "y ".repeat(150), meta_description: "z".repeat(60), cover_key: "news/covers/a-b-1734800000000.webp", cover_alt: null, source_items: "[{}]", category: "tennis", topic: "injury" })).toEqual(["tekst alternatywny zdjęcia"]);
  });
  it("harmonogram: przyszła data = zaplanowany", () => {
    const now = Date.parse("2026-12-22T10:00:00Z");
    expect(publishState(null, now)).toEqual({ status: "published", at: now });
    expect(publishState("2026-12-22T12:00:00Z", now)).toEqual({ status: "scheduled", at: Date.parse("2026-12-22T12:00:00Z") });
    expect(publishState("2027-06-01T12:00:00Z", now)).toBeNull();
    expect(COVER_KEY.test("news/covers/berrettini-1734800000000.webp")).toBe(true);
    expect(COVER_KEY.test("news/covers/../x.webp")).toBe(false);
  });
  it("edycja nie publikuje wpisu ani nie zmienia jego daty (25.12.2026)", () => {
    const now = Date.parse("2026-12-25T20:00:00Z"), later = now + 5 * 3600e3, before = now - 48 * 3600e3;
    // Zaplanowany bez podanej daty zostaje zaplanowany na tę samą godzinę.
    expect(publishPlan({ status: "scheduled", publish_at: later, published_at: later }, null, now)).toEqual({ status: "scheduled", at: later, first: later, fresh: false });
    // Opublikowany zachowuje datę, także po „teraz”; alert nie idzie drugi raz.
    for (const when of [null, "now"]) expect(publishPlan({ status: "published", publish_at: before, published_at: before }, when, now)).toEqual({ status: "published", at: before, first: before, fresh: false });
    // Zaplanowany, wypuszczony od razu: data teraz i alert.
    expect(publishPlan({ status: "scheduled", publish_at: later, published_at: later }, "now", now)).toEqual({ status: "published", at: now, first: now, fresh: true });
    // Szkic: teraz albo na termin.
    expect(publishPlan({ status: "draft" }, null, now)).toEqual({ status: "published", at: now, first: now, fresh: true });
    expect(publishPlan({ status: "draft" }, new Date(later).toISOString(), now)).toEqual({ status: "scheduled", at: later, first: later, fresh: false });
    // Cofnięty i wydany ponownie: pierwsza data zostaje w bazie, alert nie idzie drugi raz.
    expect(publishPlan({ status: "draft", published_at: before }, null, now)).toEqual({ status: "published", at: now, first: before, fresh: false });
    expect(publishPlan({ status: "draft" }, "2027-12-01T00:00:00Z", now)).toBeNull();
    expect(isLive({ status: "scheduled", publish_at: before }, now)).toBe(true); expect(isLive({ status: "scheduled", publish_at: later }, now)).toBe(false);
  });
});
