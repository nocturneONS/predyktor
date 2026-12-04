const OWNER = "nocturneONS";
const REPOSITORY = "predyktor";
const WORKFLOW = "predyktor-provider-refresh.yml";
const API = `https://api.github.com/repos/${OWNER}/${REPOSITORY}/actions/workflows/${WORKFLOW}/dispatches`;

// One stable minute per Warsaw run hour, spread across the four-hour cadence.
const WARSAW_RUN_SLOTS = new Map([
  [1, 7],
  [5, 23],
  [9, 41],
  [13, 12],
  [17, 34],
  [21, 52],
]);

function warsawParts(timestamp) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Warsaw",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(timestamp));
  const value = (type) => Number(parts.find((part) => part.type === type)?.value ?? "0");
  return { hour: value("hour"), minute: value("minute") };
}

async function dispatchPipeline(env, scheduledTime) {
  const { hour, minute } = warsawParts(scheduledTime);
  const targetMinute = WARSAW_RUN_SLOTS.get(hour);
  if (targetMinute === undefined || minute !== targetMinute) {
    console.log(JSON.stringify({
      event: "github_pipeline_dispatch_skipped",
      reason: "outside_warsaw_run_slot",
      warsaw_hour: hour,
      warsaw_minute: minute,
      expected_minute: targetMinute ?? null,
      scheduled_time: scheduledTime,
    }));
    return;
  }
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
    warsaw_hour: hour,
    warsaw_minute: minute,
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
        run_slots: [...WARSAW_RUN_SLOTS.entries()].map(([hour, minute]) => ({ hour, minute })),
      }, { headers: { "cache-control": "no-store" } });
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  },
};
