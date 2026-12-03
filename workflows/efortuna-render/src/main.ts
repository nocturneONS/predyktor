import { task } from "@renderinc/sdk/workflows";

const API = "https://api.efortuna.pl";
const SPORT_ID = "ufo:sprt:0x";

/**
 * One deliberately bounded connectivity probe:
 * - exactly one provider HTTP request per task run
 * - no retries
 * - no database access
 * - no writes and no scheduled execution
 */
export const efortunaCatalogueProbe = task(
  {
    name: "efortuna-catalogue-probe",
    timeoutSeconds: 45,
    retry: {
      maxRetries: 0,
      waitDurationMs: 1000
    }
  },
  async function efortunaCatalogueProbeTask() {
    const path =
      `/offer/structure/api/v1_0/sport/${SPORT_ID}/tournaments?categories=true&timeFilter=today`;

    const response = await fetch(API + path, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent":
          "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130 Safari/537.36",
        Origin: "https://www.efortuna.pl",
        Referer: "https://www.efortuna.pl/"
      },
      signal: AbortSignal.timeout(15000)
    });

    const contentType = response.headers.get("content-type");
    const body = await response.text();

    if (!response.ok) {
      // Keep response body out of logs/results; geoblock pages may contain noisy HTML.
      throw new Error(
        `eFortuna catalogue request failed: HTTP ${response.status}; content-type=${contentType ?? "unknown"}`
      );
    }

    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch {
      throw new Error(
        `eFortuna returned non-JSON content; content-type=${contentType ?? "unknown"}`
      );
    }

    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new Error("eFortuna returned an unexpected catalogue payload");
    }

    const data = payload as Record<string, unknown>;
    const tournaments = Array.isArray(data.tournaments) ? data.tournaments : [];
    const tennisCategories = tournaments.reduce<Record<string, number>>((acc, item) => {
      if (!item || typeof item !== "object") return acc;
      const category = String(
        (item as Record<string, unknown>).categorySeoName ?? "unknown"
      );
      if (["atp", "wta", "wta-125-x", "atp-challenger"].includes(category)) {
        acc[category] = (acc[category] ?? 0) + 1;
      }
      return acc;
    }, {});

    return {
      provider: "efortuna",
      endpoint: "tennis-tournament-catalogue",
      http_status: response.status,
      content_type: contentType,
      top_level_keys: Object.keys(data).sort(),
      tournament_count: tournaments.length,
      tennis_category_counts: tennisCategories,
      request_count: 1,
      retries: 0,
      database_access: false,
      writes_enabled: false
    };
  }
);

// The Render SDK discovers and registers the exported task definition on startup.
