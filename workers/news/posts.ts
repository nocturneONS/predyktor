// Wpisy blogowe Owltips (22.12.2026): newsy przepisane własnymi słowami (szkic z AI, redakcja admina),
// z polami SEO, zdjęciem wyróżniającym (tylko własne, R2) i harmonogramem publikacji. Czyste funkcje.

import { cleanCredit, type Credit } from "../shared/commons";

export type PostStatus = "draft" | "scheduled" | "published" | "archived";
/** Dyscypliny newsów (25.12.2026, 22:50; Formuła 1 i NFL od 29.12.2026, 23:40). */
export const CATEGORIES = ["tennis", "football", "basketball", "hockey", "f1", "nfl", "esport"] as const;
/** Dyscyplina sugestii z kanałów → kategoria newsa. */
export const SPORT_CATEGORY: Record<string, string> = { tennis: "tennis", football: "football", nba: "basketball", euroleague: "basketball", nhl: "hockey", f1: "f1", nfl: "nfl", cs2: "esport" };
/** Kategorie widoczne na stronie (właściciel, 29.12.2026, 23:40): Zawodnicy (injury), Transfery, Trenerzy. Wywiady usunięte, a od 31.12.2026, 19:59 także Ruchy kursów (odds) i Wydarzenia (general). Dyscyplina (CATEGORIES) służy tylko do dopasowania typów. */
export const TOPICS = ["transfer", "coach", "injury"] as const;
export type Topic = (typeof TOPICS)[number];
/** W bazie „general” znaczy teraz: bez kategorii. Taki news nie pokazuje jej na stronie, a szkicu bez kategorii nie da się opublikować. */
export type StoredTopic = Topic | "general";
/** Kafelki wiadomości na Dashboardzie (właściciel, 29.12.2026, 9:27): działy i dyscypliny. „noall” znaczy, że użytkownik usunął „Wszystkie wiadomości”; bez niego kafelek jest, także na dawnych kontach. */
export const NEWS_TILES: readonly string[] = [...TOPICS, ...CATEGORIES, "noall"];
export const isTopic = (v: unknown): v is Topic => TOPICS.includes(v as Topic);
/** Rodzaj propozycji z kanałów → dział. Kontuzja, wycofanie, walkower i zawieszenie to dla typera to samo: ktoś nie zagra. */
export const topicOf = (type: unknown): StoredTopic => (type === "injury" || type === "withdrawal" || type === "walkover" || type === "suspension" ? "injury" : type === "transfer" ? "transfer" : type === "coach" ? "coach" : "general");
export interface PostInput {
  topic?: unknown; unconfirmed?: unknown;
  title?: unknown; slug?: unknown; lead?: unknown; body_md?: unknown; seo_title?: unknown; meta_description?: unknown;
  tags?: unknown; cover_alt?: unknown; event_id?: unknown; match_label?: unknown; source_items?: unknown; ai_model?: unknown; category?: unknown; cover_credit?: unknown;
}
export interface PostClean {
  topic: StoredTopic; /** Doniesienia, nie fakt: na stronie widać „Niepotwierdzone” (właściciel, 29.12.2026). */ unconfirmed: boolean;
  category: string | null; title: string; slug: string; lead: string; body_md: string; seo_title: string; meta_description: string; tags: string[];
  cover_alt: string | null; event_id: string | null; match_label: string | null;
  source_items: { id: string; source: string; url: string; title: string }[]; ai_model: string | null; cover_credit: Credit | null;
}

