export { OddsAggregationWorkflow } from "./workflow";

interface WorkflowInstance {
  id: string;
  status(): Promise<unknown>;
}
interface WorkflowBinding {
  create(options: { params: { source?: string } }): Promise<WorkflowInstance>;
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
  IFORBET_WORKER_URL: string;
  IFORBET_ENABLED?: string;
  STS_WORKER_URL: string;
  STS_ENABLED?: string;
  BETCLIC_ENABLED?: string;
  ODDS_AGGREGATION: WorkflowBinding;
}
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
import { isWritesEnabled } from "./safety";
export { isWritesEnabled } from "./safety";
function authorized(request: Request, env: Env): boolean {
  return Boolean(env.ORCHESTRATOR_TOKEN) && request.headers.get("authorization") === `Bearer ${env.ORCHESTRATOR_TOKEN}`;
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
async function startScheduledWorkflow(env: Env, scheduledTime: number): Promise<void> {
  const { hour, minute } = warsawParts(scheduledTime);
  const targetMinute = WARSAW_RUN_SLOTS.get(hour);
  if (targetMinute === undefined || minute !== targetMinute) {
    console.log(JSON.stringify({ event: "odds_workflow_skipped", reason: "outside_warsaw_run_slot", warsaw_hour: hour, warsaw_minute: minute, expected_minute: targetMinute ?? null }));
    return;
  }
  const instance = await env.ODDS_AGGREGATION.create({ params: { source: "cron" } });
  console.log(JSON.stringify({ event: "odds_workflow_started", instance_id: instance.id, source: "cron", warsaw_hour: hour, warsaw_minute: minute, scheduled_time: scheduledTime }));
}
export default {
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(startScheduledWorkflow(env, controller.scheduledTime));
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") {
      return json({ service: "predyktor-odds-orchestrator", stage: "durable-provider-ingestion", writes_enabled: isWritesEnabled(env.ENABLE_WRITES), cron_enabled: true, timezone: "Europe/Warsaw", run_slots: [...WARSAW_RUN_SLOTS.entries()].map(([hour, minute]) => ({ hour, minute })), superbet_enabled: env.SUPERBET_ENABLED === "true", iforbet_enabled: env.IFORBET_ENABLED === "true", sts_enabled: env.STS_ENABLED === "true", betclic_enabled: env.BETCLIC_ENABLED === "true" });
    }
    if (!authorized(request, env)) return json({ error: "unauthorized" }, 401);
    if (url.pathname === "/start" && request.method === "POST") {
      if (!isWritesEnabled(env.ENABLE_WRITES)) return json({ error: "writes_disabled", message: "Production writes are deliberately disabled until the legacy bookmaker trigger is paused." }, 409);
      const instance = await env.ODDS_AGGREGATION.create({ params: { source: "manual" } });
      return json({ instance_id: instance.id, status: await instance.status() }, 202);
    }
    if (url.pathname === "/status" && request.method === "GET") {
      const instanceId = url.searchParams.get("id");
      if (!instanceId) return json({ error: "missing_instance_id" }, 400);
      try {
        const instance = await env.ODDS_AGGREGATION.get(instanceId);
        return json({ instance_id: instance.id, status: await instance.status() });
      } catch { return json({ error: "instance_not_found" }, 404); }
    }
    return json({ error: "not_found" }, 404);
  },
};
