import { describe, expect, it } from "vitest";
import {
  collectEvents, eventPayloadWithoutMarkets, eventStart, isDoubles, isExcludedTournament, isLive, isWithinFutureHorizon, normalizeName, normalizeOdds, participants, shouldIncludeEventDate, shouldRecordOddsHistory, warsawDate,
} from "./index";
import { selectUniqueCanonicalEventId } from "./mapping";

describe("BETFAN payload normalization", () => {
  it("normalizes diacritics and punctuation", () => {
    expect(normalizeName("Lukasz Żółć / O'Connell")).toBe("lukasz zo c o connell");
  });

  it("converts odds below 1.01 or invalid values to null", () => {
    expect(normalizeOdds(1)).toBeNull();
    expect(normalizeOdds(1.0099)).toBeNull();
    expect(normalizeOdds(1.01)).toBe(1.01);
    expect(normalizeOdds("1.85")).toBe(1.85);
    expect(normalizeOdds("not-a-number")).toBeNull();
    expect(normalizeOdds(null)).toBeNull();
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

  it("keeps events with missing provider timestamps eligible for prediction matching", () => {
    const dates = new Set(["2026-12-03", "2026-12-04"]);
    expect(shouldIncludeEventDate(null, dates)).toBe(true);
    expect(shouldIncludeEventDate(new Date("2026-12-03T12:00:00Z"), dates)).toBe(true);
    expect(shouldIncludeEventDate(new Date("2026-12-05T12:00:00Z"), dates)).toBe(false);
  });

  it("includes only upcoming events within the seven-day horizon", () => {
    const now = Date.parse("2026-12-05T12:00:00Z");
    expect(isWithinFutureHorizon(new Date("2026-12-05T12:00:01Z"), now)).toBe(true);
    expect(isWithinFutureHorizon(new Date("2026-12-12T12:00:00Z"), now)).toBe(true);
    expect(isWithinFutureHorizon(new Date("2026-12-12T12:00:01Z"), now)).toBe(false);
    expect(isWithinFutureHorizon(new Date("2026-12-05T12:00:00Z"), now)).toBe(false);
    expect(isWithinFutureHorizon(null, now)).toBe(false);
  });

  it("formats Warsaw calendar dates", () => {
    expect(warsawDate(new Date("2026-12-03T23:30:00.000Z"))).toBe("2026-12-04");
  });

  it("excludes futures, UTR and exhibition tournaments", () => {
    expect(isExcludedTournament("ATP Futures M15")).toBe(true);
    expect(isExcludedTournament("WTA Exhibition")).toBe(true);
    expect(isExcludedTournament("UTR Pro Series")).toBe(true);
    expect(isExcludedTournament({ name: "ATP Futures M15" })).toBe(true);
    expect(isExcludedTournament("Australian Open")).toBe(false);
  });
  it("filters doubles and recognizes live flags", () => {
    expect(isDoubles({ eventName: "Player A / Player B" })).toBe(true);
    expect(isDoubles({ participants: ["Player A", "Player B"] })).toBe(false);
    expect(isLive({ isLive: true })).toBe(true);
    expect(isLive({ status: "in_play" })).toBe(true);
    expect(isLive({ status: "prematch" })).toBe(false);
  });
});

describe("BETFAN canonical event selection", () => {
  it("accepts exactly one canonical event candidate", () => {
    expect(selectUniqueCanonicalEventId([{ id: "canonical-1" }])).toBe("canonical-1");
  });

  it("rejects missing and ambiguous canonical event candidates", () => {
    expect(selectUniqueCanonicalEventId([])).toBeNull();
    expect(selectUniqueCanonicalEventId([{ id: "canonical-1" }, { id: "canonical-2" }])).toBeNull();
    expect(selectUniqueCanonicalEventId([{ id: "" }])).toBeNull();
  });
});


describe("BETFAN odds history idempotency", () => {
  it("records the first valid price and later price changes only", () => {
    expect(shouldRecordOddsHistory(null, 1.85)).toBe(true);
    expect(shouldRecordOddsHistory(1.85, 1.85)).toBe(false);
    expect(shouldRecordOddsHistory(1.85, 1.9)).toBe(true);
  });

  it("does not record missing, invalid or suspended prices", () => {
    expect(shouldRecordOddsHistory(null, null)).toBe(false);
    expect(shouldRecordOddsHistory(1.85, null)).toBe(false);
    expect(shouldRecordOddsHistory(1.85, 1)).toBe(false);
  });
});


describe("BETFAN raw event payload allowlist", () => {
  it("does not persist the unfiltered games array in the event snapshot", () => {
    const payload = eventPayloadWithoutMarkets({
      eventId: 123,
      eventName: "Player A - Player B",
      games: [{ gameName: "Unsupported market", outcomes: [{ outcomeName: "Yes" }] }],
    });
    expect(payload.eventId).toBe(123);
    expect(payload.games).toBeUndefined();
  });
});
