// Silnik AI Owltips (22.12.2026): Workers AI za RPC (AiRpc) dla User API. Brak publicznego adresu.
// Model z ustawień w D1 (domyślnie Gemma 4 26B bez „myślenia”, zapasowy Mistral Small 3.1).
// Dzienny limit neuronów pilnowany przed wywołaniem (darmowa pula Cloudflare: 10 000 / dzień, reset 00:00 UTC).
import { WorkerEntrypoint } from "cloudflare:workers";

export interface Env { AI: Ai; DB: D1Database; DAILY_NEURON_CAP?: string }

import { DEFAULT_MODEL, FALLBACK_MODEL, IMAGE_CAP, TASK_CAP, IMAGE_MODELS, MODELS, extractText, imageType, type GenerateInput, type GenerateResult, type ImageResult } from "./lib";
import { MAX_SOURCE, checkTranslation, clean, isLang, parseTranslation, sourceHash, translatePrompt, type Fields, type Stored } from "../shared/translate";
export { MODELS };

const today = () => new Date().toISOString().slice(0, 10);

async function ensureTables(db: D1Database) {
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS ai_usage (day TEXT NOT NULL, task TEXT NOT NULL, calls INTEGER NOT NULL DEFAULT 0, neurons REAL NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, task))"),
    db.prepare("CREATE TABLE IF NOT EXISTS ai_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)"),
    // Tłumaczenia newsów i analiz (24.12.2026). failures: po 3 nieudanych próbach dla tej samej treści nie próbujemy dalej.
    db.prepare("CREATE TABLE IF NOT EXISTS translations (kind TEXT NOT NULL, ref TEXT NOT NULL, lang TEXT NOT NULL, hash TEXT NOT NULL, fields TEXT, edited INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0, note TEXT, updated_at INTEGER NOT NULL, PRIMARY KEY (kind, ref, lang))"),
  ]);
}

export class AiRpc extends WorkerEntrypoint<Env> {
  private ready = false;
  private async init() { if (!this.ready) { await ensureTables(this.env.DB); this.ready = true; } }

  async settings() {
    await this.init();
    const row = await this.env.DB.prepare("SELECT value FROM ai_settings WHERE key = 'model'").first<{ value: string }>();
    const model = row?.value && MODELS[row.value] ? row.value : DEFAULT_MODEL;
    return { model, models: Object.entries(MODELS).map(([key, m]) => ({ key, label: m.label })), cap: this.cap() };
  }

