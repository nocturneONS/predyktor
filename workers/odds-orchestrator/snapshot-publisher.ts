export interface SnapshotBucket {
  put(
    key: string,
    value: string,
    options?: { httpMetadata?: { contentType?: string; cacheControl?: string } },
  ): Promise<unknown>;
}

interface SnapshotPayload {
  count: number;
  events: unknown[];
}

interface PublishSnapshotOptions {
  bucket: SnapshotBucket;
  apiBaseUrl: string;
  runKey: string;
  fetcher?: typeof fetch;
  now?: () => Date;
}

async function readPayload(response: Response, label: string): Promise<SnapshotPayload> {
  if (!response.ok) throw new Error(`${label} returned HTTP ${response.status}`);
  const payload = await response.json() as Partial<SnapshotPayload>;
  if (!Array.isArray(payload.events) || !Number.isInteger(payload.count) || payload.count !== payload.events.length) {
    throw new Error(`${label} returned an invalid event payload`);
  }
  return payload as SnapshotPayload;
}

/**
 * Publishes immutable data objects first and switches the public manifest last.
 * Readers therefore see either the previous complete snapshot or the new one.
 */
export async function publishOddsSnapshot(options: PublishSnapshotOptions) {
  const fetcher = options.fetcher ?? fetch;
  const baseUrl = options.apiBaseUrl.replace(/\/+$/, "");
  const safeRunKey = options.runKey.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 100);
  if (!safeRunKey) throw new Error("A non-empty snapshot run key is required");

  const [catalogueResponse, oddsResponse] = await Promise.all([
    fetcher(`${baseUrl}/odds/catalogue?snapshot_run=${encodeURIComponent(safeRunKey)}`, {
      headers: { accept: "application/json" },
      cache: "no-store",
    }),
    fetcher(`${baseUrl}/odds?snapshot_run=${encodeURIComponent(safeRunKey)}`, {
      headers: { accept: "application/json" },
      cache: "no-store",
    }),
  ]);

  const [catalogue, odds] = await Promise.all([
    readPayload(catalogueResponse, "odds catalogue"),
    readPayload(oddsResponse, "live odds"),
  ]);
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
    options.bucket.put(catalogueKey, JSON.stringify(catalogue), immutable),
    options.bucket.put(oddsKey, JSON.stringify(odds), immutable),
  ]);

  const manifest = {
    schema_version: 1,
    run_key: safeRunKey,
    published_at: publishedAt,
    event_count: catalogue.count,
    odds_event_count: odds.count,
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
    files: manifest.files,
  };
}
