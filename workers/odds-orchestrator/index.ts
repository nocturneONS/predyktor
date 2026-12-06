export { OddsAggregationWorkflow } from "./workflow";
export { OddsProviderBatchWorkflow } from "./batch-workflow";

type ProviderName = "betclic" | "betfan" | "efortuna" | "lvbet" | "superbet" | "sts";
interface WorkflowInstance {
  id: string;
  status(): Promise<unknown>;
}
interface WorkflowBinding {
  create(options: { id: string; params: { source: string; provider: ProviderName } }): Promise<WorkflowInstance>;
  get(id: string): Promise<WorkflowInstance>;
}
interface BatchWorkflowBinding {
  create(options: { id: string; params: { source: string; runKey: string } }): Promise<WorkflowInstance>;
  get(id: string): Promise<WorkflowInstance>;
}
interface Env {
  ORCHESTRATOR_TOKEN?: string;
  ENABLE_WRITES?: string;
  BETFAN_WORKER_URL: string;
  EFORTUNA_WORKER_URL: string;
  LVBET_WORKER_URL: string;
  SUPERBET_WORKER_URL: string;
  SUPERBET_ENABLED?: string;
  STS_WORKER_URL: string;
  BETCLIC_WORKER_URL: string;
  BETCLIC_WORKFLOW: WorkflowBinding;
  BATCH_WORKFLOW: BatchWorkflowBinding;
  BETFAN_WORKFLOW: WorkflowBinding;
  EFORTUNA_WORKFLOW: WorkflowBinding;
  LVBET_WORKFLOW: WorkflowBinding;
  SUPERBET_WORKFLOW: WorkflowBinding;
  STS_WORKFLOW: WorkflowBinding;
}
const PROVIDERS: ProviderName[] = ["betfan", "efortuna", "lvbet", "superbet", "sts", "betclic"];
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
import { isWritesEnabled } from "./safety";
export { isWritesEnabled } from "./safety";

function authorized(request: Request, env: Env): boolean {
  return Boolean(env.ORCHESTRATOR_TOKEN) && request.headers.get("authorization") === `Bearer ${env.ORCHESTRATOR_TOKEN}`;
}
function workflowFor(env: Env, provider: ProviderName): WorkflowBinding {
  const bindings: Record<ProviderName, WorkflowBinding> = {
    betclic: env.BETCLIC_WORKFLOW,
    betfan: env.BETFAN_WORKFLOW,
    efortuna: env.EFORTUNA_WORKFLOW,
    lvbet: env.LVBET_WORKFLOW,
    superbet: env.SUPERBET_WORKFLOW,
    sts: env.STS_WORKFLOW,
  };
  return bindings[provider];
}
type ProviderStartResult =
  | { provider: ProviderName; instance_id: string; reused: boolean }
  | { provider: ProviderName; error: string };

async function startProviderBatch(env: Env, source: string, runKey: string) {
  const id = `odds-batch-${runKey}`;
  try {
    const instance = await env.BATCH_WORKFLOW.create({ id, params: { source, runKey } });
    return { instance_id: instance.id, reused: false };
  } catch (createError) {
    try {
      const existing = await env.BATCH_WORKFLOW.get(id);
      return { instance_id: existing.id, reused: true };
    } catch {
      throw createError;
    }
  }
}

const WARSAW_RUN_SLOTS = new Map<number, number>([
  [1, 7],
  [5, 23],
  [9, 41],
  [13, 12],
  [17, 34],
  [21, 52],
]);
function warsawParts(timestamp: number): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Warsaw",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(timestamp));
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? "0");
  return { hour: value("hour"), minute: value("minute") };
}
async function startScheduledWorkflows(env: Env, scheduledTime: number): Promise<void> {
  const { hour, minute } = warsawParts(scheduledTime);
  const targetMinute = WARSAW_RUN_SLOTS.get(hour);
  if (targetMinute === undefined || minute !== targetMinute) {
    console.log(JSON.stringify({ event: "odds_workflow_skipped", reason: "outside_warsaw_run_slot", warsaw_hour: hour, warsaw_minute: minute, expected_minute: targetMinute ?? null }));
    return;
  }
  const batch = await startProviderBatch(env, "cron", String(scheduledTime));
  console.log(JSON.stringify({ event: "odds_provider_batch_started", ...batch, source: "cron", warsaw_hour: hour, warsaw_minute: minute, scheduled_time: scheduledTime }));
}
export default {
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(startScheduledWorkflows(env, controller.scheduledTime));
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") {
      return json({
        service: "predyktor-odds-orchestrator",
        stage: "ordered-provider-batch-workflow",
        writes_enabled: isWritesEnabled(env.ENABLE_WRITES),
        cron_enabled: true,
        timezone: "Europe/Warsaw",
        run_slots: [...WARSAW_RUN_SLOTS.entries()].map(([hour, minute]) => ({ hour, minute })),
        providers: PROVIDERS,
        superbet_enabled: env.SUPERBET_ENABLED === "true",
      });
    }
    if (!authorized(request, env)) return json({ error: "unauthorized" }, 401);
    if (url.pathname === "/start" && request.method === "POST") {
      if (!isWritesEnabled(env.ENABLE_WRITES)) return json({ error: "writes_disabled", message: "Production writes are deliberately disabled until the legacy bookmaker trigger is paused." }, 409);
      const runKey = `manual-${Date.now()}`;
      try {
        const result = await startProviderBatch(env, "manual", runKey);
        return json({ ...result, run_key: runKey }, 202);
      } catch (error) {
        return json({ error: "workflow_start_failed", message: error instanceof Error ? error.message : String(error) }, 502);
      }
    }
    if (url.pathname === "/status" && request.method === "GET") {
      const instanceId = url.searchParams.get("id");
      if (!instanceId) return json({ error: "missing_instance_id" }, 400);
      if (instanceId.startsWith("odds-batch-")) {
        try {
          const instance = await env.BATCH_WORKFLOW.get(instanceId);
          return json({ workflow: "provider_batch", instance_id: instance.id, status: await instance.status() });
        } catch {
          return json({ error: "instance_not_found" }, 404);
        }
      }
      const provider = PROVIDERS.find((item) => instanceId.startsWith(`odds-${item}-`));
      if (!provider) return json({ error: "unknown_provider_instance_id" }, 400);
      try {
        const instance = await workflowFor(env, provider).get(instanceId);
        return json({ provider, instance_id: instance.id, status: await instance.status() });
      } catch {
        return json({ error: "instance_not_found" }, 404);
      }
    }
    return json({ error: "not_found" }, 404);
  },
};
