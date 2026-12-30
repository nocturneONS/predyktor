import { describe, expect, it } from "vitest";
import { blockedReason, isChannel, canJoin, canModerate, cleanText, rateCheck, retained, badgeFor, parseBanHours, MAX_MESSAGES } from "./lib";

const free = { uid: "u", nick: "sowa", role: "user", vip: false };
const vip = { ...free, vip: true };
const admin = { ...free, role: "admin" };

describe("chat rules", () => {
  it("kanał VIP usunięty (28.12.2026), ogólny i językowe dla każdego", () => {
    expect(canJoin(free, "general")).toBe(true);
    expect(isChannel("vip")).toBe(false);
    for (const c of ["lang-pl", "lang-it"]) { expect(isChannel(c)).toBe(true); expect(canJoin(free, c as never)).toBe(true); }
    expect(isChannel("lang-xx")).toBe(false); expect(isChannel("lang-en")).toBe(false);
    expect(canJoin(vip, "vip" as any)).toBe(false);
    expect(canJoin(admin, "vip" as any)).toBe(false);
  });
  it("limits messages to 100 characters and strips control characters", () => {
    expect(cleanText("  hej\n\n  sowy\u200b ")).toEqual({ ok: true, text: "hej sowy" });
    expect(cleanText("x".repeat(100)).ok).toBe(true);
    expect(cleanText("x".repeat(101))).toEqual({ ok: false, error: "too_long" });
    expect(cleanText("🦉".repeat(100)).ok).toBe(true);
    expect(cleanText("   ")).toEqual({ ok: false, error: "empty" });
    expect(cleanText(42)).toEqual({ ok: false, error: "empty" });
  });
  it("throttles fast and repeated messages", () => {
    expect(rateCheck(undefined, 1000, "a")).toBeNull();
    expect(rateCheck({ ts: 0, text: "a" }, 2000, "b")).toBe("too_fast");
    expect(rateCheck({ ts: 0, text: "Spam" }, 10_000, "spam")).toBe("duplicate");
    expect(rateCheck({ ts: 0, text: "spam" }, 61_000, "spam")).toBeNull();
  });
  it("keeps only the latest 20 messages, with no time limit", () => {
    const rows = Array.from({ length: 21 }, (_, i) => ({ id: i + 1 }));
    const kept = retained(rows);
    expect(kept).toHaveLength(MAX_MESSAGES);
    expect(MAX_MESSAGES).toBe(20);
    expect(kept[0].id).toBe(2);
    expect(retained([{ id: 1 }])).toHaveLength(1);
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

describe("blokada linków i kodu", () => {
  it("blokuje linki", () => {
    for (const x of ["https://x.com", "hxxp://evil", "wejdź na www.bet.pl", "bonus365.com", "typy . pl", "sklep(dot)com", "kanał t.me/abc", "discord.gg/xyz", "pisz: jan@mail.pl", "ｗｗｗ．evil．com", "javascript:alert(1)"]) {
      expect([x, blockedReason(x)]).toEqual([x, "link_blocked"]);
    }
  });
  it("blokuje formuły, kod i SQL", () => {
    for (const x of ["=HYPERLINK(1)", "@SUM(A1)", "+SUMA(A1)", "<script>", "{{7*7}}", "a`b", "' OR 1=1 --", "1; DROP TABLE messages", "UNION SELECT nick FROM messages", "[klik](abc)", "concat(a,b)"]) {
      expect([x, blockedReason(x)]).toEqual([x, "code_blocked"]);
    }
  });
  it("przepuszcza zwykłe wiadomości", () => {
    for (const x of ["E.Alexandrova dziś pewniak?", "kurs 1.85 na Garland", "+2.5 gema dla niej", "-1.5 seta?", "6-4 6-3 w Rzymie", "np. Hard to jej nawierzchnia", "🔥🎾 lecimy", "Wynik 2:1, gratki!", "ok, a co z Clay (Roland Garros)?"]) {
      expect([x, blockedReason(x)]).toEqual([x, null]);
    }
    expect(cleanText("https://x.com")).toEqual({ ok: false, error: "link_blocked" });
  });
});

describe("rola Moderator (22.12.2026)", () => {
  const mod = { uid: "m", nick: "Mod1", role: "user", vip: false, mod: true };
  const plain = { uid: "u", nick: "U1", role: "user", vip: true };
  it("kanał Mod tylko dla Moderatora i admina", () => {
    expect(canJoin(mod, "mod")).toBe(true);
    expect(canJoin({ ...plain }, "mod")).toBe(false);
    expect(canJoin({ uid: "a", nick: "A", role: "admin", vip: false }, "mod")).toBe(true);
  });
  it("moderuje admin i Moderator, plakietka mod przed VIP", () => {
    expect(canModerate(mod)).toBe(true);
    expect(canModerate(plain)).toBe(false);
    expect(badgeFor({ ...mod, vip: true })).toBe("mod");
    expect(badgeFor({ uid: "a", nick: "A", role: "admin", vip: false, mod: true })).toBe("admin");
  });
});
