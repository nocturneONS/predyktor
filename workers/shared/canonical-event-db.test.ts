import { describe, expect, it } from "vitest";
import { extractSharedExternalEventIds, participantNameMatches, reopenChangedProviderEventReview, resolveCanonicalEventByExternalId, resolveCanonicalEventByParticipantNames, resolveOrCreateCanonicalEvent } from "./canonical-event-db";

const base = {
  provider: "betclic",
  providerEventId: "fixture-1",
  playerIds: ["player-a", "player-b"] as [string | null, string | null],
  scheduledAt: new Date("2026-12-06T10:00:00.000Z"),
  tournamentName: "ATP Challenger Soma Bay",
  competitionLabel: "ATP Challenger",
};

function mockClient(handler: (sql: string, values?: unknown[]) => any) {
  const calls: Array<{ sql: string; values?: unknown[] }> = [];
  return {
    calls,
    client: {
      query: async (sql: string, values?: unknown[]) => {
        calls.push({ sql, values });
        if (sql.includes("pg_advisory_xact_lock")) return { rows: [], rowCount: 1 };
        if (sql.startsWith("UPDATE tennis_events SET scheduled_at=GREATEST")) return { rows: [], rowCount: 1 };
        if (sql.includes("INSERT INTO admin_event_match_reviews")) return { rows: [], rowCount: 1 };
        if (sql.includes("UPDATE admin_event_match_reviews")) return { rows: [], rowCount: 1 };
        return handler(sql, values);
      },
    } as any,
  };
}

const candidate = {
  id: "event-1",
  player_a_id: "player-a",
  player_b_id: "player-c",
  scheduled_at: new Date("2026-12-06T10:01:00.000Z"),
  tournament_name: "Soma Bay Challenger",
  competition_label: "ATP Challenger",
  player_a_name: "Known Player",
  player_b_name: "Opponent Name",
};