  async setModel(model: string) {
    if (!MODELS[model]) return { ok: false, error: "unknown_model" };
    await this.init();
    await this.env.DB.prepare("INSERT INTO ai_settings (key, value, updated_at) VALUES ('model', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(model, Date.now()).run();
    return { ok: true, model };
  }

  async usage(days = 7) {
    await this.init();
    const rows = (await this.env.DB.prepare("SELECT day, task, calls, neurons, failures FROM ai_usage ORDER BY day DESC LIMIT ?").bind(Math.min(60, days * 2)).all()).results ?? [];
    return { cap: this.cap(), today: await this.spentToday(), rows };
  }

  /** Zapisane tłumaczenia dla listy numerów. */
  async translations(kind: string, refs: string[], lang: string): Promise<Stored[]> {
    await this.init(); const out: Stored[] = [];
    for (let i = 0; i < refs.length; i += 80) {
      const part = refs.slice(i, i + 80).map(String);
      const rows = (await this.env.DB.prepare(`SELECT ref, hash, fields, edited FROM translations WHERE kind = ? AND lang = ? AND fields IS NOT NULL AND ref IN (${part.map(() => "?").join(",")})`).bind(kind, lang, ...part).all<{ ref: string; hash: string; fields: string; edited: number }>()).results ?? [];
      out.push(...rows.map((r) => ({ ref: r.ref, hash: r.hash, fields: JSON.parse(r.fields) as Fields, edited: r.edited === 1 })));
    }
    return out;
  }
  /** Tłumaczy brakujące pozycje. Kontrola liczb i nazwisk; tekst z błędem nie jest zapisywany. */
  async translateMissing(kind: string, items: { ref: string; fields: Fields }[], lang: string): Promise<{ done: number; failed: number; skipped: number; error?: string }> {
    const sum: { done: number; failed: number; skipped: number; error?: string } = { done: 0, failed: 0, skipped: 0 };
    if (!isLang(lang)) return { ...sum, error: "unknown_language" };
    await this.init();
    // Jedno zapytanie na całą listę: przy sześciu językach osobne odczyty przekraczałyby limit zapytań Workera.
    const list = items.slice(0, 40), known = new Map(list.length ? ((await this.env.DB.prepare(`SELECT ref, hash, fields IS NOT NULL AS ok, failures FROM translations WHERE kind = ? AND lang = ? AND ref IN (${list.map(() => "?").join(",")})`).bind(kind, lang, ...list.map((i) => i.ref)).all<{ ref: string; hash: string; ok: number; failures: number }>()).results ?? []).map((r) => [r.ref, r]) : []);
    let tried = 0;
    for (const it of list) {
      const fields = clean(it.fields), hash = sourceHash(fields);
      const row = known.get(it.ref);
      if (!Object.keys(fields).length || Object.values(fields).join("").length > MAX_SOURCE || (row?.hash === hash && (row.ok || row.failures >= 3))) { sum.skipped++; continue; }
      if (++tried > 5) break; // reszta przy następnej partii
      // Najpierw kasujemy tłumaczenie starej wersji: lista newsów pokazuje zapisane tłumaczenie bez sprawdzania odcisku.
      if (row?.ok) await this.env.DB.prepare("UPDATE translations SET fields = NULL WHERE kind = ? AND ref = ? AND lang = ?").bind(kind, it.ref, lang).run();
      const prompt = translatePrompt(fields, lang), res = await this.generate({ task: "translation", ...prompt, max_tokens: 2500, temperature: 0.1 });
      if (!res.ok || !res.text) { if (res.error === "daily_limit") return { ...sum, error: "daily_limit" }; sum.failed++; continue; }
      const out = parseTranslation(res.text, fields), problems = out ? checkTranslation(fields, out) : ["nieczytelna odpowiedź"], good = out && !problems.length;
      if (!good) console.log(JSON.stringify({ event: "translation_rejected", kind, ref: it.ref, lang, problems }));
      await this.env.DB.prepare(`INSERT INTO translations (kind, ref, lang, hash, fields, edited, failures, note, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)
        ON CONFLICT(kind, ref, lang) DO UPDATE SET hash = excluded.hash, fields = excluded.fields, edited = 0, failures = excluded.failures, note = excluded.note, updated_at = excluded.updated_at`)
        .bind(kind, it.ref, lang, hash, good ? JSON.stringify(out) : null, good ? 0 : (row?.hash === hash ? row.failures : 0) + 1, problems.join("; ").slice(0, 300) || null, Date.now()).run();
      if (good) sum.done++; else sum.failed++;
    }
    await this.env.DB.prepare("DELETE FROM translations WHERE updated_at < ?").bind(Date.now() - 120 * 86400e3).run();
    return sum;
  }
  /** Poprawka admina; obowiązuje do następnej zmiany polskiego tekstu. */
  async saveTranslation(kind: string, ref: string, lang: string, source: Fields, fields: Fields): Promise<{ ok: boolean; error?: string }> {
    const src = clean(source), out = clean(fields);
    if (!isLang(lang) || Object.keys(src).some((k) => !out[k]) || Object.keys(out).some((k) => !(k in src))) return { ok: false, error: "invalid_translation" };
    await this.init();
    await this.env.DB.prepare(`INSERT INTO translations (kind, ref, lang, hash, fields, edited, failures, updated_at) VALUES (?, ?, ?, ?, ?, 1, 0, ?)
      ON CONFLICT(kind, ref, lang) DO UPDATE SET hash = excluded.hash, fields = excluded.fields, edited = 1, failures = 0, note = NULL, updated_at = excluded.updated_at`).bind(kind, ref, lang, sourceHash(src), JSON.stringify(out), Date.now()).run();
    return { ok: true };
  }

  private cap() { const n = Number(this.env.DAILY_NEURON_CAP ?? 9000); return Number.isFinite(n) && n > 0 ? n : 9000; }
  private async spentToday() {
    const r = await this.env.DB.prepare("SELECT COALESCE(SUM(neurons), 0) AS n FROM ai_usage WHERE day = ?").bind(today()).first<{ n: number }>();
    return Number(r?.n ?? 0);
  }
  private async record(task: string, neurons: number, failed: boolean) {
    await this.env.DB.prepare(`INSERT INTO ai_usage (day, task, calls, neurons, failures) VALUES (?, ?, 1, ?, ?)
      ON CONFLICT(day, task) DO UPDATE SET calls = calls + 1, neurons = neurons + excluded.neurons, failures = failures + excluded.failures`)
      .bind(today(), task, neurons, failed ? 1 : 0).run();
  }

  /** Obraz z opisu. Modele FLUX.2 przyjmują tylko dane formularza (multipart) i zwracają obraz w base64. */
  async image(input: { prompt: string; width: number; height: number; quality?: string }): Promise<ImageResult> {
    const m = IMAGE_MODELS[input?.quality === "best" ? "best" : "fast"]!;
    if (typeof input?.prompt !== "string" || input.prompt.length < 20 || input.prompt.length > 2000) return { ok: false, error: "invalid_input" };
    await this.init();
    if (await this.spentToday() + m.neurons > this.cap()) return { ok: false, error: "daily_limit" };
    const used = Number((await this.env.DB.prepare("SELECT neurons AS n FROM ai_usage WHERE day = ? AND task = 'news_cover'").bind(today()).first<{ n: number }>())?.n ?? 0);
    if (used + m.neurons > IMAGE_CAP) return { ok: false, error: "image_limit" };
    try {
      const form = new FormData(); form.append("prompt", input.prompt); form.append("width", String(input.width)); form.append("height", String(input.height)); form.append("seed", String(Math.floor(Math.random() * 2 ** 31)));
      const packed = new Response(form), res: any = await this.env.AI.run(m.id as any, { multipart: { body: packed.body, contentType: packed.headers.get("content-type") } } as any);
      const type = imageType(res?.image); await this.record("news_cover", Number(res?.usage?.neurons) || m.neurons, !type);
      return type ? { ok: true, image: "data:" + type + ";base64," + res.image, model: m.label, neurons: m.neurons } : { ok: false, error: "image_failed" };
    } catch (e) {
      const error = String((e as Error)?.message ?? e).slice(0, 200); console.log(JSON.stringify({ event: "ai_image_failed", model: m.label, error })); await this.record("news_cover", 0, true).catch(() => {});
      return { ok: false, error: /nsfw|flagged|safety|moderat/i.test(error) ? "image_rejected" : "image_failed" };
    }
  }

  async generate(input: GenerateInput): Promise<GenerateResult> {
    if (!input || typeof input.system !== "string" || typeof input.user !== "string" || input.user.length > 24000 || input.system.length > 8000) return { ok: false, error: "invalid_input" };
    await this.init();
    if (await this.spentToday() >= this.cap()) return { ok: false, error: "daily_limit" };
    const own = TASK_CAP[input.task];
    if (own && Number((await this.env.DB.prepare("SELECT neurons AS n FROM ai_usage WHERE day = ? AND task = ?").bind(today(), input.task).first<{ n: number }>())?.n ?? 0) >= own) return { ok: false, error: "task_limit" };
    const { model } = await this.settings();
    const order = model === FALLBACK_MODEL ? [model] : [model, FALLBACK_MODEL];
    let lastError = "";
    for (const [i, key] of order.entries()) {
      const m = MODELS[key];
      const t0 = Date.now();
      try {
        const res: any = await this.env.AI.run(m.id as any, {
          messages: [{ role: "system", content: input.system }, { role: "user", content: input.user }],
          max_tokens: Math.min(2500, input.max_tokens ?? 900), temperature: input.temperature ?? 0.3, ...m.extra,
        } as any);
        const neurons = Number(res?.usage?.neurons ?? 0) || 0;
        const text = extractText(res);
        await this.record(input.task, neurons, !text);
        if (text) return { ok: true, text, model: m.label, neurons: Math.round(neurons * 10) / 10, ms: Date.now() - t0, fallback: i > 0 };
        lastError = "empty_response";
      } catch (e) {
        lastError = String((e as Error)?.message ?? e).slice(0, 160);
        await this.record(input.task, 0, true).catch(() => {});
      }
    }
    console.log(JSON.stringify({ event: "ai_generate_failed", task: input.task, error: lastError }));
    return { ok: false, error: "ai_failed" };
  }
}

export default { async fetch() { return new Response("Not found", { status: 404 }); } } satisfies ExportedHandler<Env>;
