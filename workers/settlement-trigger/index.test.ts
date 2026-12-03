import { describe, expect, it } from "vitest";
import { selectTarget } from "./index";

describe("single-trigger Cloudflare scheduler", () => {
  it("dispatches settlement workflow at minute 15 UTC", () => {
    const scheduledTime = Date.UTC(2026, 11, 3, 10, 15, 0);
    expect(selectTarget(scheduledTime)?.workflow).toBe("predyktor-settlement.yml");
  });

  it("dispatches Pages refresh at minute 30 UTC", () => {
    const scheduledTime = Date.UTC(2026, 11, 3, 10, 30, 0);
    expect(selectTarget(scheduledTime)?.workflow).toBe("pages-refresh.yml");
  });

  it.each([1, 5, 9, 13, 17, 21])("dispatches downstream postprocess at %s:10 UTC", (hour) => {
    const scheduledTime = Date.UTC(2026, 11, 3, hour, 10, 0);
    expect(selectTarget(scheduledTime)?.workflow).toBe("predyktor-postprocess.yml");
  });

  it("does not dispatch postprocess at :10 in non-cycle hours", () => {
    const scheduledTime = Date.UTC(2026, 11, 3, 2, 10, 0);
    expect(selectTarget(scheduledTime)).toBeNull();
  });

  it("does not dispatch on other minutes", () => {
    const scheduledTime = Date.UTC(2026, 11, 3, 10, 45, 0);
    expect(selectTarget(scheduledTime)).toBeNull();
  });
});
