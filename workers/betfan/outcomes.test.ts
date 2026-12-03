import { describe, expect, it } from "vitest";
import { parseOutcomeRows } from "./outcomes";

describe("parseOutcomeRows", () => {
  it("reads array payloads", () => {
    expect(parseOutcomeRows({ data: [{ outcomeId: 12 }, null] })).toEqual([{ outcomeId: 12 }]);
  });

  it("reads nested outcomes and items arrays", () => {
    expect(parseOutcomeRows({ data: { outcomes: [{ outcomeId: 13 }] } })).toEqual([{ outcomeId: 13 }]);
    expect(parseOutcomeRows({ data: { items: [{ outcomeId: 14 }] } })).toEqual([{ outcomeId: 14 }]);
  });

  it("reads keyed outcome objects and ignores unrelated values", () => {
    expect(parseOutcomeRows({ data: { a: { outcomeId: 15 }, b: { label: "x" } } })).toEqual([{ outcomeId: 15 }]);
  });

  it("returns an empty list for an unknown response shape", () => {
    expect(parseOutcomeRows({ data: null })).toEqual([]);
  });
});