const PL: Record<string, string> = { ą: "a", ć: "c", ę: "e", ł: "l", ń: "n", ó: "o", ś: "s", ź: "z", ż: "z" };
export function slugify(s: string): string {
  return String(s ?? "").toLowerCase().replace(/[ąćęłńóśźż]/g, (c) => PL[c]).normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80).replace(/-+$/g, "");
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim() : "").slice(0, max);
const one = (v: unknown, max: number) => str(v, max).replace(/\s+/g, " ");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Walidacja szkicu. Szkic może być niepełny; publikacja wymaga pól z checkPublishable(). */
export function cleanPost(input: PostInput): { ok: true; post: PostClean } | { ok: false; error: string } {
  if (!input || typeof input !== "object") return { ok: false, error: "invalid_body" };
  const title = one(input.title, 140);
  if (title.length < 5) return { ok: false, error: "title_length" };
  const slug = slugify(typeof input.slug === "string" && input.slug.trim() ? input.slug : title);
  if (slug.length < 3) return { ok: false, error: "invalid_slug" };
  const tags = Array.isArray(input.tags) ? [...new Set(input.tags.map((t) => one(t, 40)).filter((t) => t.length >= 2))].slice(0, 8) : [];
  const sources = Array.isArray(input.source_items) ? input.source_items.slice(0, 5).map((s: any) => ({
    id: one(s?.id, 40), source: one(s?.source, 80), url: /^https:\/\/[^\s"<>]+$/.test(String(s?.url ?? "")) ? String(s.url).slice(0, 500) : "", title: one(s?.title, 300),
  })).filter((s) => s.source && s.url) : [];
  const eventId = typeof input.event_id === "string" && UUID.test(input.event_id) ? input.event_id : null;
  return { ok: true, post: {
    topic: isTopic(input.topic) ? input.topic : "general", unconfirmed: input.unconfirmed === true, category: CATEGORIES.includes(input.category as any) ? String(input.category) : null, title, slug, lead: one(input.lead, 400), body_md: str(input.body_md, 20000), seo_title: one(input.seo_title, 70) || title.slice(0, 70),
    meta_description: one(input.meta_description, 170), tags, cover_alt: one(input.cover_alt, 200) || null,
    event_id: eventId, match_label: eventId ? one(input.match_label, 160) || null : null, source_items: sources, ai_model: one(input.ai_model, 60) || null, cover_credit: cleanCredit(input.cover_credit),
  } };
}

/** Warunki publikacji: lead, treść, opis meta, zdjęcie z tekstem alternatywnym, źródło. */
export function checkPublishable(p: { lead?: string | null; body_md?: string | null; meta_description?: string | null; cover_key?: string | null; cover_alt?: string | null; source_items?: unknown; category?: string | null; topic?: unknown }): string[] {
  const missing: string[] = [];
  if (!p.lead || p.lead.length < 20) missing.push("lead");
  if (!p.body_md || p.body_md.replace(/\s+/g, " ").length < 200) missing.push("treść (min. 200 znaków)");
  if (!p.meta_description || p.meta_description.length < 50) missing.push("opis meta (min. 50 znaków)");
  if (!p.cover_key) missing.push("zdjęcie wyróżniające");
  if (p.cover_key && !p.cover_alt) missing.push("tekst alternatywny zdjęcia");
  const src = typeof p.source_items === "string" ? JSON.parse(p.source_items || "[]") : p.source_items;
  if (!Array.isArray(src) || !src.length) missing.push("źródło");
  if (!p.category) missing.push("dyscyplina");
  if (!isTopic(p.topic)) missing.push("kategoria");
  return missing;
}

/**
 * Co zrobi „Opublikuj” (25.12.2026): data z pola, „now” = od razu. Bez daty szkic wychodzi teraz, a wpis zaplanowany lub opublikowany zachowuje swoją datę.
 * `fresh`: wpis właśnie teraz pojawia się na stronie po raz pierwszy (wtedy idzie alert).
 */
export function publishPlan(row: { status?: unknown; publish_at?: unknown; published_at?: unknown }, publishAt: string | null, now = Date.now()): { status: PostStatus; at: number; first: number; fresh: boolean } | null {
  const at = Number(row.publish_at) || 0, seen = Number(row.published_at) || 0, kept = !publishAt && (row.status === "published" || row.status === "scheduled") && at > 0;
  const live = isLive(row, now);
  const plan = kept ? { status: (at > now ? "scheduled" : "published") as PostStatus, at } : publishState(publishAt === "now" ? null : publishAt, now);
  // Wpis, który już jest na stronie, nie dostaje nowej daty przez „teraz”.
  if (!plan) return null;
  if (live && plan.status === "published") plan.at = at;
  const first = seen && seen <= now ? seen : plan.at;
  return { ...plan, first, fresh: plan.status === "published" && !live && !(seen && seen <= now) };
}
/** Wpis jest teraz na stronie: opublikowany albo zaplanowany, którego czas minął. */
export const isLive = (row: { status?: unknown; publish_at?: unknown }, now = Date.now()) => row.status === "published" || (row.status === "scheduled" && Number(row.publish_at) > 0 && Number(row.publish_at) <= now);

/** Status po publikacji z datą: przyszła data = zaplanowany, teraz/przeszła = opublikowany. */
export function publishState(publishAt: unknown, now = Date.now()): { status: PostStatus; at: number } | null {
  if (publishAt === null || publishAt === undefined || publishAt === "") return { status: "published", at: now };
  const t = Date.parse(String(publishAt));
  if (!Number.isFinite(t) || t > now + 60 * 86400e3) return null;
  return t > now + 60_000 ? { status: "scheduled", at: t } : { status: "published", at: now };
}

export const COVER_KEY = /^news\/covers\/[a-z0-9-]{3,90}-[0-9]{10,14}\.webp$/;
