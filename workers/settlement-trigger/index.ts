// One account-level Cron Trigger dispatches settlement, Pages and periodic postprocess jobs.
const API_VERSION = "2022-11-28";

const TARGETS = {
  settlement: { owner: "nocturneONS", repository: "predyktor", workflow: "predyktor-settlement.yml", minute: 15 },
  pages: { owner: "nocturneONS", repository: "predyktor-www", workflow: "pages-refresh.yml", minute: 30 },
  postprocess: { owner: "nocturneONS", repository: "predyktor", workflow: "predyktor-postprocess.yml", minute: 10 },
} as const;

export function selectTarget(scheduledTime: number) {
  const date = new Date(scheduledTime);
  const minute = date.getUTCMinutes();
  const hour = date.getUTCHours();
  if (minute === 10) return hour % 4 === 1 ? TARGETS.postprocess : null;
  if (minute === 15) return TARGETS.settlement;
  if (minute === 30) return TARGETS.pages;
  return null;
}

export default {
  async scheduled(controller: ScheduledController, env: { GITHUB_TOKEN?: string }): Promise<void> {
    const scheduledAt = new Date(controller.scheduledTime).toISOString();
    const target = selectTarget(controller.scheduledTime);
    if (!target) {
      console.log(JSON.stringify({
        event: "scheduler_noop",
        cron: controller.cron,
        scheduledAt,
        minute: new Date(controller.scheduledTime).getUTCMinutes(),
        hour: new Date(controller.scheduledTime).getUTCHours(),
      }));
      return;
    }
    if (!env.GITHUB_TOKEN) throw new Error("GITHUB_TOKEN secret is not configured");

    const endpoint = `https://api.github.com/repos/${target.owner}/${target.repository}/actions/workflows/${target.workflow}/dispatches`;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        "X-GitHub-Api-Version": API_VERSION,
        "User-Agent": "PREDYKTOR-Cloudflare-Scheduler",
      },
      body: JSON.stringify({ ref: "main" }),
    });
    const responseBody = await response.text();
    if (response.status !== 200 && response.status !== 204) {
      throw new Error(`GitHub workflow_dispatch failed: HTTP ${response.status} ${responseBody.slice(0, 1200)}`);
    }
    console.log(JSON.stringify({
      event: "workflow_dispatched",
      repository: `${target.owner}/${target.repository}`,
      workflow: target.workflow,
      ref: "main",
      cron: controller.cron,
      minute: target.minute,
      scheduledAt,
    }));
  },

  async fetch(): Promise<Response> {
    return new Response("PREDYKTOR Cloudflare scheduler is deployed.", {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  },
};
