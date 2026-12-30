// Gemini: warstwa decyzyjna przy propozycjach typów (właściciel, 30.12.2026, 17:19). Ocenia, niczego nie publikuje. Newsów nie dotyka: te pisze i zatwierdza redakcja.
// Klucz: sekret GEMINI_API_KEY w Workerze predyktor-news, z włączonymi płatnościami (na darmowym planie Google uczy się na zapytaniach).
export const GEMINI = { model: "gemini-3.8-flash", label: "Gemini 3.8 Flash" };
/** Tyle może kosztować miesiąc; po przekroczeniu Gemini milczy do pierwszego dnia następnego, a propozycje czekają bez opinii. */
export const MONTH_USD = 10;
/** Cennik Google z 30.12.2026, USD za milion tokenów: od 1.01.2027 dwa razy drożej. Myślenie liczy się jak odpowiedź. */
export const price = (now: number) => (now < Date.UTC(2027, 0, 1) ? { input: 0.75, cached: 0.075, output: 3.75 } : { input: 1.5, cached: 0.15, output: 7.5 });
export interface Usage { input: number; cached: number; output: number; usd: number }
const num = (v: unknown) => Math.max(0, Number(v) || 0);
export function usageOf(r: any, now = Date.now()): Usage {
  const u = r?.usageMetadata, input = num(u?.promptTokenCount), cached = Math.min(input, num(u?.cachedContentTokenCount)), output = num(u?.candidatesTokenCount) + num(u?.thoughtsTokenCount), p = price(now);
  return { input, cached, output, usd: ((input - cached) * p.input + cached * p.cached + output * p.output) / 1e6 };
}
/** Tekst tylko z odpowiedzi dokończonej: urwany JSON odpada. */
export const outputText = (r: any): string | null => { const c = r?.candidates?.[0]; if (c?.finishReason !== "STOP") return null; return (c.content?.parts ?? []).filter((p: any) => !p?.thought && typeof p?.text === "string").map((p: any) => p.text).join("") || null; };
export interface Question { system: string; input: string; schema: Record<string, unknown> }
export async function ask(key: string, q: Question): Promise<{ text: string | null; usage: Usage; error?: string }> {
  const word = (v: unknown) => String(v ?? "").replace(/[^\w.:-]+/g, "_").slice(0, 60);
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI.model}:generateContent`, { method: "POST", signal: AbortSignal.timeout(90e3), headers: { "x-goog-api-key": key, "content-type": "application/json" },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: q.system }] }, contents: [{ role: "user", parts: [{ text: q.input }] }], generationConfig: { responseMimeType: "application/json", responseJsonSchema: q.schema, maxOutputTokens: 12000, thinkingConfig: { thinkingLevel: "LOW" } } }) });
    const j: any = await r.json().catch(() => null); if (!r.ok) return { text: null, usage: usageOf(null), error: r.status + ":" + word(j?.error?.status ?? "http") };
    const text = outputText(j); return { text, usage: usageOf(j), ...(text ? {} : { error: word(j?.promptFeedback?.blockReason ?? j?.candidates?.[0]?.finishReason ?? "empty") }) };
  } catch (e) { return { text: null, usage: usageOf(null), error: word((e as Error)?.name ?? "error") }; }
}
