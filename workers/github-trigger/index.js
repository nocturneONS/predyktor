const OWNER = "nocturneONS";
const REPOSITORY = "predyktor";
const WORKFLOW = "predyktor-provider-refresh.yml";
const API = `https://api.github.com/repos/${OWNER}/${REPOSITORY}/actions/workflows/${WORKFLOW}/dispatches`;
const WARSAW_RUN_HOURS = new Set([1, 5, 9, 13, 17, 21]);

function warsawHour(timestamp) {
  const hour = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Warsaw",
    hour: "2-digit",
    hourCycle: "h23",
  }).format(new Date(timestamp));
  return Number(hour);
}

async function dispatchPipeline(env, scheduledTime) {
  if (!env.GITHUB_ACTIONS_TOKEN) {
    throw new Error("Missing GITHUB_ACTIONS_TOKEN Worker secret");
  }

  const localHour = warsawHour(scheduledTime);
  if (!WARSAW_RUN_HOURS.has(localHour)) {
    console.log(JSON.stringify({
      event: "github_pipeline_dispatch_skipped",
      reason: "outside_warsaw_schedule",
      warsaw_hour: localHour,
      scheduled_time: scheduledTime,
    }));
    return;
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
    warsaw_hour: localHour,
    scheduled_time: scheduledTime,
  }));
}

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(dispatchPipeline(env, controller.scheduledTime));
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({
        service: "predyktor-github-pipeline-trigger",
        workflow: WORKFLOW,
        ref: "main",
        token_configured: Boolean(env.GITHUB_ACTIONS_TOKEN),
        timezone: "Europe/Warsaw",
        run_hours: [...WARSAW_RUN_HOURS],
      }, { headers: { "cache-control": "no-store" } });
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  },
};
