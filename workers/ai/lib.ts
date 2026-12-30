// Czyste elementy silnika AI (testowalne bez środowiska Workers).
export const MODELS: Record<string, { id: string; extra: Record<string, unknown>; label: string }> = {
  gemma: { id: "@cf/google/gemma-4-26b-a4b-it", extra: { chat_template_kwargs: { enable_thinking: false } }, label: "Gemma 4 26B" },
  mistral: { id: "@cf/mistralai/mistral-small-3.1-24b-instruct", extra: {}, label: "Mistral Small 3.1 24B" },
};
export const DEFAULT_MODEL = "gemma";
export const FALLBACK_MODEL = "mistral";

export interface GenerateInput { task: "tip_analysis" | "news_article" | "news_sort" | "translation" | "news_cover_scene"; system: string; user: string; max_tokens?: number; temperature?: number }
export interface GenerateResult { ok: boolean; text?: string; model?: string; neurons?: number; ms?: number; error?: string; fallback?: boolean }

/** Obrazy (26.12.2026). Cennik Cloudflare: opłata za pierwszy megapiksel, mniejszy obraz kosztuje tyle samo. */
export const IMAGE_MODELS: Record<string, { id: string; neurons: number; label: string }> = {
  fast: { id: "@cf/black-forest-labs/flux-2-klein-4b", neurons: 104.2, label: "FLUX.2 klein 4B" },
  best: { id: "@cf/black-forest-labs/flux-2-klein-9b", neurons: 1363.64, label: "FLUX.2 klein 9B" },
};
/** Tyle z dziennej puli mogą zużyć obrazy; reszta zostaje na teksty i tłumaczenia. */
export const IMAGE_CAP = 4500;
/** Osobne dzienne limity zadań, które działają same: sortowanie nagłówków nie może zabrać puli redakcji (30.12.2026: z 2500 na 5500, dla redakcji zostaje 3500 z 9000). */
export const TASK_CAP: Record<string, number> = { news_sort: 5500 };
export interface ImageResult { ok: boolean; image?: string; model?: string; neurons?: number; error?: string }
/** Typ pliku z pierwszych bajtów; null, gdy to nie obraz. */
export function imageType(b64: unknown): string | null {
  if (typeof b64 !== "string" || b64.length < 1000) return null;
  return b64.startsWith("/9j/") ? "image/jpeg" : b64.startsWith("iVBORw0KGgo") ? "image/png" : b64.startsWith("UklGR") ? "image/webp" : null;
}
export function extractText(res: any): string | null {
  const t = res?.choices?.[0]?.message?.content ?? res?.response ?? null;
  return typeof t === "string" && t.trim() ? t.trim() : null;
}

