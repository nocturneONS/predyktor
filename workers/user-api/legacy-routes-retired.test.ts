import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ neon: vi.fn() }));
vi.mock("@neondatabase/serverless", () => ({ neon: mocks.neon }));

import userApi from "./index";

const origin = "https://staging.predyktor-admin-staging.pages.dev";
const env = {
  NEON_DATABASE_URL: "postgres://user-api-test",
  SUPABASE_URL: "https://staging-auth.example.invalid",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_staging_test",
  ALLOWED_ORIGINS: origin,
} as Parameters<typeof userApi.fetch>[1];

const retiredRoutes: Array<[string, string]> = [
  ["/favorites", "GET"],
  ["/favorites", "POST"],
  ["/favorites", "DELETE"],
  ["/saved-predictions", "GET"],
  ["/saved-predictions", "POST"],
  ["/saved-predictions", "DELETE"],
  ["/coupons", "GET"],
  ["/coupons", "POST"],
  ["/stats", "GET"],
  ["/leaderboard", "GET"],
];

describe("retired legacy user features", () => {
  beforeEach(() => {
    mocks.neon.mockReset();
  });

  it.each(retiredRoutes)("returns 404 for retired %s %s route without database access", async (path, method) => {
    const response = await userApi.fetch(new Request(`https://user-api.example${path}`, {
      method,
      headers: {
        Origin: origin,
        ...(method === "GET" ? {} : { "content-type": "application/json" }),
      },
      ...(method === "GET" ? {} : { body: "{}" }),
    }), env);

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({ error: "not_found" });
    expect(mocks.neon).not.toHaveBeenCalled();
  });
});
