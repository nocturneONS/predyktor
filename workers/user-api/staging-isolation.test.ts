import { describe, expect, it } from "vitest";
import worker from "./index";

const origin = "https://staging.predyktor-admin-staging.pages.dev";
const env = {
  ALLOWED_ORIGINS: origin,
  STAGING_DATABASE_ISOLATED: "false",
} as Parameters<typeof worker.fetch>[1];

describe("staging database isolation guard", () => {
  it("keeps health checks available while blocking database-backed routes", async () => {
    const health = await worker.fetch(new Request("https://staging-api.example/health"), env);
    expect(health.status).toBe(200);

    const profile = await worker.fetch(new Request("https://staging-api.example/me", {
      headers: { Origin: origin },
    }), env);
    expect(profile.status).toBe(503);
    await expect(profile.json()).resolves.toMatchObject({
      error: "staging_database_isolation_pending",
    });
  });
});
