export type ProxyTier = "primary" | "backup";

export interface ProxyPoolEntry {
  id: string;
  url: string;
  tier: ProxyTier;
  enabled: boolean;
}

interface ProxyPoolDocument {
  version: 1;
  proxies: ProxyPoolEntry[];
}

const CONFIG_TTL_MS = 60_000;
const STALE_CONFIG_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const CONFIG_API = "https://api.github.com/repos/nocturneONS/predyktor/contents/config/iforbet-proxies.json";

let cachedConfig: { entries: ProxyPoolEntry[]; loadedAt: number } | null = null;
let roundRobinCursor = 0;
const cooldownUntil = new Map<string, number>();

function isPublicIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) return false;
  const octets = parts.map(Number);
  if (octets.some((part) => part < 0 || part > 255)) return false;
  const [a, b, c] = octets;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && c === 0) return false;
  if (a === 192 && b === 0 && c === 2) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

function validateProxyUrl(value: unknown, id: string): string {
  if (typeof value !== "string" || value.length > 300) {
    throw new Error("invalid_proxy_url:" + id);
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("invalid_proxy_url:" + id);
  }
  if (!["http:", "https:", "socks5:", "socks5h:"].includes(url.protocol)
    || !url.hostname || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new Error("invalid_proxy_url:" + id);
  }
  // Proxy destinations are configuration, not arbitrary URLs. Allow public IPv4 endpoints and
  // Databay's documented gateway hostname; reject loopback/private/link-local targets.
  if (url.hostname !== "gw.databay.co" && !isPublicIpv4(url.hostname)) {
    throw new Error("proxy_host_not_allowed:" + id);
  }
  return url.toString();
}

export function parseProxyPool(raw: string): ProxyPoolEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("iforbet_proxy_config_invalid_json");
  }
  if (!parsed || typeof parsed !== "object") throw new Error("iforbet_proxy_config_invalid");
  const document = parsed as Partial<ProxyPoolDocument>;
  if (document.version !== 1 || !Array.isArray(document.proxies) || document.proxies.length > 30) {
    throw new Error("iforbet_proxy_config_invalid_schema");
  }

  const ids = new Set<string>();
  const urls = new Set<string>();
  const entries = document.proxies.map((item) => {
    if (!item || typeof item !== "object") throw new Error("iforbet_proxy_entry_invalid");
    const row = item as ProxyPoolEntry;
    if (typeof row.id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,40}$/.test(row.id)
      || ids.has(row.id) || typeof row.enabled !== "boolean"
      || (row.tier !== "primary" && row.tier !== "backup")) {
      throw new Error("iforbet_proxy_entry_invalid");
    }
    const url = validateProxyUrl(row.url, row.id);
    if (urls.has(url)) throw new Error("duplicate_iforbet_proxy_url:" + row.id);
    ids.add(row.id);
    urls.add(url);
    return { id: row.id, url, tier: row.tier, enabled: row.enabled };
  });

  if (!entries.some((entry) => entry.enabled && entry.tier === "primary")
    && !entries.some((entry) => entry.enabled && entry.tier === "backup")) {
    throw new Error("iforbet_proxy_pool_empty");
  }
  return entries;
}

export async function loadProxyPool(token: string, ref = "main"): Promise<ProxyPoolEntry[]> {
  const now = Date.now();
  if (cachedConfig && now - cachedConfig.loadedAt < CONFIG_TTL_MS) return cachedConfig.entries;
  if (!token) throw new Error("missing_github_config_token");

  const url = CONFIG_API + "?ref=" + encodeURIComponent(ref);
  try {
    const response = await fetch(url, {
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/vnd.github.raw+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "PREDYKTOR-iForBet-proxy-config",
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) throw new Error("github_proxy_config_http_" + response.status);
    const entries = parseProxyPool(await response.text());
    cachedConfig = { entries, loadedAt: now };
    return entries;
  } catch (error) {
    if (cachedConfig && now - cachedConfig.loadedAt < STALE_CONFIG_MAX_AGE_MS) {
      console.warn(JSON.stringify({
        event: "iforbet_proxy_config_stale_fallback",
        age_ms: now - cachedConfig.loadedAt,
        error: error instanceof Error ? error.message : String(error),
      }));
      return cachedConfig.entries;
    }
    throw error;
  }
}

export function nextProxyEntry(entries: ProxyPoolEntry[], now = Date.now(), excludedIds: ReadonlySet<string> = new Set()): ProxyPoolEntry {
  const enabled = entries.filter((entry) => entry.enabled && !excludedIds.has(entry.id));
  if (!enabled.length) throw new Error("iforbet_proxy_pool_exhausted_for_request");

  const primary = enabled.filter((entry) => entry.tier === "primary");
  const backup = enabled.filter((entry) => entry.tier === "backup");
  const availablePrimary = primary.filter((entry) => (cooldownUntil.get(entry.id) ?? 0) <= now);
  const availableBackup = backup.filter((entry) => (cooldownUntil.get(entry.id) ?? 0) <= now);
  const candidates = availablePrimary.length ? availablePrimary
    : availableBackup.length ? availableBackup
      : enabled.slice().sort((a, b) => (cooldownUntil.get(a.id) ?? 0) - (cooldownUntil.get(b.id) ?? 0));

  const selected = candidates[roundRobinCursor % candidates.length];
  roundRobinCursor = (roundRobinCursor + 1) % candidates.length;
  return selected;
}

export function reportProxyStatus(proxyId: string, status: number, now = Date.now()): void {
  if (status >= 200 && status < 400) {
    cooldownUntil.delete(proxyId);
    return;
  }
  if (status === 403 || status === 407) {
    cooldownUntil.set(proxyId, now + 15 * 60 * 1000);
  } else if (status === 429) {
    cooldownUntil.set(proxyId, now + 2 * 60 * 1000);
  } else if (status === 0 || status === 502 || status === 503 || status === 504) {
    cooldownUntil.set(proxyId, now + 5 * 60 * 1000);
  }
}

export function resetProxyStateForTests(): void {
  cachedConfig = null;
  roundRobinCursor = 0;
  cooldownUntil.clear();
}
