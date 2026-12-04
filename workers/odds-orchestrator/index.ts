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
  ODDS_AGGREGATION: WorkflowBinding;
}
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
import { isWritesEnabled } from "./safety";
export { isWritesEnabled } from "./safety";
function authorized(request: Request, env: Env): boolean {
  return Boolean(env.ORCHESTRATOR_TOKEN) && request.headers.get("authorization") === `Bearer ${env.ORCHESTRATOR_TOKEN}`;
}
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") {
      return json({ service: "predyktor-odds-orchestrator", stage: "durable-provider-ingestion", writes_enabled: isWritesEnabled(env.ENABLE_WRITES), cron_enabled: false });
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
