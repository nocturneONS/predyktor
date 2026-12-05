import { describe, expect, it } from "vitest";
import { initialSurnameKey, normalizePlayerIdentityName, resolveCanonicalPlayer, rotations } from "./player-identity";

describe("shared player identity name matching", () => {
  it("normalizes accents, punctuation and whitespace", () => {
    expect(normalizePlayerIdentityName("  Jiří   Lehečka ")).toBe("jiri lehecka");
    expect(normalizePlayerIdentityName("Falei A.")).toBe("falei a");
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
  });
});
