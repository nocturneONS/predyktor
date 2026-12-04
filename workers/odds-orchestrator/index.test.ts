import { describe, expect, it } from "vitest";
import { countDiscovered } from "./index";

describe("countDiscovered", () => {
  it("counts BETFAN event references", () => {
    expect(countDiscovered("betfan", { events: [{ event_id: 1 }, { event_id: 2 }] })).toBe(2);
  });

  it("counts eFortuna fixtures", () => {
    expect(countDiscovered("efortuna", { fixtures_discovered: 7, fixtures: [] })).toBe(7);
  });

  it("falls back to the eFortuna fixtures array", () => {
    expect(countDiscovered("efortuna", { fixtures: [{ id: "a" }] })).toBe(1);
  });

  it("counts LVBet fixtures", () => {
    expect(countDiscovered("lvbet", { fixtures: [{ match_id: "a" }, { match_id: "b" }] })).toBe(2);
  });

  it("returns null for malformed discovery payloads", () => {
    expect(countDiscovered("betfan", { events: "not-an-array" })).toBeNull();
    expect(countDiscovered("efortuna", {})).toBeNull();
    expect(countDiscovered("lvbet", {})).toBeNull();
  });
});
