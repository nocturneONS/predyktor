import { describe, expect, it } from "vitest";
import { guestEvents, guestItems } from "./guest-preview";

const now = Date.parse("2026-12-24T12:00:00Z"), later = "2026-12-24T18:00:00Z", past = "2026-12-24T11:00:00Z";
const drop = (pct: number) => ({ best_drop: { drop_pct: pct } });

describe("guest preview", () => {
  it("keeps three tiles, not three matches, and sends only a count of the rest", () => {
    const events = [{ id: "started", event_start: past, drops: [drop(90)] }, { id: "a", event_start: later, drops: [drop(30), drop(8)] }, { id: "b", event_start: later, drops: [drop(25), drop(20), drop(9)] }];
    const out = guestEvents(events, "drops", (d) => d.best_drop.drop_pct, now);
    expect(out.events.map((e) => [e.id, e.drops.length])).toEqual([["a", 1], ["b", 2]]);
    expect(out.locked).toBe(2);
    expect(JSON.stringify(out)).not.toContain('"drop_pct":9');
  });
  it("skips started matches in differences", () => {
    const items = [past, later, later, later, later].map((event_start, i) => ({ i, event_start }));
    expect(guestItems(items, now)).toEqual({ items: items.slice(1, 4), locked: 1 });
    expect(guestItems(items.slice(0, 2), now).locked).toBe(0);
  });
});
