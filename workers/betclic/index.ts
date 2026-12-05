import { discoverMatches, fetchMatchMarkets, BETCLIC_MARKET_CODES, type BetclicEnv } from "./client";

interface Env extends BetclicEnv {
  BETCLIC_ENABLED?: string;
}
const SERVICE = "predyktor-betclic-ingest";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
function horizon(value: string | null): number {
  const parsed = Number(value ?? 48);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 168) throw new Error("horizon_hours must be an integer from 1 to 168");
  return parsed;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const requestId = request.headers.get("cf-ray") ?? crypto.randomUUID();
    try {
      if (request.method !== "GET") return json({ service: SERVICE, error: "method_not_allowed" }, 405);

      if (url.pathname === "/health") {
        return json({
          service: SERVICE,
          provider: "betclic",
          status: "ok",
          mode: "read_only_probe",
          enabled: env.BETCLIC_ENABLED === "true",
          locale: env.BETCLIC_LOCALE || "pl",
          app_version: env.BETCLIC_APP_VERSION || "10.8.1-0",
          regulation: "PL",
          regulator_zone: "PL",
          api_host: "offering.begmedia.com",
          gateway_vpc_configured: Boolean(env.EGRESS),
          execution_placement: request.headers.get("cf-placement"),
          methods: ["GetMatchesBySportWithNotifications", "GetMatchWithNotification"],
          market_codes: BETCLIC_MARKET_CODES,
          writes_enabled: false,
        });
      }

      if (url.pathname === "/transport") {
        const started = Date.now();
        const response = await env.EGRESS.fetch("https://offering.begmedia.com/", {
          method: "GET",
          headers: {
            accept: "*/*",
            "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36",
            origin: "https://www.betclic.pl",
            referer: "https://www.betclic.pl/",
            "accept-language": "pl-PL",
          },
          signal: AbortSignal.timeout(10_000),
        });
        const body = await response.text();
        return json({
          provider: "betclic",
          transport_probe: true,
          status: response.status,
          ok: response.ok,
          elapsed_ms: Date.now() - started,
          headers: Object.fromEntries(["content-type", "server", "via", "x-cache", "x-amz-cf-pop", "x-correlation-id"].map(name => [name, response.headers.get(name)])),
          body_preview: body.slice(0, 400),
        });
      }

      if (url.pathname === "/discover") {
        const hours = horizon(url.searchParams.get("horizon_hours"));
        const result = await discoverMatches(env, hours);
        return json({
          service: SERVICE,
          provider: "betclic",
          locale: env.BETCLIC_LOCALE || "pl",
          horizon_hours: hours,
          pages_requested: result.pages,
          source_total: result.sourceTotal,
          raw_matches: result.rawMatchCount,
          discovered: result.matches.length,
          events: result.matches.map(match => ({
            event_id: match.id,
            start: match.startDatetime,
            name: match.name,
            home: match.home,
            away: match.away,
            names: match.participants,
            category_id: "tennis",
            category_name: "Tennis",
            tournament_id: match.competitionId,
            tournament_name: match.competitionName,
            is_live: match.isLive,
          })),
        });
      }

      if (url.pathname === "/preview") {
        const hours = horizon(url.searchParams.get("horizon_hours"));
        const rawId = url.searchParams.get("event_id");
        const includePast = url.searchParams.get("include_past") === "true";
        const limit = Number(url.searchParams.get("limit") ?? 1);
        if (!Number.isInteger(limit) || limit < 1 || limit > 3) return json({ error: "limit must be 1..3" }, 400);
        let matches;
        if (rawId) {
          const discovered = await discoverMatches(env, 168, true);
          matches = discovered.matches.filter(match => match.id === rawId);
          if (!matches.length) return json({ service: SERVICE, error: "event_not_found_in_current_tennis_feed", event_id: rawId }, 404);
        } else {
          matches = (await discoverMatches(env, hours, includePast)).matches.slice(0, limit);
        }

        const events = [];
        for (const match of matches.slice(0, limit)) {
          const queries = await fetchMatchMarkets(env, match.id, true);
          events.push({
            event_id: match.id,
            name: match.name,
            start: match.startDatetime,
            tournament: match.competitionName,
            market_queries: queries.map(query => ({
              market_code: query.marketCode,
              error: query.error ?? null,
              diagnostics: query.diagnostics ?? null,
              markets: query.markets.length,
              outcomes: query.markets.reduce((sum, market) => sum + market.outcomes.length, 0),
              sample: query.markets.slice(0, 12).map(market => ({
                market_id: market.id,
                market_type_id: market.marketTypeId,
                name: market.name,
                outcomes: market.outcomes.slice(0, 8).map(outcome => ({
                  id: outcome.id,
                  name: outcome.name,
                  odds: outcome.odds,
                  status: outcome.status,
                })),
              })),
            })),
          });
        }
        return json({
          service: SERVICE,
          provider: "betclic",
          preview_only: true,
          writes_performed: false,
          locale: env.BETCLIC_LOCALE || "pl",
          regulation: "PL",
          events,
        });
      }

      return json({ service: SERVICE, error: "not_found", endpoints: ["/health", "/transport", "/discover", "/preview"] }, 404);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(JSON.stringify({ event: "betclic_request_failed", request_id: requestId, path: url.pathname, error: message }));
      return json({ service: SERVICE, provider: "betclic", error: message, request_id: requestId }, 502);
    }
  },
  async scheduled(): Promise<void> {
    // The central PREDYKTOR Odds Orchestrator remains the only provider scheduler.
  },
};
