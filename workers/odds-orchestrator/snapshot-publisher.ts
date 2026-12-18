export interface SnapshotBucket {
  get?(key: string): Promise<{ text(): Promise<string> } | null>;
  put(
    key: string,
    value: string,
    options?: { httpMetadata?: { contentType?: string; cacheControl?: string } },
  ): Promise<unknown>;
}

interface SnapshotPayload {
  count: number;
  events: any[];
}

interface MatchIntelligencePayload {
  generated_at: string;
  count: number;
  events: Record<string, unknown>;
}

interface PublishSnapshotOptions {
  bucket: SnapshotBucket;
  cataloguePayload?: SnapshotPayload;
  oddsPayload?: SnapshotPayload;
  /** Legacy public URL; used only while the private object does not exist yet. */
  matchIntelligenceUrl?: string;
  /** Private bucket key written by the pipeline (OT-01). Preferred. */
  matchIntelligenceKey?: string;
  runKey: string;
  fetcher?: typeof fetch;
  now?: () => Date;
}

function validatePayload(payload: Partial<SnapshotPayload> | undefined, label: string): SnapshotPayload {
  if (!payload || !Array.isArray(payload.events) || !Number.isInteger(payload.count) || payload.count !== payload.events.length) {
    throw new Error(`${label} returned an invalid event payload`);
  }
  return payload as SnapshotPayload;
}

function validateMatchIntelligence(payload: Partial<MatchIntelligencePayload>): MatchIntelligencePayload {
  if (!payload.generated_at || !Number.isInteger(payload.count)
      || !payload.events || typeof payload.events !== "object" || Array.isArray(payload.events)
      || payload.count !== Object.keys(payload.events).length) {
    throw new Error("match intelligence returned an invalid event payload");
  }
  return payload as MatchIntelligencePayload;
}

async function readMatchIntelligence(response: Response): Promise<MatchIntelligencePayload> {
  if (!response.ok) throw new Error(`match intelligence returned HTTP ${response.status}`);
  return validateMatchIntelligence(await response.json() as Partial<MatchIntelligencePayload>);
}

/**
 * Publishes immutable data objects first and switches the public manifest last.
 * Player intelligence is prepared by the private CSV pipeline and joined to the
 * canonical catalogue here, so the public catalogue is one self-contained JSON.
 */
export async function publishOddsSnapshot(options: PublishSnapshotOptions) {
  const safeRunKey = options.runKey.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 100);
  if (!safeRunKey) throw new Error("A non-empty snapshot run key is required");
  if (!options.matchIntelligenceUrl && !options.matchIntelligenceKey) {
    throw new Error("A match intelligence source is required");
  }

  // Both odds payloads are prepared directly from Neon by the private
  // orchestrator. Never call the public Worker's retired /odds endpoints.
  const catalogue = validatePayload(options.cataloguePayload, "odds catalogue");
  const odds = validatePayload(options.oddsPayload, "live odds");
  let intelligence: MatchIntelligencePayload | null = null;
  if (options.matchIntelligenceKey && options.bucket.get) {
    const object = await options.bucket.get(options.matchIntelligenceKey);
    if (object) intelligence = validateMatchIntelligence(JSON.parse(await object.text()));
  }
  if (!intelligence) {
    if (!options.matchIntelligenceUrl) throw new Error("match intelligence is missing from the private bucket");
    const url = options.matchIntelligenceUrl;
    const intelligenceResponse = await (options.fetcher ?? fetch)(
      `${url}${url.includes("?") ? "&" : "?"}snapshot_run=${encodeURIComponent(safeRunKey)}`,
      { headers: { accept: "application/json" }, cache: "no-store" },
    );
    intelligence = await readMatchIntelligence(intelligenceResponse);
  }

  const enrichedCatalogue = {
    ...catalogue,
    events: catalogue.events.map((event: any) => ({
      ...event,
      match_intelligence: intelligence.events[String(event.event_id)] ?? null,
    })),
  };

  const publishedAt = (options.now?.() ?? new Date()).toISOString();
  const prefix = `snapshots/${safeRunKey}`;
  const catalogueKey = `${prefix}/catalogue.json`;
  const oddsKey = `${prefix}/odds.json`;
  const immutable = {
    httpMetadata: {
      contentType: "application/json; charset=utf-8",
      cacheControl: "public, max-age=31536000, immutable",
    },
  };

  await Promise.all([
    options.bucket.put(catalogueKey, JSON.stringify(enrichedCatalogue), immutable),
    options.bucket.put(oddsKey, JSON.stringify(odds), immutable),
  ]);

  const manifest = {
    schema_version: 1,
    run_key: safeRunKey,
    published_at: publishedAt,
    event_count: catalogue.count,
    odds_event_count: odds.count,
    match_intelligence_generated_at: intelligence.generated_at,
    match_intelligence_event_count: intelligence.count,
    files: {
      catalogue: catalogueKey,
      odds: oddsKey,
    },
  };

  // This is the single atomic pointer switch. Do not move it before both data files.
  await options.bucket.put("current/manifest.json", JSON.stringify(manifest), {
    httpMetadata: {
      contentType: "application/json; charset=utf-8",
      cacheControl: "public, max-age=5, stale-while-revalidate=15",
    },
  });

  return {
    run_key: safeRunKey,
    published_at: publishedAt,
    event_count: catalogue.count,
    odds_event_count: odds.count,
    match_intelligence_event_count: intelligence.count,
    match_intelligence_generated_at: intelligence.generated_at,
    files: manifest.files,
  };
}
