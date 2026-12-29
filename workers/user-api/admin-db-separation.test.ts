import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ neon: vi.fn() }));

vi.mock("@neondatabase/serverless", () => ({ neon: mocks.neon }));

import userApi from "./index";

const userId = "00000000-0000-4000-8000-000000000001";
const origin = "https://staging.predyktor-admin-staging.pages.dev";
const profile = {
  auth_user_id: userId,
  email: "admin@example.invalid",
  display_name: "Staging Admin",
  role: "admin",
  status: "active",
};

function makeEnv(adminDatabaseUrl?: string) {
  return {
    NEON_DATABASE_URL: "postgres://staging-user-db",
    ...(adminDatabaseUrl ? { NEON_ADMIN_DATABASE_URL: adminDatabaseUrl } : {}),
    SUPABASE_URL: "https://staging-auth.example.invalid",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_staging_test",
    ALLOWED_ORIGINS: origin,
  DEPLOYMENT_ENV: "production",
  } as Parameters<typeof userApi.fetch>[1];
}

function makeRequest() {
  return new Request("https://staging-api.example/admin/tips", {
    method: "GET",
    headers: {
      Authorization: "Bearer staging-test-token",
      Origin: origin,
    },
  });
}

describe("User API admin database separation", () => {
  beforeEach(() => {
    mocks.neon.mockReset();
    mocks.neon.mockImplementation(() => async (strings: TemplateStringsArray) => {
      const query = strings.join(" ");
      if (query.includes("app_private.sync_user_profile")) return [profile];
      return [];
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      id: userId,
      email: profile.email,
      user_metadata: { full_name: profile.display_name },
    }), { status: 200, headers: { "content-type": "application/json" } })));
  });

  it("fails closed for admin routes when the dedicated admin DB URL is absent", async () => {
    const response = await userApi.fetch(makeRequest(), makeEnv());
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: "admin_database_not_configured",
    });
    expect(mocks.neon).toHaveBeenCalledTimes(1);
    expect(mocks.neon).toHaveBeenCalledWith("postgres://staging-user-db");
  });

  it("uses the ordinary user role for profile sync and the admin role for admin queries", async () => {
    const response = await userApi.fetch(makeRequest(), makeEnv("postgres://staging-admin-db"));
    expect(response.status).toBe(200);
    expect(mocks.neon).toHaveBeenNthCalledWith(1, "postgres://staging-user-db");
    expect(mocks.neon).toHaveBeenNthCalledWith(2, "postgres://staging-admin-db");
  });
});
