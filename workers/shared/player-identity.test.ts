import { describe, expect, it, vi } from "vitest";
import { contextualPlayerNameScore, fullNameTokenSignature, initialSurnameKey, normalizePlayerIdentityName, isGenericPlayerPlaceholder, playerNameMatchScore, resolveCanonicalPlayer, rotations, tryResolveCanonicalPlayer } from "./player-identity";

describe("shared player identity name matching", () => {
  it("normalizes accents, punctuation and whitespace", () => {
    expect(normalizePlayerIdentityName("  Jiří   Lehečka ")).toBe("jiri lehecka");
    expect(normalizePlayerIdentityName("Falei A.")).toBe("falei a");
    expect(normalizePlayerIdentityName("Đoković")).toBe("djokovic");
    expect(normalizePlayerIdentityName("Łukasz Kubot")).toBe("lukasz kubot");
    expect(normalizePlayerIdentityName("Jørgen")).toBe("jorgen");
  });

  it("recognizes surname plus initial in either provider order", () => {
    expect(initialSurnameKey(normalizePlayerIdentityName("Falei A."))).toEqual({ initial: "a", surname: "falei" });
    expect(initialSurnameKey(normalizePlayerIdentityName("Oz I."))).toEqual({ initial: "i", surname: "oz" });
    expect(initialSurnameKey(normalizePlayerIdentityName("Coco Gauff"))).toBeNull();
  });

  it("matches bookmaker surname-initial aliases to the full canonical name", () => {
    expect(playerNameMatchScore(
      normalizePlayerIdentityName("Simundza J."),
      normalizePlayerIdentityName("Josip Simundza"),
    )).toBe(1);
    expect(playerNameMatchScore(
      normalizePlayerIdentityName("Pantaratorn K."),
      normalizePlayerIdentityName("Kunan Pantaratorn"),
    )).toBe(1);
    expect(playerNameMatchScore(
      normalizePlayerIdentityName("J. Simundza"),
      normalizePlayerIdentityName("Josip Simundza"),
    )).toBe(1);
  });

  it("uses partial full-name overlap only as a contextual score", () => {
    expect(contextualPlayerNameScore(
      "Joao Goncalves Ceolin",
      "Goncalves Ceolin Joao Vitor",
    )).toBe(0.75);
    expect(contextualPlayerNameScore(
      "Goncalves Ceolin J.V.",
      "Goncalves Ceolin Joao Vitor",
    )).toBe(1);
    expect(contextualPlayerNameScore("Joao Ceolin", "Joao Silva")).toBe(0);
  });

  it("generates alternate full-name orders without duplicates", () => {
    expect(rotations(normalizePlayerIdentityName("Zhang Shuai"))).toEqual(["zhang shuai", "shuai zhang"]);
  });

  it("produces the same sorted advisory-lock keys for reversed full names", () => {
    expect(rotations(normalizePlayerIdentityName("Isaac Nortey")).sort())
      .toEqual(rotations(normalizePlayerIdentityName("Nortey Isaac")).sort());
  });

  it("rejects generic bookmaker placeholders as player identities", () => {
    expect(isGenericPlayerPlaceholder("Typ A")).toBe(true);
    expect(isGenericPlayerPlaceholder("Player B")).toBe(true);
    expect(isGenericPlayerPlaceholder("Winner")).toBe(true);
    expect(isGenericPlayerPlaceholder("C. Alcaraz")).toBe(false);
    expect(isGenericPlayerPlaceholder("Carlos Alcaraz")).toBe(false);
  });
});


