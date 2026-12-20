import { describe, expect, it } from "vitest";
import { normalizeName, numericOdds, startDate, syncFixture } from "./sync";
import { isEmptyCatalogueError, isFuturePrematchFixture, isSinglesFixture, paginateTournamentPage } from "./index";

describe("eFortuna sync normalization", () => {
  it("normalizes accented player names consistently", () => {
    expect(normalizeName("Jiří Lehečka")).toBe("jiri lehecka");
    expect(normalizeName("  C. Gauff ")).toBe("c gauff");
  });

  it("keeps missing and invalid odds distinct from zero", () => {
    expect(numericOdds("1.875")).toBe(1.875);
    expect(numericOdds(null)).toBeNull();
    expect(numericOdds("suspended")).toBeNull();
  });

  it("converts provider epoch milliseconds to a date", () => {
    expect(startDate(1796299200000).toISOString()).toBe("2026-12-03T12:00:00.000Z");
  });

  it("rejects invalid fixture timestamps", () => {
    expect(() => startDate("not-a-date")).toThrow("invalid startDatetime");
  });

  it("passes Sportradar IDs from nested provider payloads to event resolution", async () => {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const client = {
      query: async (sql: string, values: unknown[] = []) => {
        calls.push({sql,values});
        if (sql.includes("FROM (VALUES")) return {rows:[{id:"event-shared",player_a_id:"canonical-a",player_b_id:"canonical-b",method:"external_event_id"}],rowCount:1};
        if (sql.includes("public.upsert_provider_event_mapping")) return {rows:[{id:"44"}],rowCount:1};
        return {rows:[],rowCount:0};
      },
    } as any;
    const fixture:any = {
      id:"ufo:mtch:test-sr",
      startDatetime:Date.now()+60*60*1000,
      participants:["A. Player","B. Player"],
      raw:{sportradarIds:["77700099"]},
      tournamentName:"Test Challenger",
    };
    await syncFixture(client,fixture,[]);
    const query=calls.find(({sql})=>sql.includes("FROM (VALUES"));
    expect(query?.values[0]).toBe("efortuna");
    expect(query?.values[1]).toEqual(["77700099"]);
  });
});


describe("eFortuna provider payload normalization", () => {
  it("normalizes provider slugs as aliases", () => {
    expect(normalizeName("coco-gauff")).toBe("coco gauff");
  });
});

describe("eFortuna singles fixture eligibility", () => {
  it("accepts exactly two singles participants", () => {
    expect(isSinglesFixture({ name: "Player A - Player B", participants: ["Player A", "Player B"] })).toBe(true);
  });

  it("rejects doubles encoded in fixture or participant names", () => {
    expect(isSinglesFixture({ name: "A / B - C / D", participants: ["A / B", "C / D"] })).toBe(false);
    expect(isSinglesFixture({ name: "Player A - Player B", participants: [{ participantName: "A / B" }, { participantName: "Player B" }] })).toBe(false);
  });
});


describe("eFortuna prematch start-time eligibility", () => {
  const now = Date.parse("2026-12-05T12:00:00Z");
  it("accepts only future fixtures within seven days", () => {
    expect(isFuturePrematchFixture({ startDatetime: "2026-12-06T12:00:00Z" }, now)).toBe(true);
    expect(isFuturePrematchFixture({ startDatetime: "2026-12-12T12:00:00Z" }, now)).toBe(true);
    expect(isFuturePrematchFixture({ startDatetime: "2026-12-13T12:00:01Z" }, now)).toBe(false);
    expect(isFuturePrematchFixture({ startDatetime: "2026-12-05T11:59:59Z" }, now)).toBe(false);
    expect(isFuturePrematchFixture({ startDatetime: "invalid" }, now)).toBe(false);
    expect(isFuturePrematchFixture({}, now)).toBe(false);
  });
});

