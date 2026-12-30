// Zdjęcia na wolnych licencjach (26.12.2026, decyzja właściciela): Wikidata wskazuje osobę lub klub, Wikimedia Commons daje zdjęcia.
// Bierzemy tylko CC0, domenę publiczną, CC BY i CC BY-SA. Autor, licencja i link muszą być na stronie newsa (cover_credit).
type Row = Record<string, any>;
/** card: zdjęcie jest częścią grafiki z szablonu, więc podpis mówi też o połączeniu z tłem i logami. */
export interface Credit { author: string; license: string; license_url: string | null; source: string; card?: true }
export interface Photo { url: string; width: number; height: number; credit: Credit; /** Dzień zrobienia zdjęcia (RRRR-MM-DD albo sam rok), jeśli autor go podał. */ taken?: string }
export interface Found { label: string; description: string; photos: Photo[] }
export const UA = "owltips/1.0 (+https://owltips.app; support@owltips.app)";

export const fold = (s: unknown) => String(s ?? "").toLowerCase().replace(/ł/g, "l").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
/** Czy news naprawdę wymienia tę nazwę: początek ostatniego członu, bo polski tekst odmienia nazwiska. */
export function mentioned(name: string, text: string): boolean {
  const parts = fold(name).match(/[a-z0-9]+/g) ?? [], last = parts.filter((p) => p.length > 2).pop() ?? parts.pop(); if (!last) return false;
  const stem = last.length > 5 ? last.slice(0, last.length - 2) : last.slice(0, Math.max(3, last.length - 1));
  return (fold(text).match(/[a-z0-9]+/g) ?? []).some((w) => w.startsWith(stem));
}
const strip = (v: unknown, n: number) => String(v ?? "").replace(/<[^>]*>/g, " ").replace(/&(amp|lt|gt|quot|#0?39|nbsp);/g, (_, e) => ({ amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " " } as Row)[e] ?? "'").replace(/\s+/g, " ").trim().slice(0, n);
export const LICENSE = /^(CC0(?: 1\.0)?|Public domain|CC BY(?:-SA)? [1-4]\.\d(?: [a-z]{2,8})?)$/i;
const LICENSE_URL = /^https:\/\/creativecommons\.org\/[a-z0-9./-]{3,80}$/i, SOURCE = /^https:\/\/commons\.wikimedia\.org\/wiki\/File:[^\s"<>]{3,400}$/;
/** Podpis zdjęcia zapisywany przy newsie; null, gdy czegoś brakuje. */
export function cleanCredit(v: any): Credit | null {
  if (!v || typeof v !== "object") return null;
  const author = strip(v.author, 160), license = strip(v.license, 60), source = String(v.source ?? ""), url = String(v.license_url ?? "").replace(/^http:/, "https:");
  if (!author || !LICENSE.test(license) || !SOURCE.test(source)) return null;
  return { author, license, license_url: LICENSE_URL.test(url) ? url : null, source, ...(v.card === true ? { card: true as const } : {}) };
}
// Od końca 2026 Wikimedia podaje miniatury z thumb.wikimedia.org, a pliki pełnej wielkości nadal z upload.wikimedia.org.
const HOST = /^https:\/\/(?:upload|thumb)\.wikimedia\.org\//;
// Podpisy, herby, mapy i pomniki z kategorii nie są zdjęciem osoby.
const SKIP = /signature|autograph|podpis|\blogo|\bcrest|\bmap\b|statue|\bgrave|\bplaque|mural|drawing|caricature|\bstamp\b|\.(svg|gif|tiff?|webm|og[gv]|pdf)$/i;
export function photosFrom(pages: Row[], main: string | null, shows: ReadonlySet<string> = new Set(), limit = 12): Photo[] {
  const seen = new Set<string>(), list: { p: Photo; rank: number; t: number }[] = [];
  for (const page of pages) {
    const i = page?.imageinfo?.[0], name = String(page?.title ?? "").replace(/^File:/, ""); if (!i || seen.has(name) || SKIP.test(name) || !/^image\/(jpeg|png|webp)$/.test(i.mime ?? "")) continue;
    seen.add(name); const w = Number(i.width), h = Number(i.height), m = i.extmetadata ?? {}, url = String(i.thumburl || i.url || "");
    if (!(w >= 800 && h >= 420) || h > w * 2.2 || !HOST.test(url)) continue;
    const license = strip(m.LicenseShortName?.value, 60), free = /^(CC0|Public domain)/i.test(license);
    const credit = cleanCredit({ author: strip(m.Artist?.value, 160) || (free ? "Wikimedia Commons" : ""), license, license_url: m.LicenseUrl?.value, source: String(i.descriptionurl ?? "").replace(/"/g, "%22") }); if (!credit) continue;
    const taken = /(\d{4}-\d{2}-\d{2})/.exec(String(m.DateTimeOriginal?.value ?? ""))?.[1] ?? /\b(?:19|20)\d{2}\b/.exec(strip(m.DateTimeOriginal?.value, 80))?.[0];
    list.push({ p: { url, width: Number(i.thumbwidth) || w, height: Number(i.thumbheight) || h, credit, ...(taken ? { taken } : {}) }, rank: name === main ? 2 : shows.has(String(page.title)) ? 1 : 0, t: Date.parse(i.timestamp ?? "") || 0 });
  }
  // Główne zdjęcie z Wikipedii pierwsze, potem te, na których według Commons jest ta osoba, na końcu reszta kategorii (np. buty z jej nazwiskiem). W grupie najnowsze.
  return list.sort((a, b) => b.rank - a.rank || b.t - a.t).slice(0, limit).map((x) => x.p);
}
const SPORT = /tennis|football|soccer|basketball|hockey|esport|e-sport|counter-strike|gamer|player|coach|manager|goalkeeper|athlete|referee|sport|club|team|stadium|arena|tournament|championship|league|federation/i;
export async function get(f: typeof fetch, base: string, q: Record<string, string>): Promise<Row> {
  const r = await f(base + "/w/api.php?" + new URLSearchParams({ format: "json", formatversion: "2", ...q }), { headers: { "user-agent": UA, "api-user-agent": UA, accept: "application/json" }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw Error("wikimedia_" + r.status); const d = await r.json() as Row; if (d.error) throw Error("wikimedia_" + String(d.error.code).slice(0, 40)); return d;
}
const claim = (e: Row, p: string) => (e?.claims?.[p] ?? []).map((c: Row) => c?.mainsnak?.datavalue?.value).filter(Boolean);
export const WD = "https://www.wikidata.org", CM = "https://commons.wikimedia.org";
const INFO = { prop: "imageinfo", iiprop: "url|size|mime|timestamp|extmetadata", iiextmetadatafilter: "Artist|LicenseShortName|LicenseUrl|DateTimeOriginal", iiurlwidth: "1280" };
/** Osoba albo klub w Wikidata. */
export async function findEntity(name: string, person: boolean, f: typeof fetch = fetch, photo = true): Promise<Row | null> {
  const wd = WD, found = (await get(f, wd, { action: "wbsearchentities", search: name.slice(0, 80), language: "en", uselang: "en", type: "item", limit: "7" })).search ?? [];
  const ids = found.map((x: Row) => x.id).filter((x: string) => /^Q\d+$/.test(x)); if (!ids.length) return null;
  const all = (await get(f, wd, { action: "wbgetentities", ids: ids.join("|"), props: "claims|labels|descriptions", languages: "pl|en" })).entities ?? {};
  // Opis musi mówić o sporcie: chroni przed zdjęciem kogoś innego o tym samym nazwisku.
  const e = ids.map((id: string) => all[id]).find((x: Row) => x && SPORT.test(x.descriptions?.en?.value ?? "") && claim(x, "P31").some((v: Row) => v.id === "Q5") === person && (!photo || claim(x, "P18").length || claim(x, "P373").length));
  return e ?? null;
}
export async function findPhotos(name: string, person: boolean, f: typeof fetch = fetch): Promise<Found | null> {
  const e = await findEntity(name, person, f); return e ? entityPhotos(e, name, person, f) : null;
}
export async function entityPhotos(e: Row, name: string, person: boolean, f: typeof fetch = fetch, limit = 12): Promise<Found | null> {
  const main = claim(e, "P18")[0] ? String(claim(e, "P18")[0]).replace(/_/g, " ") : null, category = claim(e, "P373")[0], info = INFO, cm = CM;
  const parts = await Promise.allSettled([
    ...(main ? [get(f, cm, { action: "query", titles: "File:" + main, ...info })] : []),
    ...(category ? [get(f, cm, { action: "query", generator: "categorymembers", gcmtitle: "Category:" + category, gcmtype: "file", gcmsort: "timestamp", gcmdir: "desc", gcmlimit: "50", ...info })] : []),
    // Zdjęcia znanych osób leżą zwykle w podkategoriach (według roku), dlatego pytamy też o pliki oznaczone „przedstawia tę osobę”.
    ...(person ? [get(f, cm, { action: "query", generator: "search", gsrsearch: "haswbstatement:P180=" + e.id + " filetype:bitmap", gsrnamespace: "6", gsrlimit: "50", gsrsort: "create_timestamp_desc", ...info })] : []),
  ]);
  // Gdy nie odpowiedziało żadne zapytanie, to awaria, a nie „brak zdjęć”.
  const failed = parts.find((p) => p.status === "rejected"); if (failed && parts.every((p) => p.status === "rejected")) throw (failed as PromiseRejectedResult).reason;
  const pages = parts.map((p) => p.status === "fulfilled" ? (p.value.query?.pages ?? []) as Row[] : []), shows = new Set(person ? pages[pages.length - 1]!.map((p) => String(p.title)) : []);
  const photos = photosFrom(pages.flat(), main, shows, limit);
  return photos.length ? { label: e.labels?.pl?.value ?? e.labels?.en?.value ?? name, description: e.descriptions?.pl?.value ?? e.descriptions?.en?.value ?? "", photos } : null;
}
