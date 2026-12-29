// Zastępnik modułu "cloudflare:workers" dla testów w Node (vitest). W Workerze używany jest prawdziwy moduł.
export class WorkerEntrypoint<Env = unknown> {
  protected ctx: unknown;
  protected env: Env;
  constructor(ctx: unknown, env: Env) { this.ctx = ctx; this.env = env; }
}
export class DurableObject<Env = unknown> extends WorkerEntrypoint<Env> {}
