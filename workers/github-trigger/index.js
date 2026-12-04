interface Env {
  GITHUB_ACTIONS_TOKEN?: string;
}

const OWNER = "nocturneONS";
const REPOSITORY = "predyktor";
const WORKFLOW = "predyktor-betfan-refresh.yml";
const API = `https://api.github.com/repos/${OWNER}/${REPOSITORY}/actions/workflows/${WORKFLOW}/dispatches`;

async function dispatchPipeline(env: Env, scheduledTime: number): Promise<void> {
  if (!env.GITHUB_ACTIONS_TOKEN) {
    throw new Error("Missing GITHUB_ACTIONS_TOKEN Worker secret");
  }

  const response = await fetch(API, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${env.GITHUB_ACTIONS_TOKEN}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "PREDYKTOR-Cloudflare-Cron",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ ref: "main" }),
    signal: AbortSignal.timeout(15000),
  });

  if (response.status !== 204) {
    const body = (await response.text()).slice(0, 500);
    throw new Error(`GitHub workflow dispatch failed: HTTP ${response.status}; body=${body}`);
  }

  console.log(JSON.stringify({
    event: "github_pipeline_dispatched",
    repository: `${OWNER}/${REPOSITORY}`,
    workflow: WORKFLOW,
    ref: "main",
    scheduled_time: scheduledTime,
  }));
}

export default {
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(dispatchPipeline(env, controller.scheduledTime));
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({
        service: "predyktor-github-pipeline-trigger",
        workflow: WORKFLOW,
        ref: "main",
        token_configured: Boolean(env.GITHUB_ACTIONS_TOKEN),
      }, { headers: { "cache-control": "no-store" } });
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  },
};
