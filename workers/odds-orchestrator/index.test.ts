import { describe, expect, it } from "vitest";
import { isRunSlot, isWritesEnabled } from "./safety";

describe("odds orchestrator safety gate", () => {
  it("keeps writes disabled unless explicitly enabled", () => {
    expect(isWritesEnabled(undefined)).toBe(false);
    expect(isWritesEnabled("false")).toBe(false);
    expect(isWritesEnabled("TRUE")).toBe(false);
    expect(isWritesEnabled("true")).toBe(true);
  });
});

describe("wspólny harmonogram kursów", () => {
  it("uruchamia partię 12 razy na dobę, równo co 2 godziny", () => {
    const hours = Array.from({ length: 24 }, (_, h) => h).filter((h) => isRunSlot(h, 23));
    expect(hours).toHaveLength(12);
    expect(hours.every((h, i) => i === 0 || h - hours[i - 1] === 2)).toBe(true);
    expect(isRunSlot(1, 7)).toBe(false);
  });
});
