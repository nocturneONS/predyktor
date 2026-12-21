// Silnik AI OwlTips (22.12.2026): Workers AI za RPC (AiRpc) dla User API. Brak publicznego adresu.
// Model z ustawień w D1 (domyślnie Gemma 4 26B bez „myślenia”, zapasowy Mistral Small 3.1).
// Dzienny limit neuronów pilnowany przed wywołaniem (darmowa pula Cloudflare: 10 000 / dzień, reset 00:00 UTC).
import { WorkerEntrypoint } from "cloudflare:workers";

export interface Env { AI: Ai; DB: D1Database; DAILY_NEURON_CAP?: string }

import { DEFAULT_MODEL, FALLBACK_MODEL, MODELS, extractText, type GenerateInput, type GenerateResult } from "./lib";
export { MODELS };

const today = () => new Date().toISOString().slice(0, 10);

async function ensureTables(db: D1Database) {
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS ai_usage (day TEXT NOT NULL, task TEXT NOT NULL, calls INTEGER NOT NULL DEFAULT 0, neurons REAL NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, task))"),
    db.prepare("CREATE TABLE IF NOT EXISTS ai_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)"),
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

  async generate(input: GenerateInput): Promise<GenerateResult> {
    if (!input || typeof input.system !== "string" || typeof input.user !== "string" || input.user.length > 24000 || input.system.length > 8000) return { ok: false, error: "invalid_input" };
    await this.init();
    if (await this.spentToday() >= this.cap()) return { ok: false, error: "daily_limit" };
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
