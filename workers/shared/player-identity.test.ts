import { describe, expect, it } from "vitest";
import type { Client } from "pg";
import { resolveCanonicalPlayer } from "./player-identity";

function fakeClient(handler: (sql: string, values: unknown[]) => unknown[]) {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const client = {
    calls,
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      return { rows: handler(sql, values), rowCount: 1 };
    },
  };
  return client as unknown as Client & { calls: typeof calls };
}

describe("shared canonical player resolver", () => {
  it("resolves surname plus initial to the full canonical player before trusting a provisional alias", async () => {
    const client = fakeClient((sql) => {
      if (sql.includes("SELECT player_id FROM tennis_player_provider_ids")) return [];
      if (sql.includes("SELECT id FROM tennis_players") && sql.includes("split_part")) {
        return [{ id: "aliona-canonical" }];
      }
      return [];
    });
    const id = await resolveCanonicalPlayer(client, {
      name: "Falei A.", provider: "efortuna", providerPlayerId: "ufo:plyr:0x-00ht8",
    });
    expect(id).toBe("aliona-canonical");
    expect(client.calls.some(c => c.sql.includes("INSERT INTO tennis_player_aliases") &&
      c.values[0] === "aliona-canonical" && c.values[1] === "Falei A.")).toBe(true);
    expect(client.calls.some(c => c.sql.includes("INSERT INTO tennis_players"))).toBe(false);
  });

  it("uses a unique reversed full-name alias when the provider-order alias is ambiguous", async () => {
    const client = fakeClient((sql, values) => {
      if (sql.includes("SELECT player_id FROM tennis_player_provider_ids")) return [];
      if (sql.includes("SELECT DISTINCT player_id FROM tennis_player_aliases")) {
        if (values[0] === "zhang shuai") return [{ player_id: "efortuna-provisional" }, { player_id: "sts-provisional" }];
        if (values[0] === "shuai zhang") return [{ player_id: "shuai-zhang-canonical" }];
      }
      return [];
    });
    const id = await resolveCanonicalPlayer(client, {
      name: "Zhang Shuai", provider: "sts",
    });
    expect(id).toBe("shuai-zhang-canonical");
    expect(client.calls.some(c => c.sql.includes("INSERT INTO tennis_players"))).toBe(false);
  });

  it("prioritizes an already registered provider player ID", async () => {
    const client = fakeClient((sql) => {
      if (sql.includes("SELECT player_id FROM tennis_player_provider_ids")) return [{ player_id: "provider-linked" }];
      return [];
    });
    const id = await resolveCanonicalPlayer(client, {
      name: "Falei A.", provider: "efortuna", providerPlayerId: "known-provider-id",
    });
    expect(id).toBe("provider-linked");
    expect(client.calls.some(c => c.sql.includes("INSERT INTO tennis_players"))).toBe(false);
  });
});
