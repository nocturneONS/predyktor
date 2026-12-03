import { WorkflowEntrypoint } from "cloudflare:workers";
import type { WorkflowEvent, WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { run, type Env } from "./index";

export class BetfanIngestWorkflow extends WorkflowEntrypoint<Env> {
  async run(_event: WorkflowEvent<unknown>, step: WorkflowStep): Promise<void> {
    const result = await step.do(
      "discover-map-and-persist-betfan-markets",
      {
        retries: { limit: 3, delay: "1 minute", backoff: "exponential" },
        timeout: "30 minutes",
      },
      async () => {
        try {
          return await run(this.env, true);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          // Keep the provider's explicit no-retry policy for blocks/rate limits.
          if (/HTTP (403|429)/i.test(message)) throw new NonRetryableError(message);
          throw error;
        }
      },
    );
    console.log(JSON.stringify({ event: "betfan_workflow_completed", result }));
  }
}
