import { WorkflowEntrypoint } from "cloudflare:workers";
import type { WorkflowEvent, WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { runScheduledSync, type Env } from "./index";

export class EFortunaIngestWorkflow extends WorkflowEntrypoint<Env> {
  async run(_event: WorkflowEvent<unknown>, step: WorkflowStep): Promise<void> {
    const result = await step.do(
      "discover-fetch-markets-and-sync-efortuna",
      {
        retries: { limit: 3, delay: "1 minute", backoff: "exponential" },
        timeout: "30 minutes",
      },
      async () => {
        try {
          await runScheduledSync(this.env);
          return { completed_at: new Date().toISOString() };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          // The source client deliberately does not retry provider 403/429 responses.
          if (/HTTP (403|429)/i.test(message)) throw new NonRetryableError(message);
          throw error;
        }
      },
    );
    console.log(JSON.stringify({ event: "efortuna_workflow_completed", result }));
  }
}