describe("strict canonical player resolution", () => {
  it("refuses generic bookmaker placeholders before any database lookup", async () => {
    const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    const client = { query } as any;
    await expect(resolveCanonicalPlayer(client, {
      name: "Typ A",
      provider: "efortuna",
      createIfMissing: true,
    })).rejects.toThrow("generic bookmaker placeholder");
    expect(query).not.toHaveBeenCalled();
  });

  it("prefers a complete canonical name over an abbreviated duplicate in the same fixture context", async () => {
    const client = {
      query: async (sql: string) => {
        if (sql.includes("FROM tennis_events e")) {
          return { rows: [
            {
              player_id: "complete-joao",
              normalized_name: "goncalves ceolin joao vitor",
              tournament_name: "Rio de Janeiro, kwalifikacje",
              competition_label: "CHALLENGER",
            },
            {
              player_id: "abbreviated-joao",
              normalized_name: "goncalves ceolin j v",
              tournament_name: "Rio de Janeiro (BRA) - kwalifikacje",
              competition_label: "challenger",
            },
          ], rowCount: 2 };
        }
        return { rows: [], rowCount: 0 };
      },
    } as any;

    const resolved = await resolveCanonicalPlayer(client, {
      name: "Goncalves Ceolin J.V.",
      provider: "betclic",
      createIfMissing: false,
      contextualOpponentId: "canonical-breno",
      scheduledAt: "2026-12-06T13:00:00.000Z",
      tournamentName: "Rio de Janeiro - kwalifikacje",
      competitionLabel: "CHALLENGER",
    });
    expect(resolved).toBe("complete-joao");
  });

  it("allows existing STS provider IDs to resolve established profiles without archive IDs", async () => {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const client = {
      query: async (sql: string, values: unknown[] = []) => {
        calls.push({ sql, values });
        if (sql.includes("SELECT pi.player_id,p.normalized_name")) {
          return { rows: [{ player_id: "canonical-sts-player", normalized_name: "rafael tosetto" }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    } as any;

    const resolved = await resolveCanonicalPlayer(client, {
      name: "Rafael Tosetto",
      provider: "sts",
      providerPlayerId: "sts-123",
      createIfMissing: false,
    });

    expect(resolved).toBe("canonical-sts-player");
    const lookup = calls.find(({ sql }) => sql.includes("SELECT pi.player_id,p.normalized_name"));
    expect(lookup?.sql).toContain("$4::boolean OR public.tennis_player_has_archive_identity");
    expect(lookup?.values).toEqual(["sts", "sts-123", false, true]);
  });

  it("links an STS full name with middle initials to one exact provider-backed token-set profile", async () => {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const client = {
      query: async (sql: string, values: unknown[] = []) => {
        calls.push({sql,values});
        if (sql.includes("exact_middle_initial_provider_match")) {
          expect(values).toEqual([["d","dev","prajwal","s"],"sts","24806"]);
          return {rows:[{id:"betfan-prajwal"}],rowCount:1};
        }
        if (sql.includes("SELECT pi.player_id,p.normalized_name")) return {rows:[],rowCount:0};
        if (sql.includes("INSERT INTO tennis_player_provider_ids")) {
          return {rows:[{player_id:"betfan-prajwal"}],rowCount:1};
        }
        return {rows:[],rowCount:0};
      },
    } as any;

    const resolved = await resolveCanonicalPlayer(client, {
      name:"Dev S D Prajwal",
      provider:"sts",
      providerPlayerId:"24806",
      createIfMissing:false,
    });

    expect(resolved).toBe("betfan-prajwal");
    const link = calls.find(({sql}) => sql.includes("INSERT INTO tennis_player_provider_ids"));
    expect(link?.values.slice(0,3)).toEqual(["betfan-prajwal","sts","24806"]);
    expect(calls.some(({sql}) => sql.includes("INSERT INTO tennis_players"))).toBe(false);
  });

  it("allows STS rotated aliases to resolve established profiles without archive IDs", async () => {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const client = {
      query: async (sql: string, values: unknown[] = []) => {
        calls.push({ sql, values });
        if (sql.includes("a.normalized_alias = ANY")) {
          return { rows: [{ player_id: "canonical-sts-player", normalized_name: "rafael tosetto" }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    } as any;

    const resolved = await resolveCanonicalPlayer(client, {
      name: "Tosetto Rafael",
      provider: "sts",
      createIfMissing: false,
    });

    expect(resolved).toBe("canonical-sts-player");
    const lookup = calls.find(({ sql }) => sql.includes("a.normalized_alias = ANY"));
    expect(lookup?.sql).toContain("$3::boolean OR public.tennis_player_has_archive_identity");
    expect(lookup?.values).toEqual([["tosetto rafael", "rafael tosetto"], false, true]);
  });

  it("resolves an eFortuna provider ID with initials against an archive-backed canonical name", async () => {
    const calls: Array<{sql:string;values:unknown[]}> = [];
    const client = {
      query: async (sql:string, values:unknown[] = []) => {
        calls.push({sql,values});
        if (sql.includes("SELECT pi.player_id,p.normalized_name")) {
          return {rows:[{player_id:"archive-monnot",normalized_name:"amandine monnot"}],rowCount:1};
        }
        if (sql.includes("INSERT INTO tennis_player_provider_ids")) {
          return {rows:[{player_id:"archive-monnot"}],rowCount:1};
        }
        return {rows:[],rowCount:0};
      },
    } as any;
    const resolved = await resolveCanonicalPlayer(client,{
      name:"Monnot A.",provider:"efortuna",providerPlayerId:"ufo:plyr:monnot",createIfMissing:false,
    });
    expect(resolved).toBe("archive-monnot");
    const lookup=calls.find(({sql})=>sql.includes("SELECT pi.player_id,p.normalized_name"));
    expect(lookup?.values).toEqual(["efortuna","ufo:plyr:monnot",false,false]);
  });

  it("resolves an abbreviated eFortuna name to one archive-backed profile when its provider ID is new", async () => {
    const calls: Array<{sql:string;values:unknown[]}> = [];
    const client = {
      query: async (sql:string, values:unknown[] = []) => {
        calls.push({sql,values});
        if (sql.includes("regexp_split_to_array(normalized_name")) {
          return {rows:[{id:"archive-monnot",normalized_name:"amandine monnot"}],rowCount:1};
        }
        if (sql.includes("INSERT INTO tennis_player_provider_ids")) {
          return {rows:[{player_id:"archive-monnot"}],rowCount:1};
        }
        return {rows:[],rowCount:0};
      },
    } as any;
    const resolved = await resolveCanonicalPlayer(client,{
      name:"Monnot A.",provider:"efortuna",providerPlayerId:"ufo:plyr:monnot-new",createIfMissing:false,
    });
    expect(resolved).toBe("archive-monnot");
    expect(calls.some(({sql})=>sql.includes("INSERT INTO tennis_players"))).toBe(false);
    expect(calls.some(({sql})=>sql.includes("regexp_split_to_array(normalized_name"))).toBe(true);
  });

  it("uses opponent, tournament and start-time context to resolve a shortened canonical name", async () => {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const client = {
      query: async (sql: string, values: unknown[] = []) => {
        calls.push({ sql, values });
        if (sql.includes("FROM tennis_events e")) {
          return { rows: [{
            player_id: "canonical-joao",
            normalized_name: "goncalves ceolin joao vitor",
            tournament_name: "Rio de Janeiro, kwalifikacje",
            competition_label: "CHALLENGER",
          }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    } as any;

    const resolved = await resolveCanonicalPlayer(client, {
      name: "Joao Goncalves Ceolin",
      provider: "betclic",
      createIfMissing: false,
      contextualOpponentId: "canonical-breno",
      scheduledAt: "2026-12-06T13:00:00.000Z",
      tournamentName: "Rio de Janeiro (BRA) - kwalifikacje",
      competitionLabel: "CHALLENGER",
      sourceContext: { betclic_opponent_name: "Breno Braga" },
    });

    expect(resolved).toBe("canonical-joao");
    const contextualQuery = calls.find(({ sql }) => sql.includes("FROM tennis_events e"));
    expect(contextualQuery?.values[0]).toBe("canonical-breno");
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_player_identity_review"))).toBe(false);
  });

  it("takes transaction-scoped identity locks before resolving or creating", async () => {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const client = {
      query: async (sql: string, values: unknown[] = []) => {
        calls.push({ sql, values });
        return { rows: [], rowCount: 0 };
      },
    } as any;

    await expect(resolveCanonicalPlayer(client, {
      name: "Isaac Nortey",
      provider: "betfan",
      createIfMissing: false,
    })).rejects.toThrow(/Refusing to create a provisional betfan player identity/);

    const lockCalls = calls.filter(({ sql }) => sql.includes("pg_advisory_xact_lock"));
    expect(lockCalls).toHaveLength(2);
    expect(lockCalls.map(({ values }) => values[1])).toEqual(["isaac nortey", "nortey isaac"]);
    expect(calls.indexOf(lockCalls[0])).toBeLessThan(calls.findIndex(({ sql }) => sql.includes("a.normalized_alias=$1 AND a.provider=$2")));
  });

  it("refuses to create an unknown provider player when createIfMissing is false", async () => {
    const calls: string[] = [];
    const client = {
      query: async (sql: string) => {
        calls.push(sql);
        return { rows: [], rowCount: 0 };
      },
    } as any;

    await expect(resolveCanonicalPlayer(client, {
      name: "Unknown Betclic Player",
      provider: "betclic",
      createIfMissing: false,
    })).rejects.toThrow(/Refusing to create a provisional betclic player identity/);

    expect(calls.some(sql => sql.includes("INSERT INTO tennis_players"))).toBe(false);
    expect(calls.some(sql => sql.includes("INSERT INTO tennis_player_aliases"))).toBe(false);
    expect(calls.some(sql => sql.includes("INSERT INTO tennis_player_identity_review"))).toBe(true);
  });

  it("never creates a canonical player from a bookmaker even when explicitly requested", async () => {
    const calls: string[] = [];
    const client = {
      query: async (sql: string) => {
        calls.push(sql);
        return { rows: [], rowCount: 0 };
      },
    } as any;

    await expect(resolveCanonicalPlayer(client, {
      name: "Unknown STS Player",
      provider: "sts",
      createIfMissing: true,
    })).rejects.toThrow(/Refusing to create a provisional sts player identity/);

    expect(calls.some(sql => sql.includes("INSERT INTO tennis_players"))).toBe(false);
    expect(calls.some(sql => sql.includes("INSERT INTO tennis_player_identity_review"))).toBe(true);
  });

  it("refuses to create an unresolved abbreviated player even when creation is normally allowed", async () => {
    const calls: string[] = [];
    const client = {
      query: async (sql: string) => {
        calls.push(sql);
        return { rows: [], rowCount: 0 };
      },
    } as any;

    await expect(resolveCanonicalPlayer(client, {
      name: "Simundza J.",
      provider: "superbet",
    })).rejects.toThrow(/Refusing to create a provisional superbet player identity/);

    expect(calls.some(sql => sql.includes("INSERT INTO tennis_players"))).toBe(false);
    expect(calls.some(sql => sql.includes("INSERT INTO tennis_player_aliases"))).toBe(false);
    expect(calls.some(sql => sql.includes("INSERT INTO tennis_player_identity_review"))).toBe(true);
  });

  it("prefers an exact provider alias over another provider's rotated alias", async () => {
    const calls: string[] = [];
    const reviewInsert: unknown[][] = [];
    const client = {
      query: async (sql: string, values: unknown[] = []) => {
        calls.push(sql);
        if (sql.includes("a.normalized_alias=$1 AND a.provider=$2")) {
          return { rows: [{ player_id: "8e4e5efb-2319-4353-8e0f-a6351f631152" }], rowCount: 1 };
        }
        if (sql.includes("INSERT INTO tennis_player_identity_review")) reviewInsert.push(values);
        return { rows: [], rowCount: 0 };
      },
    } as any;

    const resolved = await resolveCanonicalPlayer(client, {
      name: "Yan Cheng Chen",
      provider: "betfan",
      createIfMissing: false,
      sourceContext: { betfan_event_id: "43920334" },
    });

    expect(resolved).toBe("8e4e5efb-2319-4353-8e0f-a6351f631152");
    expect(reviewInsert).toHaveLength(0);
    expect(calls.some(sql => sql.includes("a.normalized_alias = ANY"))).toBe(false);
  });

  it("relinks a stale abbreviated provider ID to the matching full canonical player", async () => {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const client = {
      query: async (sql: string, values: unknown[] = []) => {
        calls.push({ sql, values });
        if (sql.includes("SELECT pi.player_id,p.normalized_name")) {
          return { rows: [{ player_id: "stale-abbreviated-player", normalized_name: "mchugh a" }], rowCount: 1 };
        }
        if (sql.includes("a.normalized_alias=$1 AND a.provider=$2")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("a.normalized_alias=$1 AND a.status='confirmed'")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("SELECT id,normalized_name FROM tennis_players")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("a.normalized_alias = ANY")) {
          return { rows: [{ player_id: "canonical-aidan-mchugh", normalized_name: "aidan mchugh" }], rowCount: 1 };
        }
        if (sql.includes("INSERT INTO tennis_player_provider_ids")) {
          return { rows: [{ player_id: "canonical-aidan-mchugh" }], rowCount: 1 };
        }
        return { rows: [], rowCount: 1 };
      },
    } as any;

    const resolved = await resolveCanonicalPlayer(client, {
      name: "Aidan McHugh",
      provider: "efortuna",
      providerPlayerId: "provider-player-123",
      createIfMissing: false,
    });

    expect(resolved).toBe("canonical-aidan-mchugh");
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_player_aliases") && sql.includes("SELECT $1,alias"))).toBe(true);
    expect(calls.some(({ sql }) => sql.includes("DELETE FROM tennis_player_aliases WHERE player_id=$1 AND provider=$2"))).toBe(true);
    const providerUpsert = calls.find(({ sql }) => sql.includes("INSERT INTO tennis_player_provider_ids"));
    expect(providerUpsert?.values[0]).toBe("canonical-aidan-mchugh");
    expect(providerUpsert?.values[6]).toBe(true);
  });

  it("persists ambiguous rotated aliases for manual review when no exact provider alias exists", async () => {
    const reviewInsert: unknown[][] = [];
    const client = {
      query: async (sql: string, values: unknown[] = []) => {
        if (sql.includes("a.normalized_alias = ANY")) {
          return { rows: [
            { player_id: "4190dcef-0b1f-4fb8-beab-e7475ad8e65a" },
            { player_id: "8e4e5efb-2319-4353-8e0f-a6351f631152" },
          ], rowCount: 2 };
        }
        if (sql.includes("INSERT INTO tennis_player_identity_review")) reviewInsert.push(values);
        return { rows: [], rowCount: 0 };
      },
    } as any;

    await expect(resolveCanonicalPlayer(client, {
      name: "Yan Cheng Chen",
      provider: "betfan",
      createIfMissing: false,
      sourceContext: { betfan_event_id: "43920334" },
    })).rejects.toThrow(/ambiguous canonical player match/);

    expect(reviewInsert).toHaveLength(1);
    expect(JSON.parse(String(reviewInsert[0][4]))).toEqual([
      "4190dcef-0b1f-4fb8-beab-e7475ad8e65a",
      "8e4e5efb-2319-4353-8e0f-a6351f631152",
    ]);
    expect(JSON.parse(String(reviewInsert[0][5]))).toMatchObject({
      betfan_event_id: "43920334",
      reason: "ambiguous canonical player match",
    });
  });
});


describe("safe canonical player resolution", () => {
  it("returns null for an explicitly unresolved identity and preserves the review record", async () => {
    const calls: string[] = [];
    const client = {
      query: async (sql: string) => {
        calls.push(sql);
        return { rows: [], rowCount: 0 };
      },
    } as any;
    const result = await tryResolveCanonicalPlayer(client, {
      name: "Unlisted Player",
      provider: "betclic",
      createIfMissing: false,
    });
    expect(result).toBeNull();
    expect(calls.some(sql => sql.includes("INSERT INTO tennis_player_identity_review"))).toBe(true);
    expect(calls.some(sql => sql.includes("INSERT INTO tennis_players"))).toBe(false);
  });

  it("does not swallow database errors", async () => {
    const client = {
      query: async () => { throw new Error("database connection lost"); },
    } as any;
    await expect(tryResolveCanonicalPlayer(client, {
      name: "Known Player",
      provider: "betclic",
      createIfMissing: false,
    })).rejects.toThrow("database connection lost");
  });
});


describe("continuous exact full-name duplicate reconciliation", () => {
  it("automatically merges all active profiles with the same complete token set before provider resolution", async () => {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const client = {
      query: async (sql: string, values: unknown[] = []) => {
        calls.push({ sql, values });
        if (sql.includes("FROM tennis_players p") && sql.includes("ARRAY(")) {
          return { rows: [{ id: "archive-canonical" }, { id: "efortuna-duplicate" }], rowCount: 2 };
        }
        if (sql.includes("to_regprocedure('public.merge_exact_name_player_duplicates_for_provider")) {
          return { rows: [{ available: true }], rowCount: 1 };
        }
        if (sql.includes("SELECT public.merge_exact_name_player_duplicates_for_provider")) {
          expect(values).toEqual([["archive-canonical", "efortuna-duplicate"], "efortuna"]);
          return { rows: [{ player_id: "archive-canonical" }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    } as any;

    expect(fullNameTokenSignature("Karan Singh")).toBe("karan singh");
    expect(fullNameTokenSignature("Singh Karan")).toBe("karan singh");
    expect(fullNameTokenSignature("K. Singh")).toBeNull();
    expect(fullNameTokenSignature("Bruno Bruno Vieira")).toBe("bruno bruno vieira");
    expect(fullNameTokenSignature("Bruno Vieira")).not.toBe(fullNameTokenSignature("Bruno Bruno Vieira"));
    expect(fullNameTokenSignature("Tiantsoa Rakotomanga Rajaonah"))
      .toBe(fullNameTokenSignature("Rajaonah Tiantsoa Rakotomanga"));

    const resolved = await resolveCanonicalPlayer(client, {
      name: "Singh Karan",
      provider: "efortuna",
      providerPlayerId: "ef-123",
      createIfMissing: false,
    });

    expect(resolved).toBe("archive-canonical");
    const mergeCall = calls.find(({ sql }) => sql.includes("SELECT public.merge_exact_name_player_duplicates_for_provider"));
    expect(mergeCall?.values[0]).toEqual(["archive-canonical", "efortuna-duplicate"]);
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_player_identity_review"))).toBe(false);
  });

  it("fails closed and records review when duplicate profiles exist before merge migration is installed", async () => {
    const calls: string[] = [];
    const client = {
      query: async (sql: string) => {
        calls.push(sql);
        if (sql.includes("FROM tennis_players p") && sql.includes("ARRAY(")) {
          return { rows: [{ id: "profile-a" }, { id: "profile-b" }], rowCount: 2 };
        }
        if (sql.includes("to_regprocedure('public.merge_exact_name_player_duplicates_for_provider")) {
          return { rows: [{ available: false }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    } as any;

    await expect(resolveCanonicalPlayer(client, {
      name: "Perez Brandon",
      provider: "efortuna",
      createIfMissing: false,
    })).rejects.toThrow(/exact full-name duplicate profiles require the merge-guard migration/);

    expect(calls.some(sql => sql.includes("INSERT INTO tennis_player_identity_review"))).toBe(true);
    expect(calls.some(sql => sql.includes("INSERT INTO tennis_players"))).toBe(false);
  });
});


describe("Betfan provider player-name disambiguators", () => {
  it("removes an uppercase country tag before exact identity lookup", async () => {
    const { normalizeProviderPlayerIdentityName } = await import("./player-identity");
    expect(normalizeProviderPlayerIdentityName("Karan (IND) Singh", "betfan")).toBe("karan singh");
  });

  it("removes a four-digit birth year before exact identity lookup", async () => {
    const { normalizeProviderPlayerIdentityName } = await import("./player-identity");
    expect(normalizeProviderPlayerIdentityName("Kenta (2004) Miyoshi", "betfan")).toBe("kenta miyoshi");
  });

  it("does not apply Betfan-specific metadata stripping to other providers", async () => {
    const { normalizeProviderPlayerIdentityName } = await import("./player-identity");
    expect(normalizeProviderPlayerIdentityName("Karan (IND) Singh", "sts")).toBe("karan ind singh");
  });

  it("preserves mixed-case and ordinary parenthetical name parts", async () => {
    const { normalizeProviderPlayerIdentityName } = await import("./player-identity");
    expect(normalizeProviderPlayerIdentityName("Karan (Ind) Singh", "betfan")).toBe("karan ind singh");
    expect(normalizeProviderPlayerIdentityName("Karan (Jr) Singh", "betfan")).toBe("karan jr singh");
  });
});


describe("STS confirmed provider alias resolution", () => {
  it("allows an exact confirmed STS alias to resolve a non-provisional profile without archive history", async () => {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const client = {
      query: async (sql: string, values: unknown[] = []) => {
        calls.push({ sql, values });
        if (sql.includes("a.normalized_alias=$1 AND a.provider=$2")) {
          return { rows: [{ player_id: "canonical-sts-player", normalized_name: "pieleanu rares teodor" }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    } as any;

    const resolved = await resolveCanonicalPlayer(client, {
      name: "Pieleanu Rares Teodor",
      provider: "sts",
      providerPlayerId: "24645",
      createIfMissing: false,
    });

    expect(resolved).toBe("canonical-sts-player");
    const exactTokenLookup = calls.find(({ sql }) => sql.includes("ARRAY("));
    expect(exactTokenLookup?.values[2]).toBe(true);
    const aliasLookup = calls.find(({ sql }) => sql.includes("a.normalized_alias=$1 AND a.provider=$2"));
    expect(aliasLookup?.values).toEqual(["pieleanu rares teodor", "sts", false, true]);
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_player_provider_ids"))).toBe(true);
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_player_identity_review"))).toBe(false);
  });

  it("does not grant the archive-gate exception to other bookmaker providers", async () => {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const client = {
      query: async (sql: string, values: unknown[] = []) => {
        calls.push({ sql, values });
        return { rows: [], rowCount: 0 };
      },
    } as any;

    await expect(resolveCanonicalPlayer(client, {
      name: "Unknown Player",
      provider: "betclic",
      createIfMissing: false,
    })).rejects.toThrow(/no canonical player match/);

    const aliasLookup = calls.find(({ sql }) => sql.includes("a.normalized_alias=$1 AND a.provider=$2"));
    expect(aliasLookup?.values[3]).toBe(false);
  });
});


describe("historical archive identity gate", () => {
  it("restricts every non-creating canonical candidate query to archive-backed profiles", async () => {
    const calls: string[] = [];
    const client = {
      query: async (sql: string) => {
        calls.push(sql);
        return { rows: [], rowCount: 0 };
      },
    } as any;

    await expect(resolveCanonicalPlayer(client, {
      name: "Unknown Historical Candidate",
      provider: "sts",
      providerPlayerId: "sts-player-unknown",
      createIfMissing: false,
    })).rejects.toThrow(/Refusing to create a provisional sts player identity/);

    const playerCandidateQueries = calls.filter(sql =>
      sql.includes("FROM tennis_players") || sql.includes("JOIN tennis_players")
    );
    expect(playerCandidateQueries.length).toBeGreaterThan(0);
    expect(playerCandidateQueries.every(sql =>
      sql.includes("public.tennis_player_has_archive_identity")
    )).toBe(true);
    expect(calls.some(sql => sql.includes("INSERT INTO tennis_players"))).toBe(false);
    expect(calls.some(sql => sql.includes("INSERT INTO tennis_player_identity_review"))).toBe(true);
  });
});
