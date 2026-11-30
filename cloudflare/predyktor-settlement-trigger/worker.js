const OWNER = "nocturneONS";
const REPOSITORY = "predyktor";
const WORKFLOW = "predyktor-settlement.yml";
const API_VERSION = "2022-11-28";

export default {
  async scheduled(controller, env) {
    const scheduledAt = new Date(controller.scheduledTime).toISOString();
    if (!env.GITHUB_TOKEN) {
      console.warn(JSON.stringify({
        event: "settlement_dispatch_skipped",
        reason: "GITHUB_TOKEN secret is not configured",
        cron: controller.cron,
        scheduledAt
      }));
      return;
    }
    const endpoint = `https://api.github.com/repos/${OWNER}/${REPOSITORY}/actions/workflows/${WORKFLOW}/dispatches`;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Accept": "application/vnd.github+json",
        "Authorization": `Bearer ${env.GITHUB_TOKEN}`,
        "X-GitHub-Api-Version": API_VERSION,
        "User-Agent": "PREDYKTOR-Cloudflare-Scheduler"
      },
      body: JSON.stringify({ ref: "main" })
    });
    const responseBody = await response.text();
    if (response.status !== 200 && response.status !== 204) {
      throw new Error(`GitHub workflow_dispatch failed: HTTP ${response.status} ${responseBody.slice(0, 1200)}`);
    }
    let dispatch = {};
    if (responseBody) {
      try { dispatch = JSON.parse(responseBody); } catch { dispatch = {}; }
    }
    console.log(JSON.stringify({
      event: "settlement_workflow_dispatched",
      workflowRunId: dispatch.workflow_run_id ?? null,
      repository: `${OWNER}/${REPOSITORY}`,
      workflow: WORKFLOW,
      ref: "main",
      cron: controller.cron,
      scheduledAt
    }));
  },
  async fetch() {
    return new Response("PREDYKTOR settlement scheduler is deployed.", {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8" }
    });
  }
};