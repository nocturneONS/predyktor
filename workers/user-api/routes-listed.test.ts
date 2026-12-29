import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Adres obsłużony w kodzie, a nieobecny na liście dozwolonych, oddaje 404 (tak było z /news/home, 29.12.2026).
describe("lista dozwolonych adresów", () => {
  it("ma każdy adres /news/…, który kod obsługuje", () => {
    const src = readFileSync(new URL("./index.ts", import.meta.url), "utf8"), allowed = src.split("\n").find((l) => l.includes('if (!["/me", "/settings"'))!;
    const used = [...src.matchAll(/url\.pathname === "(\/news[^"]*)"/g)].map((m) => m[1]!);
    expect(used).toContain("/news/home"); for (const path of new Set(used)) expect(allowed, path).toContain(`"${path}"`);
  });
});