describe("eFortuna tournament discovery pagination", () => {
  it("returns consecutive pages without overlap", () => {
    const items = ["a", "b", "c", "d", "e"];
    const first = paginateTournamentPage(items, 0, 2);
    const second = paginateTournamentPage(items, first.nextOffset ?? 0, 2);
    const third = paginateTournamentPage(items, second.nextOffset ?? 0, 2);
    expect(first.items).toEqual(["a", "b"]);
    expect(first.hasMore).toBe(true);
    expect(second.items).toEqual(["c", "d"]);
    expect(second.hasMore).toBe(true);
    expect(third.items).toEqual(["e"]);
    expect(third.hasMore).toBe(false);
    expect(third.nextOffset).toBeNull();
  });

  it("caps page size to stay below the Worker subrequest ceiling", () => {
    const page = paginateTournamentPage(Array.from({ length: 40 }, (_, i) => i), 0, 100);
    expect(page.items).toHaveLength(12);
    expect(page.limit).toBe(12);
    expect(page.hasMore).toBe(true);
  });
});


describe("eFortuna player identity synchronization", () => {
  it("adds provider IDs only to existing canonical players and never creates profiles", async () => {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const client = {
      query: async (sql: string, values: unknown[] = []) => {
        calls.push({sql,values});
        if (sql.includes("SELECT pi.player_id,p.normalized_name")) {
          const id = String(values[1]);
          return id === "ufo:plyr:known"
            ? {rows:[{player_id:"canonical-carballes",normalized_name:"roberto carballes baena"}],rowCount:1}
            : {rows:[],rowCount:0};
        }
        if (sql.includes("INSERT INTO tennis_player_provider_ids")) return {rows:[{player_id:"canonical-carballes"}],rowCount:1};
        if (sql.includes("FROM (VALUES")) return {rows:[{id:"event-1",player_a_id:"canonical-carballes",player_b_id:"canonical-other"},],rowCount:1};
        if (sql.includes("public.upsert_provider_event_mapping")) return {rows:[{id:"44"}],rowCount:1};
        return {rows:[],rowCount:0};
      },
    } as any;
    const fixture:any = {
      id:"ufo:mtch:test-1",
      startDatetime:Date.now()+60*60*1000,
      participants:[
        {participantName:"Roberto Carballes Baena",participantId:"ufo:plyr:known"},
        {participantName:"C. Player",participantId:"ufo:plyr:unknown"},
      ],
      sportradarIds:["77700001"],
      tournamentName:"Test Challenger",
    };
    const result = await syncFixture(client,fixture,[]);
    expect(result.status).not.toBe("unresolved_fixture_identity");
    const writes=calls.filter(({sql})=>sql.includes("INSERT INTO tennis_player_provider_ids"));
    expect(writes).toHaveLength(1);
    expect(writes[0].values[0]).toBe("canonical-carballes");
    expect(calls.some(({sql})=>sql.includes("INSERT INTO tennis_players"))).toBe(false);
  });
});

describe("isEmptyCatalogueError", () => {
  it("treats eFortuna 404 'structure not found' on a catalogue as an empty offer", () => {
    expect(isEmptyCatalogueError(new Error("eFortuna HTTP 404 at stage=catalogue:tomorrow path=/offer/structure/api/v1_0/sport/ufo:sprt:0x/tournaments?categories=true&timeFilter=tomorrow cf_ray=x body=Structure with id ufo:sprt:0x not found"))).toBe(true);
  });
  it("keeps other failures fatal", () => {
    expect(isEmptyCatalogueError(new Error("eFortuna HTTP 404 at stage=markets:ufo:mtch:1 path=/x body=Structure with id ufo:sprt:0x not found"))).toBe(false);
    expect(isEmptyCatalogueError(new Error("eFortuna HTTP 503 at stage=catalogue:today path=/x body=busy"))).toBe(false);
    expect(isEmptyCatalogueError(new Error("eFortuna HTTP 404 at stage=catalogue:today path=/x body=Not Found"))).toBe(false);
  });
});
