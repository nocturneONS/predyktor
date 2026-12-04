import { describe, expect, it } from "vitest";
import { isWritesEnabled } from "./safety";

describe("odds orchestrator safety gate", () => {
  it("keeps writes disabled unless explicitly enabled", () => {
    expect(isWritesEnabled(undefined)).toBe(false);
    expect(isWritesEnabled("false")).toBe(false);
    expect(isWritesEnabled("TRUE")).toBe(false);
    expect(isWritesEnabled("true")).toBe(true);
  });
});
