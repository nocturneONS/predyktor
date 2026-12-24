import { describe, expect, it, vi } from "vitest";
import { localizeNews, localizePost, localizeTips, postTranslation, refreshTranslations, touchesTranslations } from "./translations";
import { clean, postFields, sourceHash } from "../shared/translate";

const post = { id: "p1", slug: "x", title: "Tytuł", lead: "Lead", body_md: "Treść", seo_title: "Tytuł", meta_description: "Opis", cover_alt: null };
const fields = { title: "Title", lead: "Intro", body_md: "Body", seo_title: "Title", meta_description: "Description" };
const row = { ref: "p1", hash: sourceHash(clean(postFields(post))), fields, edited: false };
const ai = (rows: any[]) => ({ translations: vi.fn(async (kind: string) => kind === "post" ? rows : []), translateMissing: vi.fn(async () => ({ done: 1 })), saveTranslation: vi.fn(async () => ({ ok: true })) });
const en = new URL("https://x/news?lang=en"), pl = new URL("https://x/news");

describe("tłumaczenia w API", () => {
  it("bez ?lang albo bez tłumaczenia zostaje oryginał", async () => {
    const a = ai([row]); expect((await localizeNews(a, pl, { items: [{ ...post, kind: "post" }] })).items[0].title).toBe("Tytuł"); expect(a.translations).not.toHaveBeenCalled();
    expect((await localizePost(ai([]), en, post)).title).toBe("Tytuł");
    expect(await localizePost({ translations: async () => { throw new Error("AI down"); } }, en, post)).toEqual(post);
  });
  it("nakłada tłumaczenie na listę, wpis i analizę typu; zmieniony wpis wraca do oryginału", async () => {
    expect((await localizeNews(ai([row]), en, { items: [{ id: "p1", kind: "post", title: "Tytuł", lead: "Lead", summary: "Lead" }] })).items[0]).toMatchObject({ title: "Title", lead: "Intro", summary: "Intro" });
    expect(await localizePost(ai([row]), en, post)).toMatchObject({ title: "Title", body_md: "Body", slug: "x" });
    expect((await localizePost(ai([row]), en, { ...post, body_md: "Nowa treść" })).title).toBe("Tytuł");
    const tip = { id: "t1", analysis: "Analiza", other: 1 }, stored = { ref: "t1", hash: sourceHash({ analysis: "Analiza" }), fields: { analysis: "Analysis" }, edited: false };
    expect(await localizeTips({ translations: async () => [stored] }, en, [tip, { id: "t2", analysis: null, other: 2 }])).toEqual([{ id: "t1", analysis: "Analysis", other: 1 }, { id: "t2", analysis: null, other: 2 }]);
  });
  it("uzupełnia wpisy opublikowane i zaplanowane oraz analizy bieżących typów", async () => {
    const a = ai([]), news = { listPosts: async (s: string) => ({ posts: s === "published" ? [{ id: "p1" }] : [] }), getPost: async () => ({ ok: true, post }), published: async () => ({ items: [] }) };
    await refreshTranslations(a, news, (async () => [{ id: "t1", analysis_text: "Analiza" }]) as any);
    expect(a.translateMissing.mock.calls.map((c: any[]) => [c[0], c[1].length, c[2]])).toHaveLength(14);
    expect(new Set(a.translateMissing.mock.calls.map((c: any[]) => c[2]))).toEqual(new Set(["de", "en", "es", "fr", "it", "pt", "uk"]));
    expect(["/admin/news/posts/1/publish", "/admin/picks/1/approve", "/admin/news/posts/1/translation", "/tips/1/vote"].map((p) => touchesTranslations("POST", p))).toEqual([true, true, false, false]);
  });
  it("panel: podgląd i poprawka tłumaczenia", async () => {
    const a = ai([{ ...row, edited: true }]);
    expect((await postTranslation(a, "GET", "en", post, null)).body).toMatchObject({ fields, edited: true });
    expect((await postTranslation(a, "PUT", "en", post, { fields })).status).toBe(200); expect(a.saveTranslation).toHaveBeenCalled();
    expect((await postTranslation(a, "PUT", "xx", post, { fields })).status).toBe(400);
  });
});
