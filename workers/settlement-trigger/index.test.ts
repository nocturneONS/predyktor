import { describe, expect, it } from "vitest";
import { selectTarget } from "./index";

describe("settlement cron consolidation", () => {
  it("dispatches settlement workflow at minute 15 UTC", () => {
    const scheduledTime = Date.UTC(2026, 11, 3, 10, 15, 0);
    expect(selectTarget(scheduledTime)?.workflow).toBe("predyktor-settlement.yml");
  });

  it("dispatches Pages refresh at minute 30 UTC", () => {
    const scheduledTime = Date.UTC(2026, 11, 3, 10, 30, 0);
    expect(selectTarget(scheduledTime)?.workflow).toBe("pages-refresh.yml");
  });

  it("does not dispatch on other minutes", () => {
    const scheduledTime = Date.UTC(2026, 11, 3, 10, 45, 0);
    expect(selectTarget(scheduledTime)).toBeNull();
  });
});
