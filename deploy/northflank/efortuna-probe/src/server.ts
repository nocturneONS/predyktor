import { createServer } from "node:http";

const API = "https://api.efortuna.pl";
const SPORT_ID = "ufo:sprt:0x";
const PORT = Number(process.env.PORT ?? 8080);
const PROBE_TOKEN = process.env.PROBE_TOKEN ?? "";

function send(res: import("node:http").ServerResponse, status: number, data: unknown) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  res.end(JSON.stringify(data));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");

  if (req.method === "GET" && url.pathname === "/health") {
    return send(res, 200, {
      service: "predyktor-efortuna-northflank-probe",
      status: "ok",
      provider_requests: 0,
      database_access: false,
      writes_enabled: false
    });
  }

  if (req.method !== "POST" || url.pathname !== "/probe") {
    return send(res, 404, { error: "not_found", endpoints: ["GET /health", "POST /probe"] });
  }

  if (!PROBE_TOKEN || req.headers["x-probe-token"] !== PROBE_TOKEN) {
    return send(res, 401, { error: "unauthorized" });
  }

  // Exactly one upstream request per invocation. No retries, loops or DB access.
  try {
    const path = `/offer/structure/api/v1_0/sport/${SPORT_ID}/tournaments?categories=true&timeFilter=today`;
    const response = await fetch(API + path, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130 Safari/537.36",
        Origin: "https://www.efortuna.pl",
        Referer: "https://www.efortuna.pl/"
      },
      signal: AbortSignal.timeout(15000)
    });

    const contentType = response.headers.get("content-type");
    if (!response.ok) {
      // Do not return provider HTML or response bodies to the caller.
      return send(res, 502, {
        provider: "efortuna",
        http_status: response.status,
        content_type: contentType,
        request_count: 1,
        retries: 0
      });
    }

    const payload: unknown = await response.json();
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return send(res, 502, { error: "unexpected_provider_payload", request_count: 1 });
    }

    const data = payload as Record<string, unknown>;
    const tournaments = Array.isArray(data.tournaments) ? data.tournaments : [];
    const categories: Record<string, number> = {};
    for (const item of tournaments) {
      if (!item || typeof item !== "object") continue;
      const category = String((item as Record<string, unknown>).categorySeoName ?? "unknown");
      if (["atp", "wta", "wta-125-x", "atp-challenger"].includes(category)) {
        categories[category] = (categories[category] ?? 0) + 1;
      }
    }

    return send(res, 200, {
      provider: "efortuna",
      endpoint: "tennis-tournament-catalogue",
      http_status: response.status,
      content_type: contentType,
      top_level_keys: Object.keys(data).sort(),
      tournament_count: tournaments.length,
      tennis_category_counts: categories,
      request_count: 1,
      retries: 0,
      database_access: false,
      writes_enabled: false
    });
  } catch (error) {
    return send(res, 502, {
      error: error instanceof Error ? error.message : "provider_request_failed",
      request_count: 1,
      retries: 0
    });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Northflank eFortuna probe listening on ${PORT}`);
});
