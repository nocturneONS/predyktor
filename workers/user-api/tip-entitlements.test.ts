import { describe, expect, it } from "vitest";
import {
  canAccessTip,
  dailyTipLimit,
  resolveTipEntitlements,
} from "./tip-entitlements";

describe("PREDYKTOR tip entitlements", () => {
  const now = new Date("2026-12-15T12:00:00.000Z");

  it("gives Free everything except PREMIUM tips (decision 21.12.2026)", () => {
    const entitlements = resolveTipEntitlements({ role: "user" }, now);
    expect(dailyTipLimit(entitlements, "standard")).toBeNull();
    expect(dailyTipLimit(entitlements, "value")).toBeNull();
    expect(dailyTipLimit(entitlements, "dropping_odds")).toBeNull();
    expect(dailyTipLimit(entitlements, "strategic_value")).toBe(0);
    expect(entitlements.canViewStatistics).toBe(true);
    expect(canAccessTip(entitlements, "premium")).toBe(false);
    expect(canAccessTip(entitlements, "free")).toBe(true);
    expect(entitlements.canViewAiAnalysis).toBe(false);
  });

  it("gives Premium unlimited access to agreed categories", () => {
    const entitlements = resolveTipEntitlements({ role: "premium" }, now);
    expect(dailyTipLimit(entitlements, "standard")).toBeNull();
    expect(dailyTipLimit(entitlements, "value")).toBeNull();
    expect(dailyTipLimit(entitlements, "dropping_odds")).toBeNull();
    expect(entitlements.canViewStatistics).toBe(true);
    expect(entitlements.canViewAiAnalysis).toBe(false);
    expect(dailyTipLimit(entitlements, "strategic_value")).toBe(0);
    expect(canAccessTip(entitlements, "premium")).toBe(true);
  });

  it("expires explicit Premium entitlements", () => {
    const entitlements = resolveTipEntitlements({
      role: "user",
      plan: "premium",
      validUntil: "2026-12-15T11:59:59.000Z",
    }, now);
    expect(entitlements.plan).toBe("free");
    expect(canAccessTip(entitlements, "premium")).toBe(false);
  });

  it("does not grant strategic value before the product rule is approved", () => {
    const free = resolveTipEntitlements({ role: "user" }, now);
    const premium = resolveTipEntitlements({ role: "premium" }, now);
    expect(free.canViewStrategicValue).toBe(false);
    expect(premium.canViewStrategicValue).toBe(false);
  });

  it("allows Free access only to free-tier tips", () => {
    const entitlements = resolveTipEntitlements({ role: "user" }, now);
    expect(canAccessTip(entitlements, "free")).toBe(true);
    expect(canAccessTip(entitlements, "premium")).toBe(false);
  });
});
