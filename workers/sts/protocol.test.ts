import { describe, expect, it } from "vitest";
import { buildIndexSubscription, buildStsHandshakeHeaders, summarizeFrame } from "./protocol";

describe("STS read-only probe protocol", () => {
  it("builds the observed i_pl subscription", () => {
    expect(JSON.parse(buildIndexSubscription())).toEqual({
      t: 1,
      u: [{ s: "i_pl", n: 0 }],
    });
  });

  it("matches the non-runtime-managed headers observed in Chrome", () => {
    expect(buildStsHandshakeHeaders("Chrome UA")).toEqual({
      Upgrade: "websocket",
      Origin: "https://www.sts.pl",
      Pragma: "no-cache",
      "Sec-GPC": "1",
      "User-Agent": "Chrome UA",
    });
  });

  it("summarizes JSON frames without expanding the full payload", () => {
    const summary = summarizeFrame(JSON.stringify({
      B: { S: { "3": { C: { tennis: {} } } } },
      P: { "123": { m: {} } },
      Y: {},
    }), 1);

    expect(summary.json).toBe(true);
    expect(summary.top_level_keys).toEqual(["B", "P", "Y"]);
    expect(summary.nested_keys.B).toEqual(["S"]);
    expect(summary.nested_keys.P).toEqual(["123"]);
    expect(summary.bytes).toBeGreaterThan(0);
  });

  it("handles non-JSON frames", () => {
    const summary = summarizeFrame("not-json", 2);
    expect(summary.json).toBe(false);
    expect(summary.top_level_keys).toEqual([]);
    expect(summary.sample).toBe("not-json");
  });
});
