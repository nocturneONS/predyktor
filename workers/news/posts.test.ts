import { describe, expect, it } from "vitest";
import { checkPublishable, cleanPost, publishState, slugify, COVER_KEY } from "./posts";

describe("wpisy blogowe", () => {
  it("slug po polsku bez znaków diakrytycznych", () => {
    expect(slugify("Świątek wycofuje się z Australian Open 2027!")).toBe("swiatek-wycofuje-sie-z-australian-open-2027");
    expect(slugify("Łódź — żółć")).toBe("lodz-zolc");
  });
  it("czyści szkic i odrzuca zbyt krótki tytuł", () => {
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
    expect(checkPublishable({})).toEqual(["lead", "treść (min. 200 znaków)", "opis meta (min. 50 znaków)", "zdjęcie wyróżniające", "źródło"]);
    expect(checkPublishable({ lead: "x".repeat(30), body_md: "y ".repeat(150), meta_description: "z".repeat(60), cover_key: "news/covers/a-b-1734800000000.webp", cover_alt: null, source_items: "[{}]" })).toEqual(["tekst alternatywny zdjęcia"]);
  });
  it("harmonogram: przyszła data = zaplanowany", () => {
    const now = Date.parse("2026-12-22T10:00:00Z");
    expect(publishState(null, now)).toEqual({ status: "published", at: now });
    expect(publishState("2026-12-22T12:00:00Z", now)).toEqual({ status: "scheduled", at: Date.parse("2026-12-22T12:00:00Z") });
    expect(publishState("2027-06-01T12:00:00Z", now)).toBeNull();
    expect(COVER_KEY.test("news/covers/berrettini-1734800000000.webp")).toBe(true);
    expect(COVER_KEY.test("news/covers/../x.webp")).toBe(false);
  });
});
