// Odczyt z Grafany dla panelu „Stan systemu”. Klucz (konto usługi z rolą Viewer) jest tylko po stronie serwera.
export type GrafanaData = { state: "ok" | "missing_key" | "unauthorized" | "unreachable"; alerts: Array<{ name: string; severity: string; since: string | null; summary: string }>; alert_rules: number;
  sites: Record<string, { now: number | null; days: Array<number | null> }>; providers: Record<string, Array<number | null>> };
type Env = { GRAFANA_URL?: string; GRAFANA_READ_TOKEN?: string };
const empty = (state: GrafanaData["state"]): GrafanaData => ({ state, alerts: [], alert_rules: 0, sites: {}, providers: {} });
const AVAIL = (w: string) => `sum by (job) (increase(probe_all_success_sum[${w}])) / sum by (job) (increase(probe_all_success_count[${w}]))`;
let cache: { at: number; data: GrafanaData } | null = null;
export const clearGrafanaCache = () => { cache = null; };

export async function readGrafana(env: Env, now = Date.now(), fetchImpl: typeof fetch = fetch): Promise<GrafanaData> {
  const base = env.GRAFANA_URL?.trim().replace(/\/+$/, ""), token = env.GRAFANA_READ_TOKEN?.trim();
  if (!base || !token) return empty("missing_key");
  if (cache && now - cache.at < 60_000) return cache.data;
  const get = async (path: string) => {
    const r = await fetchImpl(base + path, { headers: { accept: "application/json", authorization: "Bearer " + token }, signal: AbortSignal.timeout(6000) });
    if (r.status === 401 || r.status === 403) throw new Error("unauthorized");
    if (!r.ok) throw new Error("http_" + r.status);
    return await r.json() as any;
  };
  const end = Math.floor(now / 1000), day = 86400, prom = "/api/datasources/proxy/uid/grafanacloud-prom/api/v1/";
  const range = (q: string) => get(prom + "query_range?" + new URLSearchParams({ query: q, start: String(end - 6 * day), end: String(end), step: String(day) }));
  try {
    const [rules, live, days, prov] = await Promise.all([get("/api/prometheus/grafana/api/v1/rules"), get(prom + "query?" + new URLSearchParams({ query: AVAIL("15m") })), range(AVAIL("1d")),
      range('avg by (provider) (avg_over_time(predyktor_provider_run_success{operation="odds_batch"}[1d]))')]);
    const series = (d: any, label: string) => Object.fromEntries((d?.data?.result ?? []).map((s: any) => {
      const by = new Map((s.values ?? []).map(([t, v]: [number, string]) => [Math.round((end - Number(t)) / day), Number(v)]));
      return [String(s.metric?.[label] ?? ""), [6, 5, 4, 3, 2, 1, 0].map((k) => { const v = by.get(k) as number | undefined; return v !== undefined && Number.isFinite(v) ? Math.min(1, v) : null; })];
    })) as Record<string, Array<number | null>>;
    const all = (rules?.data?.groups ?? []).flatMap((g: any) => g.rules ?? []).filter((r: any) => (r.labels?.project ?? r.alerts?.[0]?.labels?.project) === "predyktor");
    const byDay = series(days, "job"), sites: GrafanaData["sites"] = {};
    for (const [job, list] of Object.entries(byDay)) sites[job] = { now: null, days: list };
    for (const s of live?.data?.result ?? []) { const job = String(s.metric?.job ?? ""), v = Number(s.value?.[1]); sites[job] = { days: sites[job]?.days ?? Array(7).fill(null), now: Number.isFinite(v) ? Math.min(1, v) : null }; }
    const data: GrafanaData = { state: "ok", alert_rules: all.length, sites, providers: series(prov, "provider"),
      alerts: all.filter((r: any) => r.state === "firing").map((r: any) => ({ name: String(r.name), severity: String(r.labels?.severity ?? "warning"), since: r.alerts?.[0]?.activeAt ?? null, summary: String(r.alerts?.[0]?.annotations?.summary ?? r.annotations?.summary ?? "").slice(0, 300) })) };
    cache = { at: now, data }; return data;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e); console.error(JSON.stringify({ event: "grafana_read_failed", message: message.slice(0, 200) }));
    return empty(message === "unauthorized" ? "unauthorized" : "unreachable");
  }
}
