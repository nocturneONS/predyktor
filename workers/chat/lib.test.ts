import { describe, expect, it } from "vitest";
import { canJoin, cleanText, rateCheck, retained, badgeFor, parseBanHours, MAX_MESSAGES, RETENTION_MS } from "./lib";

const free = { uid: "u", nick: "sowa", role: "user", vip: false };
const vip = { ...free, vip: true };
const admin = { ...free, role: "admin" };

describe("chat rules", () => {
  it("lets only VIP and admin into the VIP channel", () => {
    expect(canJoin(free, "general")).toBe(true);
    expect(canJoin(free, "vip")).toBe(false);
    expect(canJoin(vip, "vip")).toBe(true);
    expect(canJoin(admin, "vip")).toBe(true);
  });
  it("limits messages to 50 characters and strips control characters", () => {
    expect(cleanText("  hej\n\n  sowy\u200b ")).toEqual({ ok: true, text: "hej sowy" });
    expect(cleanText("x".repeat(50)).ok).toBe(true);
    expect(cleanText("x".repeat(51))).toEqual({ ok: false, error: "too_long" });
    expect(cleanText("🦉".repeat(50)).ok).toBe(true);
    expect(cleanText("   ")).toEqual({ ok: false, error: "empty" });
    expect(cleanText(42)).toEqual({ ok: false, error: "empty" });
  });
  it("throttles fast and repeated messages", () => {
    expect(rateCheck(undefined, 1000, "a")).toBeNull();
    expect(rateCheck({ ts: 0, text: "a" }, 2000, "b")).toBe("too_fast");
    expect(rateCheck({ ts: 0, text: "Spam" }, 10_000, "spam")).toBe("duplicate");
    expect(rateCheck({ ts: 0, text: "spam" }, 61_000, "spam")).toBeNull();
  });
  it("keeps only the latest 50 messages from the last 24 hours", () => {
    const now = 10 * RETENTION_MS;
    const rows = Array.from({ length: 80 }, (_, i) => ({ id: i + 1, ts: now - (i < 10 ? RETENTION_MS + 1 : 1000) }));
    const kept = retained(rows, now);
    expect(kept).toHaveLength(MAX_MESSAGES);
    expect(kept[0].id).toBe(31);
    expect(retained([{ id: 1, ts: 0 }], now)).toHaveLength(0);
  });
  it("shows badges for admin and VIP only", () => {
    expect(badgeFor(admin)).toBe("admin");
    expect(badgeFor(vip)).toBe("vip");
    expect(badgeFor(free)).toBeNull();
  });
  it("accepts ban lengths of 1 to 8760 whole hours", () => {
    expect(parseBanHours(1)).toBe(1);
    expect(parseBanHours("24")).toBe(24);
    expect(parseBanHours(8760)).toBe(8760);
    for (const bad of [0, -1, 1.5, 8761, "x", null]) expect(parseBanHours(bad)).toBeNull();
  });
});
