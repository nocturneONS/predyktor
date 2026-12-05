import { describe, expect, it } from "vitest";
import { initialSurnameKey, normalizePlayerIdentityName, resolveCanonicalPlayer, rotations } from "./player-identity";

describe("shared player identity name matching", () => {
  it("normalizes accents, punctuation and whitespace", () => {
    expect(normalizePlayerIdentityName("  Jiří   Lehečka ")).toBe("jiri lehecka");
    expect(normalizePlayerIdentityName("Falei A.")).toBe("falei a");
    expect(normalizePlayerIdentityName("Đoković")).toBe("djokovic");
    expect(normalizePlayerIdentityName("Łukasz Kubot")).toBe("lukasz kubot");
    expect(normalizePlayerIdentityName("Jørgen")).toBe("jorgen");
  });

  it("recognizes surname plus initial in either provider order", () => {
    expect(initialSurnameKey(normalizePlayerIdentityName("Falei A."))).toEqual({ initial: "a", surname: "falei" });
    expect(initialSurnameKey(normalizePlayerIdentityName("Oz I."))).toEqual({ initial: "i", surname: "oz" });
    expect(initialSurnameKey(normalizePlayerIdentityName("Coco Gauff"))).toBeNull();
  });

  it("generates alternate full-name orders without duplicates", () => {
    expect(rotations(normalizePlayerIdentityName("Zhang Shuai"))).toEqual(["zhang shuai", "shuai zhang"]);
  });
});


describe("strict canonical player resolution", () => {
  it("refuses to create an unknown provider player when createIfMissing is false", async () => {
    const calls: string[] = [];
    const client = {
      query: async (sql: string) => {
        calls.push(sql);
        return { rows: [], rowCount: 0 };
      },
    } as any;

    await expect(resolveCanonicalPlayer(client, {
      name: "Unknown Betclic Player",
      provider: "betclic",
      createIfMissing: false,
    })).rejects.toThrow(/Refusing to create a provisional betclic player identity/);

    expect(calls.some(sql => sql.includes("INSERT INTO tennis_players"))).toBe(false);
    expect(calls.some(sql => sql.includes("INSERT INTO tennis_player_aliases"))).toBe(false);
    expect(calls.some(sql => sql.includes("INSERT INTO tennis_player_identity_review"))).toBe(true);
  });

  it("persists ambiguous canonical candidates for manual review before refusing the match", async () => {
    const reviewInsert: unknown[][] = [];
    const client = {
      query: async (sql: string, values: unknown[] = []) => {
        if (sql.includes("SELECT DISTINCT a.player_id")) {
          return { rows: [
            { player_id: "4190dcef-0b1f-4fb8-beab-e7475ad8e65a" },
            { player_id: "8e4e5efb-2319-4353-8e0f-a6351f631152" },
          ], rowCount: 2 };
        }
        if (sql.includes("INSERT INTO tennis_player_identity_review")) reviewInsert.push(values);
        return { rows: [], rowCount: 0 };
      },
    } as any;

    await expect(resolveCanonicalPlayer(client, {
      name: "Yan Cheng Chen",
      provider: "betfan",
      createIfMissing: false,
      sourceContext: { betfan_event_id: "43920334" },
    })).rejects.toThrow(/ambiguous canonical player match/);

    expect(reviewInsert).toHaveLength(1);
    expect(JSON.parse(String(reviewInsert[0][4]))).toEqual([
      "4190dcef-0b1f-4fb8-beab-e7475ad8e65a",
      "8e4e5efb-2319-4353-8e0f-a6351f631152",
    ]);
    expect(JSON.parse(String(reviewInsert[0][5]))).toMatchObject({
      betfan_event_id: "43920334",
      reason: "ambiguous canonical player match",
    });
  });
});
