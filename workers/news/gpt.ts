// GPT: warstwa decyzyjna przy propozycjach typów. Ocenia, niczego nie publikuje. Newsów nie dotyka: te pisze i zatwierdza redakcja.
// 31.12.2026, 11:47: właściciel zamienił Gemini na GPT, bo Google zażądał 200 zł pierwszej wpłaty. Zasady z 30.12, 17:19 bez zmian.
// Klucz: sekret OPENAI_API_KEY w Workerze predyktor-news. OpenAI nie uczy się na zapytaniach z API, a `store: false` nie zapisuje odpowiedzi.
export const GPT = { model: "gpt-6-luna", label: "GPT-6 Luna" };
/** Tyle może kosztować miesiąc; po przekroczeniu GPT milczy do pierwszego dnia następnego, a propozycje czekają bez opinii. */
export const MONTH_USD = 5;
/** Cennik OpenAI z 31.12.2026, USD za milion tokenów. Myślenie jest już w tokenach odpowiedzi. */
export const PRICE = { input: 0.1, cached: 0.01, write: 0.125, output: 0.5 };
export interface Usage { input: number; cached: number; output: number; usd: number }
const num = (v: unknown) => Math.max(0, Number(v) || 0);
export function usageOf(r: any): Usage {
  const u = r?.usage, input = num(u?.input_tokens), cached = Math.min(input, num(u?.input_tokens_details?.cached_tokens)), write = Math.min(input - cached, num(u?.input_tokens_details?.cache_write_tokens)), output = num(u?.output_tokens);
  return { input, cached, output, usd: ((input - cached - write) * PRICE.input + cached * PRICE.cached + write * PRICE.write + output * PRICE.output) / 1e6 };
}
/** Tekst tylko z odpowiedzi dokończonej: urwany JSON odpada. */
export const outputText = (r: any): string | null => (r?.status !== "completed" ? null : (r.output ?? []).filter((o: any) => o?.type === "message").flatMap((o: any) => o.content ?? []).filter((c: any) => c?.type === "output_text").map((c: any) => c.text).join("") || null);
export interface Question { system: string; input: string; schema: Record<string, unknown> }
export async function ask(key: string, q: Question): Promise<{ text: string | null; usage: Usage; error?: string }> {
  const word = (v: unknown) => String(v ?? "").replace(/[^\w.:-]+/g, "_").slice(0, 60);
  try {
    const r = await fetch("https://api.openai.com/v1/responses", { method: "POST", signal: AbortSignal.timeout(120e3), headers: { authorization: "Bearer " + key.trim(), "content-type": "application/json" },
      body: JSON.stringify({ model: GPT.model, store: false, reasoning: { effort: "medium" }, max_output_tokens: 16000, instructions: q.system, input: q.input, text: { format: { type: "json_schema", name: "tips", strict: true, schema: q.schema } } }) });
    const j: any = await r.json().catch(() => null); if (!r.ok) return { text: null, usage: usageOf(null), error: r.status + ":" + word(j?.error?.code ?? j?.error?.type ?? "http") };
    const text = outputText(j); return { text, usage: usageOf(j), ...(text ? {} : { error: word(j?.incomplete_details?.reason ?? j?.status ?? "empty") }) };
  } catch (e) { return { text: null, usage: usageOf(null), error: word((e as Error)?.name ?? "error") }; }
}
