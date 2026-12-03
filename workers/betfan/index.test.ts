import { describe, expect, it } from "vitest";
import {
  collectEvents, eventStart, isDoubles, isLive, normalizeName, participants, warsawDate,
} from "./index";

describe("BETFAN payload normalization", () => {
  it("normalizes diacritics and punctuation", () => {
    expect(normalizeName("Lukasz Żółć / O'Connell")).toBe("lukasz zo c o connell");
  });

  it("finds event records recursively and deduplicates by eventId", () => {
    const payload = { data: { sections: [{ eventId: 123, eventName: "A - B" }, { nested: [{ eventId: 123, eventName: "updated" }, { eventId: 456 }] }] } };
    expect(collectEvents(payload)).toEqual([{ eventId: 123, eventName: "updated" }, { eventId: 456 }]);
  });

  it("reads participants from objects and falls back to event name", () => {
    expect(participants({ participants: [{ participantName: "Player A" }, { name: "Player B" }] })).toEqual(["Player A", "Player B"]);
    expect(participants({ eventName: "Player A vs Player B" })).toEqual(["Player A", "Player B"]);
  });

  it("parses epoch seconds and milliseconds", () => {
    const seconds = eventStart({ eventStart: 1796292000 });
    const milliseconds = eventStart({ eventStart: 1796292000000 });
    expect(seconds).not.toBeNull();
    expect(milliseconds?.getTime()).toBe(seconds?.getTime());
  });

  it("formats Warsaw calendar dates", () => {
    expect(warsawDate(new Date("2026-12-03T23:30:00.000Z"))).toBe("2026-12-04");
  });

  it("filters doubles and recognizes live flags", () => {
    expect(isDoubles({ eventName: "Player A / Player B" })).toBe(true);
    expect(isDoubles({ participants: ["Player A", "Player B"] })).toBe(false);
    expect(isLive({ isLive: true })).toBe(true);
    expect(isLive({ status: "in_play" })).toBe(true);
    expect(isLive({ status: "prematch" })).toBe(false);
  });
});