describe("canonical event database resolver", () => {
  it("resolves abbreviated surname-first participants by Warsaw date and both full-word phrases regardless of clock time", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("mapping_method='admin_manual_identity_review'")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM tennis_events e") && sql.includes("JOIN tennis_players pa")) {
        return { rows: [{
          id: "event-carboni-sahtali",
          player_a_id: "carboni-id",
          player_b_id: "sahtali-id",
          scheduled_at: new Date("2026-12-07T10:00:00.000Z"),
          tournament_name: "Monastir 3 Challenger Kwalifikacje",
          competition_label: "CHALLENGER",
          player_a_name: "Lorenzo Carboni",
          player_b_name: "Toufik Sahtali",
        }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });
    const result = await resolveCanonicalEventByParticipantNames(client, {
      provider: "efortuna", providerEventId: "ufo:mtch:test",
      participantNames: ["Carboni L.", "Sahtali T."],
      scheduledAt: new Date("2026-12-07T13:30:00.000Z"),
      tournamentName: "m-atp-chall-monastir-singiel",
      competitionLabel: "atp-challenger",
    });
    const candidateQuery = calls.find(({ sql }) => sql.includes("FROM tennis_events e") && sql.includes("JOIN tennis_players pa"))?.sql ?? "";
    expect(candidateQuery).toContain("(e.scheduled_at AT TIME ZONE 'Europe/Warsaw')::date");
    expect(candidateQuery).toContain("($1::timestamptz AT TIME ZONE 'Europe/Warsaw')::date");
    expect(candidateQuery).not.toContain("interval '4 hours'");
    expect(candidateQuery).not.toContain("scheduled_at BETWEEN");
    expect(result).toEqual({
      eventId: "event-carboni-sahtali",
      playerIds: ["carboni-id", "sahtali-id"],
      method: "two_player_names_context",
    });
  });

  it("extracts shared event IDs from all confirmed provider payload shapes", () => {
    expect(extractSharedExternalEventIds({
      sportradarIds: [77762700, "77762701"],
      raw: { betradar_id: "77762702" },
      event: { remoteId: 77762703 },
      sid: 77762704,
      id: "provider-local-id",
    })).toEqual(expect.arrayContaining(["77762700", "77762701", "77762702", "77762703", "77762704"]));
    expect(extractSharedExternalEventIds({
      sportradarIds: [77762700, "77762701"],
      raw: { betradar_id: "77762702" },
      event: { remoteId: 77762703 },
      sid: 77762704,
    })).toHaveLength(5);
  });

  it("uses a shared Sportradar ID as the primary key without requiring matching names, date or tournament", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids p") && sql.includes("JOIN tennis_events e")) {
        return { rows: [{
          id: "nextgen-event",
          player_a_id: "landaluce-id",
          player_b_id: "blanch-id",
          has_sts_mapping: true,
          matching_providers: ["sts", "superbet"],
        }], rowCount: 1 };
      }
      if (sql.includes("WHERE ep.provider=$1 AND ep.provider_event_id=$2")) return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 0 };
    });
    const result = await resolveCanonicalEventByParticipantNames(client, {
      provider: "efortuna",
      providerEventId: "ufo:mtch:nextgen-test",
      participantNames: ["Completely Different Name A", "Completely Different Name B"],
      scheduledAt: new Date("2026-12-20T08:00:00.000Z"),
      tournamentName: "unrelated-tournament-slug",
      competitionLabel: "different-category",
      sourcePayload: { sportradarIds: ["77762700"] },
    });
    expect(result).toEqual({
      eventId: "nextgen-event",
      playerIds: ["landaluce-id", "blanch-id"],
      method: "external_event_id",
    });
    expect(calls.some(({ sql }) => sql.includes("FROM tennis_events e") && sql.includes("JOIN tennis_players pa"))).toBe(false);
  });

  it("queues duplicate canonical rows when one shared ID maps to a unique STS-seeded event", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids p") && sql.includes("JOIN tennis_events e")) {
        return { rows: [
          { id: "superbet-duplicate", player_a_id: "other-a", player_b_id: "other-b", has_sts_mapping: false },
          { id: "efortuna-duplicate", player_a_id: "third-a", player_b_id: "third-b", has_sts_mapping: false },
          { id: "sts-canonical", player_a_id: "player-a", player_b_id: "player-b", has_sts_mapping: true },
        ], rowCount: 3 };
      }
      return { rows: [], rowCount: 0 };
    });
    const result = await resolveCanonicalEventByParticipantNames(client, {
      provider: "efortuna",
      providerEventId: "ufo:mtch:split-id",
      participantNames: ["Name A", "Name B"],
      scheduledAt: new Date("2026-12-20T08:00:00.000Z"),
      tournamentName: "unrelated",
      competitionLabel: null,
      sourcePayload: { sportradarIds: ["77533846"] },
    });
    expect(result).toBeNull();
    const review = calls.find(({ sql }) => sql.includes("INSERT INTO admin_event_match_reviews"));
    expect(review).toBeDefined();
    expect(JSON.parse(String(review?.values?.[2])).reason).toBe("shared_external_id_duplicate_canonical_event");
    expect(JSON.parse(String(review?.values?.[3])).slice(0, 3)).toEqual([
      "sts-canonical", "superbet-duplicate", "efortuna-duplicate",
    ]);
  });

  it("queues a shared ID collision when no unique STS-seeded canonical event exists", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids p") && sql.includes("JOIN tennis_events e")) {
        return { rows: [
          { id: "event-1", player_a_id: "player-a", player_b_id: "player-b", has_sts_mapping: false },
          { id: "event-2", player_a_id: "player-c", player_b_id: "player-d", has_sts_mapping: false },
        ], rowCount: 2 };
      }
      return { rows: [], rowCount: 0 };
    });
    const result = await resolveCanonicalEventByParticipantNames(client, {
      provider: "efortuna",
      providerEventId: "ufo:mtch:ambiguous-shared-id",
      participantNames: ["Player A", "Player B"],
      scheduledAt: new Date("2026-12-20T08:00:00.000Z"),
      tournamentName: "unrelated",
      competitionLabel: null,
      sourcePayload: { sportradarIds: ["77533846"] },
    });
    expect(result).toBeNull();
    const review = calls.find(({ sql }) => sql.includes("INSERT INTO admin_event_match_reviews"));
    expect(review).toBeDefined();
    expect(JSON.parse(String(review?.values?.[2])).reason).toBe("shared_external_event_id_collision");
  });

  it("explains when a shared Sportradar ID has no event mapping at another provider", async () => {
    const {client,calls}=mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids p") && sql.includes("JOIN tennis_events e")) {
        return {rows:[],rowCount:0};
      }
      if (sql.includes("FROM tennis_events e") && sql.includes("JOIN tennis_players pa")) {
        return {rows:[],rowCount:0};
      }
      return {rows:[],rowCount:0};
    });
    const result=await resolveCanonicalEventByParticipantNames(client,{
      provider:"efortuna",
      providerEventId:"ufo:mtch:unmatched-shared-id",
      participantNames:["Lene E.","Timofeeva M."],
      scheduledAt:new Date("2026-12-14T10:10:00.000Z"),
      tournamentName:"Limoges",
      competitionLabel:"WTA_125",
      sourcePayload:{sportradarIds:["77760478"]},
    });
    expect(result).toBeNull();
    const review=calls.find(({sql})=>sql.includes("INSERT INTO admin_event_match_reviews"));
    expect(review).toBeDefined();
    expect(JSON.parse(String(review?.values?.[2])).reason).toBe("shared_external_id_not_found_in_other_providers");
  });

  it("matches each player by surname and compatible given-name initials", async () => {
    const cases = [
      { observed: ["Heck H.", "Pieleanu R.T."], canonical: ["Hunter Heck", "Rares Teodor Pieleanu"] },
      { observed: ["Rejchtman Vinciguerra W.", "Friberg K."], canonical: ["William Rejchtman Vinciguerra", "Karl Friberg"] },
    ] as const;
    for (const [index, example] of cases.entries()) {
      const { client } = mockClient((sql) => {
        if (sql.includes("FROM tennis_events e") && sql.includes("JOIN tennis_players pa")) {
          return { rows: [{
            id: `surname-event-${index}`, player_a_id: "player-a", player_b_id: "player-b",
            scheduled_at: new Date("2026-12-07T10:00:00.000Z"),
            tournament_name: "Monastir Challenger", competition_label: "CHALLENGER",
            player_a_name: example.canonical[0], player_b_name: example.canonical[1],
          }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      });
      const result = await resolveCanonicalEventByParticipantNames(client, {
        provider: "efortuna", providerEventId: `surname-fixture-${index}`,
        participantNames: [...example.observed] as [string, string],
        scheduledAt: new Date("2026-12-07T10:00:00.000Z"),
        tournamentName: "Monastir Challenger",
        competitionLabel: "ATP Challenger",
      });
      expect(result?.eventId).toBe(`surname-event-${index}`);
    }
  });

  it("rejects incompatible initials even when surnames overlap", async () => {
    const { client } = mockClient((sql) => {
      if (sql.includes("FROM tennis_events e") && sql.includes("JOIN tennis_players pa")) {
        return { rows: [{
          id: "wrong-initial-event", player_a_id: "player-a", player_b_id: "player-b",
          scheduled_at: new Date("2026-12-07T10:00:00.000Z"),
          tournament_name: "Copenhagen Challenger", competition_label: "CHALLENGER",
          player_a_name: "Hunter Heck", player_b_name: "Karl Friberg",
        }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });
    const result = await resolveCanonicalEventByParticipantNames(client, {
      provider: "efortuna", providerEventId: "ufo:mtch:wrong-initial",
      participantNames: ["Heck X.", "Friberg K."],
      scheduledAt: new Date("2026-12-07T10:00:00.000Z"),
      tournamentName: "Copenhagen Challenger",
      competitionLabel: "ATP Challenger",
    });
    expect(result).toBeNull();
  });

  it("relinks a provider-only abbreviated fixture on the same local date even when clock times differ by more than four hours", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("FROM tennis_events e") && sql.includes("JOIN tennis_players pa")) {
        return { rows: [{
          id: "canonical-event", player_a_id: "carboni-id", player_b_id: "sahtali-id",
          scheduled_at: new Date("2026-12-07T10:00:00.000Z"),
          tournament_name: "Monastir 3 Challenger Kwalifikacje", competition_label: "CHALLENGER",
          player_a_name: "Lorenzo Carboni", player_b_name: "Toufik Sahtali",
        }], rowCount: 1 };
      }
      if (sql.includes("FROM tennis_event_provider_ids own")) {
        return { rows: [{
          id: "provider-only-event", player_a_id: "short-carboni", player_b_id: "short-sahtali",
          scheduled_at: new Date("2026-12-07T22:00:00.000Z"),
          tournament_name: "m-atp-chall-monastir-singiel",
          player_a_name: "Carboni L.", player_b_name: "Sahtali T.",
          has_other_provider_links: false,
        }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });
    const result = await resolveCanonicalEventByParticipantNames(client, {
      provider: "efortuna", providerEventId: "ufo:mtch:1yc-1g2",
      participantNames: ["Carboni L.", "Sahtali T."],
      scheduledAt: new Date("2026-12-07T10:00:00.000Z"),
      tournamentName: "m-atp-chall-monastir-singiel",
      competitionLabel: "atp-challenger",
    });
    expect(result).toMatchObject({
      eventId: "canonical-event",
      playerIds: ["carboni-id", "sahtali-id"],
      method: "two_player_names_context_relinked",
    });
    expect(calls.some(call => call.sql.startsWith("UPDATE tennis_event_provider_ids SET event_id=$1"))).toBe(true);
  });

  it("fails closed when multiple same-day events match, even if their start times differ", async () => {
    const { client } = mockClient((sql) => {
      if (sql.includes("FROM tennis_events e") && sql.includes("JOIN tennis_players pa")) {
        return { rows: [0,1].map(i => ({
          id: `event-${i}`, player_a_id: "carboni-id", player_b_id: "sahtali-id",
          scheduled_at: new Date(i === 0 ? "2026-12-07T10:00:00.000Z" : "2026-12-07T18:30:00.000Z"),
          tournament_name: "Monastir 3 Challenger Kwalifikacje", competition_label: "CHALLENGER",
          player_a_name: "Lorenzo Carboni", player_b_name: "Toufik Sahtali",
        })), rowCount: 2 };
      }
      return { rows: [], rowCount: 0 };
    });
    await expect(resolveCanonicalEventByParticipantNames(client, {
      provider: "efortuna", providerEventId: "ufo:mtch:ambiguous",
      participantNames: ["Carboni L.", "Sahtali T."],
      scheduledAt: new Date("2026-12-07T10:00:00.000Z"),
      tournamentName: "m-atp-chall-monastir-singiel",
      competitionLabel: "atp-challenger",
    })).rejects.toThrow("canonical_event_name_context_ambiguous");
  });


  it("does not partially re-home a provider mapping from an event already shared with other providers", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("mapping_method='admin_manual_identity_review'")) return { rows: [], rowCount: 0 };
      if (sql.includes("UPDATE admin_event_match_reviews")) return { rows: [], rowCount: 1 };
      if (sql.includes("FROM tennis_events e") && sql.includes("JOIN tennis_players pa")) {
        return { rows: [{
          id: "canonical-event", player_a_id: "player-a", player_b_id: "player-b",
          scheduled_at: new Date("2026-12-07T10:00:00.000Z"),
          tournament_name: "Soma Bay Challenger", competition_label: "CHALLENGER",
          player_a_name: "Carlos Alcaraz", player_b_name: "Hubert Hurkacz",
        }], rowCount: 1 };
      }
      if (sql.includes("FROM tennis_event_provider_ids own")) {
        return { rows: [{
          id: "already-shared-event", player_a_id: "player-a", player_b_id: "player-b",
          scheduled_at: new Date("2026-12-06T10:00:00.000Z"),
          tournament_name: "Soma Bay Challenger",
          player_a_name: "Carlos Alcaraz", player_b_name: "Hubert Hurkacz",
          has_other_provider_links: true,
        }], rowCount: 1 };
      }
      throw new Error("Unexpected SQL: " + sql);
    });
    await expect(resolveCanonicalEventByParticipantNames(client, {
      provider: "betclic", providerEventId: "fixture-shared",
      participantNames: ["Carlos Alcaraz", "Hubert Hurkacz"],
      scheduledAt: new Date("2026-12-07T10:00:00.000Z"),
      tournamentName: "Soma Bay Challenger",
      competitionLabel: "CHALLENGER",
    })).rejects.toThrow("provider_event_identity_conflict");
    expect(calls.some(({ sql }) => sql.includes("UPDATE tennis_event_provider_ids SET event_id=$1"))).toBe(false);
  });

  it("relinks an existing provider-only event by date and tournament without clock-time comparison", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids p") && sql.includes("JOIN tennis_events e")) {
        return { rows: [{
          id: "event-betclic-only",
          player_a_id: "player-a",
          player_b_id: "player-b",
          scheduled_at: new Date("2026-12-06T12:15:00.000Z"),
          tournament_name: "Rio de Janeiro Challenger Kwalifikacje",
          competition_label: "CHALLENGER",
          has_other_provider_links: false,
        }], rowCount: 1 };
      }
      if (sql.startsWith("SELECT 1 FROM tennis_event_provider_ids WHERE event_id=$1 AND provider=$2 AND provider_event_id<>$3")) return { rows: [], rowCount: 0 };
      if (sql.startsWith("SELECT 1 FROM tennis_event_provider_ids WHERE event_id=$1")) return { rows: [], rowCount: 0 };
      if (sql.includes("UPDATE tennis_event_provider_ids SET event_id=$1")) return { rows: [], rowCount: 1 };
      if (sql.includes("FROM tennis_events e") && sql.includes("EXISTS(SELECT 1 FROM tennis_event_provider_ids other")) {
        return { rows: [{
          id: "event-shared",
          scheduled_at: new Date("2026-12-06T10:00:00.000Z"),
          tournament_name: "Rio de Janeiro, kwalifikacje",
          competition_label: "CHALLENGER",
        }], rowCount: 1 };
      }
      if (sql.includes("SELECT 1 FROM tennis_event_provider_ids WHERE event_id=$1")) return { rows: [], rowCount: 0 };
      if (sql.includes("UPDATE tennis_event_provider_ids SET event_id=$1")) return { rows: [], rowCount: 1 };
      throw new Error("Unexpected SQL: " + sql);
    });
    const result = await resolveOrCreateCanonicalEvent(client, {
      ...base,
      scheduledAt: new Date("2026-12-06T12:15:00.000Z"),
      tournamentName: "Rio de Janeiro Challenger Kwalifikacje",
      competitionLabel: "CHALLENGER",
    });
    expect(result).toEqual({ eventId: "event-shared", method: "two_player_pair_extended_time_relinked" });
    expect(calls.some(({ sql }) => sql.includes("mapping_method='two_player_pair_extended_time_relinked'") && sql.includes("confidence=0.9"))).toBe(true);
  });

  it("keeps an existing mapping when its event is already shared with other providers", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids p") && sql.includes("JOIN tennis_events e")) {
        return { rows: [{
          id: "event-shared",
          player_a_id: "player-a",
          player_b_id: "player-b",
          scheduled_at: new Date("2026-12-06T10:00:00.000Z"),
          tournament_name: "Soma Bay Challenger",
          competition_label: "CHALLENGER",
          has_other_provider_links: true,
        }], rowCount: 1 };
      }
      throw new Error("Unexpected SQL: " + sql);
    });
    const result = await resolveOrCreateCanonicalEvent(client, {
      ...base, scheduledAt: new Date("2026-12-06T12:15:00.000Z"),
    });
    expect(result).toEqual({ eventId: "event-shared", method: "provider_id" });
    expect(calls.some(({ sql }) => sql.includes("UPDATE tennis_event_provider_ids SET event_id=$1"))).toBe(false);
  });

  it("does not choose between same-day canonical events by start time", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids p") && sql.includes("JOIN tennis_events e")) {
        return { rows: [{
          id: "event-betclic-only",
          player_a_id: "player-a",
          player_b_id: "player-b",
          scheduled_at: new Date("2026-12-06T12:15:00.000Z"),
          tournament_name: "Soma Bay Challenger",
          competition_label: "CHALLENGER",
          has_other_provider_links: false,
        }], rowCount: 1 };
      }
      if (sql.startsWith("SELECT 1 FROM tennis_event_provider_ids WHERE event_id=$1 AND provider=$2 AND provider_event_id<>$3")) return { rows: [], rowCount: 0 };
      if (sql.includes("UPDATE tennis_event_provider_ids SET event_id=$1")) return { rows: [], rowCount: 1 };
      if (sql.includes("FROM tennis_events e") && sql.includes("EXISTS(SELECT 1 FROM tennis_event_provider_ids other")) {
        return { rows: [
          { id: "event-shared-1", scheduled_at: new Date("2026-12-06T10:00:00.000Z"), tournament_name: "Soma Bay Challenger", competition_label: "CHALLENGER" },
          { id: "event-shared-2", scheduled_at: new Date("2026-12-06T18:30:00.000Z"), tournament_name: "Soma Bay Challenger", competition_label: "CHALLENGER" },
        ], rowCount: 2 };
      }
      throw new Error("Unexpected SQL: " + sql);
    });
    await expect(resolveOrCreateCanonicalEvent(client, {
      ...base, scheduledAt: new Date("2026-12-06T12:15:00.000Z"),
    })).rejects.toThrow("canonical_event_ambiguous_same_day_relink");
    expect(calls.some(({ sql }) => sql.includes("UPDATE tennis_event_provider_ids SET event_id=$1"))).toBe(false);
  });

  it("uses Warsaw calendar date for canonical event lookups", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM tennis_events")) return { rows: [candidate], rowCount: 1 };
      throw new Error("Unexpected SQL: " + sql);
    });

    await resolveOrCreateCanonicalEvent(client, base);
    await resolveOrCreateCanonicalEvent(client, { ...base, playerIds: ["player-a", null], playerNames: ["Known Player", "Opponent Name"] });

    const eventQueries = calls.filter(({ sql }) => sql.includes("FROM tennis_events"));
    expect(eventQueries.length).toBeGreaterThanOrEqual(2);
    expect(eventQueries.every(({ sql }) => sql.includes("scheduled_at AT TIME ZONE 'Europe/Warsaw'"))).toBe(true);
    expect(eventQueries.some(({ sql }) => sql.includes("scheduled_at AT TIME ZONE 'UTC'"))).toBe(false);
    for (const { sql } of eventQueries) {
      expect(sql).not.toContain("BETWEEN");
      expect(sql).not.toContain("interval");
    }
  });

  it("infers an unknown opponent from exactly one compatible event", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM tennis_events")) return { rows: [candidate], rowCount: 1 };
      throw new Error("Unexpected SQL: " + sql);
    });
    const result = await resolveOrCreateCanonicalEvent(client, {
      ...base, playerIds: ["player-a", null], playerNames: ["Known Player", "Opponent Name"],
    });
    expect(result).toEqual({ eventId: "event-1", method: "one_player_context" });
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_events"))).toBe(false);
  });

  it("fails closed when the known player's opponent name does not match the candidate event", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM tennis_events")) {
        return { rows: [{
          ...candidate,
          player_a_name: "Filip Pieczonka",
          player_b_name: "John Hallquist Lithen",
          tournament_name: "Kopenhaga (DNK) - kwalifikacje",
          competition_label: "challenger",
        }], rowCount: 1 };
      }
      throw new Error("Unexpected SQL: " + sql);
    });
    await expect(resolveOrCreateCanonicalEvent(client, {
      ...base,
      playerIds: ["player-a", null],
      playerNames: ["Filip Pieczonka", "S Mert Ozdemir"],
      tournamentName: "Kopenhaga (DNK) - kwalifikacje",
      competitionLabel: "challenger",
    })).rejects.toThrow("canonical_event_insufficient_identity");
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_events"))).toBe(false);
  });

  it("allows reordered opponent names only when at least two meaningful tokens match", async () => {
    const { client } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM tennis_events")) {
        return { rows: [{
          ...candidate,
          player_a_name: "Remondy Pagotto Victor Hugo",
          player_b_name: "Marcelo Zormann Da Silva",
          tournament_name: "Rio de Janeiro, kwalifikacje",
          competition_label: "challenger",
        }], rowCount: 1 };
      }
      throw new Error("Unexpected SQL: " + sql);
    });
    const result = await resolveOrCreateCanonicalEvent(client, {
      ...base,
      playerIds: ["player-a", null],
      playerNames: ["Remondy Pagotto Victor Hugo", "Zormann Marcelo"],
      tournamentName: "Rio de Janeiro, kwalifikacje",
      competitionLabel: "challenger",
    });
    expect(result).toEqual({ eventId: "event-1", method: "one_player_context" });
  });

  it("matches a unique two-player event despite localized tournament labels", async () => {
    const { client } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM tennis_events")) {
        return { rows: [{ ...candidate, tournament_name: "Trnava, kwalifikacje", competition_label: "CHALLENGER" }], rowCount: 1 };
      }
      throw new Error("Unexpected SQL: " + sql);
    });
    const result = await resolveOrCreateCanonicalEvent(client, {
      ...base,
      tournamentName: "Trnawa (SVK) - kwalifikacje",
      competitionLabel: "challenger",
    });
    expect(result).toEqual({ eventId: "event-1", method: "two_player_pair" });
  });

  it("uses the player pair and date to infer an unknown opponent without tournament metadata", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM tennis_events")) {
        return { rows: [{ ...candidate, tournament_name: "Trnava, kwalifikacje" }], rowCount: 1 };
      }
      throw new Error("Unexpected SQL: " + sql);
    });
    const result = await resolveOrCreateCanonicalEvent(client, {
      ...base,
      playerIds: ["player-a", null],
      playerNames: ["Known Player", "Opponent Name"],
      tournamentName: "Monastir (TUN) - kwalifikacje",
    });
    expect(result).toEqual({ eventId: "event-1", method: "one_player_context" });
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_events"))).toBe(false);
  });

  it("does not treat a country label as a conflicting competition category", async () => {
    const { client } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM tennis_events")) {
        return { rows: [{ ...candidate, competition_label: "Słowacja", tournament_name: "ATP Challenger Trnava - korty twarde" }], rowCount: 1 };
      }
      throw new Error("Unexpected SQL: " + sql);
    });
    const result = await resolveOrCreateCanonicalEvent(client, {
      ...base,
      tournamentName: "m-atp-chall-trnava-singiel",
      competitionLabel: "ATP Challenger",
    });
    expect(result).toEqual({ eventId: "event-1", method: "two_player_pair" });
  });

  it("rejects ambiguous one-player context without creating an event", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM tennis_events")) return { rows: [candidate, { ...candidate, id: "event-2" }], rowCount: 2 };
      throw new Error("Unexpected SQL: " + sql);
    });
    await expect(resolveOrCreateCanonicalEvent(client, {
      ...base, playerIds: ["player-a", null], playerNames: ["Known Player", "Opponent Name"],
    })).rejects.toThrow("canonical_event_ambiguous");
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_events"))).toBe(false);
  });

  it("does not create a new canonical event for lookup-only providers", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM tennis_events")) return { rows: [], rowCount: 0 };
      throw new Error("Unexpected SQL: " + sql);
    });
    await expect(resolveOrCreateCanonicalEvent(client, {
      ...base, allowCreate: false,
    })).rejects.toThrow("canonical_event_not_found");
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_events"))).toBe(false);
  });

  it("creates a new event only when both player IDs are known and creation is allowed", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM tennis_events")) return { rows: [], rowCount: 0 };
      if (sql.includes("INSERT INTO tennis_events")) return { rows: [{ id: "new-event" }], rowCount: 1 };
      throw new Error("Unexpected SQL: " + sql);
    });
    const result = await resolveOrCreateCanonicalEvent(client, base);
    expect(result).toEqual({ eventId: "new-event", method: "created" });
  });



  it("matches by player pair and Warsaw date despite a different tournament label", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM tennis_events")) return { rows: [{
        ...candidate,
        player_b_id: "player-b",
        scheduled_at: new Date("2026-12-06T22:30:00.000Z"),
        tournament_name: "ATP Challenger Trnava",
      }], rowCount: 1 };
      throw new Error("Unexpected SQL: " + sql);
    });
    const result = await resolveOrCreateCanonicalEvent(client, {
      ...base, allowCreate: false,
    });
    expect(result).toEqual({ eventId: "event-1", method: "two_player_pair" });
    const lookup = calls.find(({sql}) => sql.includes("FROM tennis_events"))?.sql ?? "";
    expect(lookup).toContain("scheduled_at AT TIME ZONE 'Europe/Warsaw'");
    expect(lookup).not.toContain("interval");
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_events"))).toBe(false);
  });

  it("does not merge the same player pair across different Warsaw dates", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids")) return { rows: [], rowCount: 0 };
      // The resolver query filters by exact Europe/Warsaw date; neither adjacent-day
      // fixture is returned for the requested 2026-12-07 date.
      if (sql.includes("FROM tennis_events")) return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 1 };
    });
    await expect(resolveOrCreateCanonicalEvent(client, {
      ...base, scheduledAt: new Date("2026-12-07T10:00:00.000Z"), allowCreate: false,
    })).rejects.toThrow("canonical_event_not_found");
    expect(calls.some(({ sql }) => sql.includes("UPDATE tennis_events SET scheduled_at=GREATEST"))).toBe(false);
  });

  it("does not infer an opponent without a unique same-date event", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM tennis_events")) return { rows: [], rowCount: 0 };
      throw new Error("Unexpected SQL: " + sql);
    });
    await expect(resolveOrCreateCanonicalEvent(client, {
      ...base, playerIds: ["player-a", null], playerNames: ["Known Player", "Opponent Name"], allowCreate: false,
    })).rejects.toThrow("canonical_event_insufficient_identity");
    expect(calls.some(({ sql }) => sql.includes("interval"))).toBe(false);
  });

  // Shared external event IDs are independent of provider-specific dates,
  // participant display names and tournament labels.
  it("resolves a shared Sportradar/Betradar ID without requiring player-pair or date confirmation", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids p") && sql.includes("JOIN tennis_events e")) {
        return { rows: [{ id: "event-external", player_a_id: "player-x", player_b_id: "player-y", has_sts_mapping: true }], rowCount: 1 };
      }
      if (sql.includes("WHERE provider=$1 AND provider_event_id=$2")) return { rows: [], rowCount: 0 };
      throw new Error("Unexpected SQL: " + sql);
    });
    const result = await resolveCanonicalEventByExternalId(client, {
      provider: "sts",
      providerEventId: "sts-fixture-1",
      externalEventId: "77533846",
      scheduledAt: base.scheduledAt,
      playerIds: ["player-a", "player-b"],
    });
    expect(result).toEqual({
      eventId: "event-external",
      playerIds: ["player-x", "player-y"],
      method: "external_event_id",
    });
    expect(calls.some(({ sql }) => sql.includes("sportradarIds"))).toBe(true);
    const lookup = calls.find(({ sql }) => sql.includes("FROM tennis_event_provider_ids p") && sql.includes("JOIN tennis_events e"))?.sql ?? "";
    expect(lookup).not.toContain("scheduled_at");
    expect(lookup).not.toContain("tournament");
  });


  it("treats a shared external event ID as authoritative even when the incoming player pair differs", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids p") && sql.includes("JOIN tennis_events e")) {
        return { rows: [{ id: "event-wrong-pair", player_a_id: "player-a", player_b_id: "player-c", has_sts_mapping: true }], rowCount: 1 };
      }
      if (sql.includes("WHERE provider=$1 AND provider_event_id=$2")) return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 0 };
    });
    const result = await resolveCanonicalEventByExternalId(client, {
      provider: "superbet",
      providerEventId: "superbet-fixture-1",
      externalEventId: "77533658",
      scheduledAt: base.scheduledAt,
      playerIds: ["player-a", "player-b"],
    });
    expect(result).toEqual({
      eventId: "event-wrong-pair",
      playerIds: ["player-a", "player-c"],
      method: "external_event_id",
    });
  });

  it("does not reuse an existing provider mapping for surname-only overlap with a different given name", async () => {
    const { client } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids p") && sql.includes("JOIN tennis_events e")) {
        return { rows: [{
          id: "shared-existing-event",
          player_a_id: "legacy-player-a",
          player_b_id: "legacy-player-b",
          scheduled_at: new Date("2026-12-08T13:00:00.000Z"),
          tournament_name: "Rio de Janeiro",
          competition_label: "CHALLENGER",
          player_a_name: "Federico Aguilar Cardozo",
          player_b_name: "Gonzalo Villanueva",
          has_other_provider_links: true,
        }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });
    await expect(resolveOrCreateCanonicalEvent(client, {
      provider: "superbet",
      providerEventId: "16286114",
      playerIds: ["different-player-a", "gonzalo-profile"],
      playerNames: ["Joaquin Aguilar Cardozo", "Gonzalo Villanueva"],
      scheduledAt: new Date("2026-12-08T13:00:00.000Z"),
      tournamentName: "Rio de Janeiro",
      competitionLabel: "ATP Challenger",
    })).rejects.toThrow("provider_event_identity_conflict");
  });

  it("keeps an existing provider event when both participants match despite duplicate player profiles", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids p") && sql.includes("JOIN tennis_events e")) {
        return { rows: [{
          id: "shared-existing-event",
          player_a_id: "legacy-player-a",
          player_b_id: "legacy-player-b",
          scheduled_at: new Date("2026-12-08T13:00:00.000Z"),
          tournament_name: "Rio de Janeiro",
          competition_label: "CHALLENGER",
          player_a_name: "Huertas Del Pino Connor",
          player_b_name: "Gonzalo Villanueva",
          has_other_provider_links: true,
        }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });
    const result = await resolveOrCreateCanonicalEvent(client, {
      provider: "superbet",
      providerEventId: "16286113",
      playerIds: ["duplicate-conner-profile", "gonzalo-profile"],
      playerNames: ["Conner Huertas Del Pino", "Gonzalo Villanueva"],
      scheduledAt: new Date("2026-12-08T13:00:00.000Z"),
      tournamentName: "Rio de Janeiro",
      competitionLabel: "ATP Challenger",
    });
    expect(result).toEqual({ eventId: "shared-existing-event", method: "provider_id" });
    expect(calls.some(({ sql }) => sql.startsWith("UPDATE tennis_event_provider_ids"))).toBe(false);
  });

  it("re-homes an existing provider mapping by shared external ID without player/date checks", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids p") && sql.includes("JOIN tennis_events e")) {
        return { rows: [{ id: "event-canonical", player_a_id: "player-a", player_b_id: "player-b", has_sts_mapping: true }], rowCount: 1 };
      }
      if (sql.includes("WHERE provider=$1 AND provider_event_id=$2")) {
        return { rows: [{ event_id: "event-duplicate", mapping_method: "external_event_id" }], rowCount: 1 };
      }
      if (sql.includes("SELECT 1 FROM tennis_event_provider_ids")) return { rows: [], rowCount: 0 };
      if (sql.includes("UPDATE tennis_event_provider_ids")) return { rows: [], rowCount: 1 };
      throw new Error("Unexpected SQL: " + sql);
    });
    const result = await resolveCanonicalEventByExternalId(client, {
      provider: "sts",
      providerEventId: "sts-fixture-1",
      externalEventId: "77533846",
      scheduledAt: base.scheduledAt,
      playerIds: ["player-a", "player-b"],
    });
    expect(result?.eventId).toBe("event-canonical");
    expect(calls.some(({ sql }) => sql.includes("mapping_method='external_event_id'"))).toBe(true);
  });

  it("fails closed when an external event ID matches multiple canonical events", async () => {
    const { client } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids p") && sql.includes("JOIN tennis_events e")) {
        return { rows: [
          { id: "event-1", player_a_id: "player-a", player_b_id: "player-b", has_sts_mapping: false },
          { id: "event-2", player_a_id: "player-a", player_b_id: "player-b", has_sts_mapping: false },
        ], rowCount: 2 };
      }
      throw new Error("Unexpected SQL: " + sql);
    });
    await expect(resolveCanonicalEventByExternalId(client, {
      provider: "sts",
      providerEventId: "sts-fixture-1",
      externalEventId: "77533846",
      scheduledAt: base.scheduledAt,
      playerIds: ["player-a", "player-b"],
    })).rejects.toThrow("canonical_event_external_id_duplicate_rows");
  });

  it("rejects a provider ID already linked to a different known player", async () => {
    const { client } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids")) {
        return { rows: [{ id: "event-1", player_a_id: "player-x", player_b_id: "player-y" }], rowCount: 1 };
      }
      throw new Error("Unexpected SQL: " + sql);
    });
    await expect(resolveOrCreateCanonicalEvent(client, {
      ...base, playerIds: ["player-a", null],
    })).rejects.toThrow("provider_event_identity_conflict");
  });

  it("resolves both participants through globally unique confirmed aliases from other providers", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("FROM tennis_events e") && sql.includes("JOIN tennis_players pa")) {
        return { rows: [{
          id: "cross-provider-alias-event",
          player_a_id: "canonical-a",
          player_b_id: "canonical-b",
          scheduled_at: new Date("2026-12-07T10:00:00.000Z"),
          tournament_name: "Monastir Challenger",
          competition_label: "CHALLENGER",
          player_a_name: "Lorenzo Carboni",
          player_b_name: "Toufik Sahtali",
          player_a_aliases: ["Ace Alpha", "Alpha Ace"],
          player_b_aliases: ["Ace Beta", "Beta Ace"],
        }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    const result = await resolveCanonicalEventByParticipantNames(client, {
      provider: "efortuna",
      providerEventId: "fixture-cross-provider-alias",
      participantNames: ["Ace Alpha", "Ace Beta"],
      scheduledAt: new Date("2026-12-07T10:00:00.000Z"),
      tournamentName: "Monastir Challenger",
      competitionLabel: "ATP Challenger",
    });

    const candidateQuery = calls.find(({ sql }) =>
      sql.includes("FROM tennis_events e") && sql.includes("JOIN tennis_players pa"))?.sql ?? "";
    expect(candidateQuery).toContain("FROM tennis_player_aliases a");
    expect(candidateQuery).toContain("conflicting_alias.normalized_alias=a.normalized_alias");
    expect(candidateQuery).toContain("conflicting_alias.status='confirmed'");
    expect(result).toEqual({
      eventId: "cross-provider-alias-event",
      playerIds: ["canonical-a", "canonical-b"],
      method: "two_player_names_context",
    });
  });

  it("does not match an alias when it is not present in the globally unique confirmed alias set", async () => {
    const { client } = mockClient((sql) => {
      if (sql.includes("FROM tennis_events e") && sql.includes("JOIN tennis_players pa")) {
        return { rows: [{
          id: "canonical-event",
          player_a_id: "canonical-a",
          player_b_id: "canonical-b",
          scheduled_at: new Date("2026-12-07T10:00:00.000Z"),
          tournament_name: "Monastir Challenger",
          competition_label: "CHALLENGER",
          player_a_name: "Lorenzo Carboni",
          player_b_name: "Toufik Sahtali",
          player_a_aliases: [],
          player_b_aliases: ["Ace Beta"],
        }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    const result = await resolveCanonicalEventByParticipantNames(client, {
      provider: "efortuna",
      providerEventId: "fixture-one-ambiguous-alias",
      participantNames: ["Ace Alpha", "Ace Beta"],
      scheduledAt: new Date("2026-12-07T10:00:00.000Z"),
      tournamentName: "Monastir Challenger",
      competitionLabel: "ATP Challenger",
    });
    expect(result).toBeNull();
  });

  it("persists an unresolved provider fixture with both participants and context for admin review", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("FROM tennis_events e") && sql.includes("JOIN tennis_players pa")) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 0 };
    });

    const result = await resolveCanonicalEventByParticipantNames(client, {
      provider: "sts-test-provider",
      providerEventId: "fixture-unresolved-42",
      participantNames: ["Unknown Player Alpha", "Unknown Player Beta"],
      scheduledAt: new Date("2026-12-08T12:00:00.000Z"),
      tournamentName: "ATP Challenger Example",
      competitionLabel: "ATP Challenger",
      fixtureName: "Unknown Player Alpha vs Unknown Player Beta",
      sourcePayload: { fixture_name: "Unknown Player Alpha vs Unknown Player Beta", source_fixture_id: 42 },
    });

    expect(result).toBeNull();
    const insert = calls.find(({ sql }) => sql.includes("INSERT INTO admin_event_match_reviews"));
    expect(insert).toBeDefined();
    expect(insert?.sql).toContain("WHERE admin_event_match_reviews.status IN ('pending','deferred')");
    const observed = JSON.parse(String(insert?.values?.[2]));
    expect(observed).toMatchObject({
      fixture_name: "Unknown Player Alpha vs Unknown Player Beta",
      participant_a_name: "Unknown Player Alpha",
      participant_b_name: "Unknown Player Beta",
      tournament_name: "ATP Challenger Example",
      competition_label: "ATP Challenger",
      reason: "no_corroborated_event_candidates",
      source_fixture_id: 42,
    });
    expect(JSON.parse(String(insert?.values?.[3]))).toEqual([]);
  });

  it("reuses a manually approved provider-event mapping only for the exact approved participant pair and date", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("mapping_method='admin_manual_identity_review'")) {
        return { rows: [{
          id: "manual-event-id",
          player_a_id: "canonical-alcaraz",
          player_b_id: "canonical-hurkacz",
          scheduled_at: new Date("2026-12-08T10:00:00.000Z"),
          tournament_name: "Monastir Challenger",
          approved_participant_a_name: "C. Alcaraz",
          approved_participant_b_name: "H. Hurkacz",
        }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    const result = await resolveCanonicalEventByParticipantNames(client, {
      provider: "efortuna",
      providerEventId: "manually-approved-fixture",
      participantNames: ["C. Alcaraz", "H. Hurkacz"],
      scheduledAt: new Date("2026-12-08T10:00:00.000Z"),
      tournamentName: "Monastir Challenger",
      competitionLabel: "ATP Challenger",
    });

    expect(result).toEqual({
      eventId: "manual-event-id",
      playerIds: ["canonical-alcaraz", "canonical-hurkacz"],
      method: "admin_manual_identity_review",
    });
    expect(calls.some(({ sql }) => sql.includes("FROM tennis_events e") && sql.includes("JOIN tennis_players pa"))).toBe(false);
  });

  it("blocks a manually approved provider-event mapping when the participant pair changes", async () => {
    const { client } = mockClient((sql) => {
      if (sql.includes("mapping_method='admin_manual_identity_review'")) {
        return { rows: [{
          id: "manual-event-id",
          player_a_id: "canonical-alcaraz",
          player_b_id: "canonical-hurkacz",
          scheduled_at: new Date("2026-12-08T10:00:00.000Z"),
          tournament_name: "Monastir Challenger",
          approved_participant_a_name: "C. Alcaraz",
          approved_participant_b_name: "H. Hurkacz",
        }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    await expect(resolveCanonicalEventByParticipantNames(client, {
      provider: "efortuna",
      providerEventId: "manually-approved-fixture",
      participantNames: ["C. Alcaraz", "N. Djokovic"],
      scheduledAt: new Date("2026-12-08T10:00:00.000Z"),
      tournamentName: "Monastir Challenger",
      competitionLabel: "ATP Challenger",
    })).rejects.toThrow("admin_manual_identity_mapping_conflict");
  });

  it("uses the player pair and Warsaw date as fallback even when tournament labels conflict", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("mapping_method='admin_manual_identity_review'")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM tennis_events e") && sql.includes("JOIN tennis_players pa")) {
        return { rows: [{
          id: "same-match-different-tournament-label",
          player_a_id: "canonical-alcaraz",
          player_b_id: "canonical-hurkacz",
          scheduled_at: new Date("2026-12-08T10:00:00.000Z"),
          tournament_name: "Australian Open",
          competition_label: "ATP",
          player_a_name: "Carlos Alcaraz",
          player_b_name: "Hubert Hurkacz",
          player_a_aliases: [],
          player_b_aliases: [],
        }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    const result = await resolveCanonicalEventByParticipantNames(client, {
      provider: "betclic",
      providerEventId: "fixture-different-tournament",
      participantNames: ["Carlos Alcaraz", "Hubert Hurkacz"],
      scheduledAt: new Date("2026-12-08T10:00:00.000Z"),
      tournamentName: "Roland Garros",
      competitionLabel: "WTA",
    });
    expect(result).toEqual({
      eventId: "same-match-different-tournament-label",
      playerIds: ["canonical-alcaraz", "canonical-hurkacz"],
      method: "two_player_names_context",
    });
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO admin_event_match_reviews"))).toBe(false);
  });


  it("marks a deferred event review approved after both confirmed aliases resolve safely", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("mapping_method='admin_manual_identity_review'")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM tennis_events e") && sql.includes("JOIN tennis_players pa")) {
        return { rows: [{
          id: "resolved-deferred-event",
          player_a_id: "canonical-a",
          player_b_id: "canonical-b",
          scheduled_at: new Date("2026-12-08T10:00:00.000Z"),
          tournament_name: "Monastir Challenger",
          competition_label: "CHALLENGER",
          player_a_name: "Lorenzo Carboni",
          player_b_name: "Toufik Sahtali",
          player_a_aliases: ["Ace Alpha"],
          player_b_aliases: ["Ace Beta"],
        }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    const result = await resolveCanonicalEventByParticipantNames(client, {
      provider: "efortuna",
      providerEventId: "deferred-fixture-now-resolved",
      participantNames: ["Ace Alpha", "Ace Beta"],
      scheduledAt: new Date("2026-12-08T10:00:00.000Z"),
      tournamentName: "Monastir Challenger",
      competitionLabel: "ATP Challenger",
    });

    expect(result?.eventId).toBe("resolved-deferred-event");
    const queueUpdate = calls.find(({ sql }) => sql.includes("UPDATE admin_event_match_reviews")
      && sql.includes("status='approved'"));
    expect(queueUpdate?.values).toEqual(["efortuna","deferred-fixture-now-resolved","resolved-deferred-event"]);
  });

  it("archives a previous approved review and reopens the same provider fixture as pending", async () => {
    const { client, calls } = mockClient((sql) => {
      if (sql.includes("SELECT * FROM admin_event_match_reviews")) {
        return { rows: [{ id: 77, provider: "efortuna", provider_event_id: "fixture-reused",
          status: "approved", decision_event_id: "old-event", reviewed_by: "admin-1",
          observed_fixture: { participant_a_name: "Old Player A", participant_b_name: "Old Player B" } }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    });

    await reopenChangedProviderEventReview(client, {
      provider: "efortuna",
      providerEventId: "fixture-reused",
      observedFixture: { participant_a_name: "New Player A", participant_b_name: "New Player B",
        scheduled_at: "2026-12-09T10:00:00.000Z", tournament_name: "New Tournament" },
      reason: "provider_event_payload_changed_after_manual_approval",
    });

    const history = calls.find(({ sql }) => sql.includes("INSERT INTO admin_event_match_review_history"));
    expect(history).toBeDefined();
    expect(history?.values?.[0]).toBe(77);
    const reopen = calls.find(({ sql }) => sql.includes("INSERT INTO admin_event_match_reviews"));
    expect(reopen?.sql).toContain("status='pending'");
    expect(reopen?.sql).toContain("decision_event_id=NULL");
    expect(JSON.parse(String(reopen?.values?.[2]))).toMatchObject({
      participant_a_name: "New Player A",
      participant_b_name: "New Player B",
      reason: "provider_event_payload_changed_after_manual_approval",
    });
  });

  it("does not allow a changed STS fixture to reuse a manually approved mapping", async () => {
    const { client } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids p") && sql.includes("JOIN tennis_events e")) {
        return { rows: [{ id: "manual-event-id", player_a_id: "player-a", player_b_id: "player-b",
          scheduled_at: new Date("2026-12-06T10:00:00.000Z"), tournament_name: "ATP Challenger Soma Bay",
          mapping_method: "admin_manual_identity_review" }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    await expect(resolveOrCreateCanonicalEvent(client, {
      ...base,
      provider: "sts",
      playerIds: ["player-a", "player-c"],
      playerNames: ["Player A", "Player C"],
      scheduledAt: new Date("2026-12-07T10:00:00.000Z"),
    })).rejects.toThrow("admin_manual_identity_mapping_conflict");
  });

  it("keeps an explicitly approved manual mapping when a shared external ID points elsewhere", async () => {
    const { client } = mockClient((sql) => {
      if (sql.includes("FROM tennis_event_provider_ids p") && sql.includes("JOIN tennis_events e")) {
        return { rows: [{ id: "event-canonical", player_a_id: "player-a", player_b_id: "player-b", has_sts_mapping: true }], rowCount: 1 };
      }
      if (sql.includes("WHERE provider=$1 AND provider_event_id=$2")) {
        return { rows: [{ event_id: "manual-event", mapping_method: "admin_manual_identity_review" }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    await expect(resolveCanonicalEventByExternalId(client, {
      provider: "sts",
      providerEventId: "manual-fixture",
      externalEventId: "77533846",
      scheduledAt: base.scheduledAt,
      playerIds: ["player-a", "player-b"],
      tournamentName: "Roland Garros",
    })).rejects.toThrow("admin_manual_identity_mapping_conflict");
  });
});


describe("abbreviated participant identity regression coverage", () => {
  it("matches full surnames and compatible given-name initials in either name order", () => {
    const cases: Array<[string,string]> = [
      ["Mouilleron Salvo M.", "Manuel Mouilleron Salvo"],
      ["Solis Encinas O.A.", "Oliver Andre Solis Encinas"],
      ["Alvarez Valdes L.C.", "Luis Carlos Alvarez Valdes"],
      ["Cina F.", "Cina Federico"],
      ["Basile P.", "Basile Pierluigi"],
      ["Kumstat J.", "Kumstat Jan"],
      ["Landaluce M.", "Landaluce Martin"],
      ["Sakamoto R.", "Sakamoto Rei"],
      ["Rincon D.", "Rincon Daniel"],
      ["Cazaux A.", "Cazaux Arthur"],
      ["Hurrion M.", "Hurrion Millen"],
      ["Korpatsch T.", "Tamara Korpatsch"],
      ["Falkowska W.", "Weronika Falkowska"],
      ["Papamalamis Theo", "Theo Papamalamis"],
    ];
    for (const [observed, canonical] of cases) {
      expect(participantNameMatches(observed, canonical), observed + " -> " + canonical).toBe(true);
    }
  });

  it("does not promote surname-only or incompatible-initial similarities", () => {
    expect(participantNameMatches("De Carvalho Cardoso Alves M.", "Mateus Alves")).toBe(false);
    expect(participantNameMatches("Aguilar F.J.", "Joaquin Aguilar Cardozo")).toBe(false);
    expect(participantNameMatches("Heck X.", "Hunter Heck")).toBe(false);
  });

  it("uses only the canonical profile and its supplied aliases", () => {
    expect(participantNameMatches("Cazaux A.", "Arthur Cazaux", ["Alexandre Cazaux"])).toBe(true);
    expect(participantNameMatches("Moller E.", "Elmer Moller")).toBe(true);
  });
});
