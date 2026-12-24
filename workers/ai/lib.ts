// Czyste elementy silnika AI (testowalne bez środowiska Workers).
export const MODELS: Record<string, { id: string; extra: Record<string, unknown>; label: string }> = {
  gemma: { id: "@cf/google/gemma-4-26b-a4b-it", extra: { chat_template_kwargs: { enable_thinking: false } }, label: "Gemma 4 26B" },
  mistral: { id: "@cf/mistralai/mistral-small-3.1-24b-instruct", extra: {}, label: "Mistral Small 3.1 24B" },
};
export const DEFAULT_MODEL = "gemma";
export const FALLBACK_MODEL = "mistral";

export interface GenerateInput { task: "tip_analysis" | "news_article" | "translation"; system: string; user: string; max_tokens?: number; temperature?: number }
export interface GenerateResult { ok: boolean; text?: string; model?: string; neurons?: number; ms?: number; error?: string; fallback?: boolean }

export function extractText(res: any): string | null {
  const t = res?.choices?.[0]?.message?.content ?? res?.response ?? null;
  return typeof t === "string" && t.trim() ? t.trim() : null;
}

