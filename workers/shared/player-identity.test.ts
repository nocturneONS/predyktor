import { describe, expect, it } from "vitest";
import { initialSurnameKey, normalizePlayerIdentityName, rotations } from "./player-identity";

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
