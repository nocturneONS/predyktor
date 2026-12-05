import { connect } from "cloudflare:sockets";
import { Client } from "tunnelfetch";
import {
  loadProxyPool,
  nextProxyEntry,
  reportProxyStatus,
} from "./proxy-config";

interface CachedClient {
  url: string;
  client: Client;
}

const clients = new Map<string, CachedClient>();

export async function fetchViaNextProxy(
  githubToken: string,
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  attemptedProxyIds: Set<string>,
): Promise<{ response: Response; proxyId: string }> {
  const entries = await loadProxyPool(githubToken);
  const selected = nextProxyEntry(entries, Date.now(), attemptedProxyIds);
  attemptedProxyIds.add(selected.id);
  let cached = clients.get(selected.id);

  if (cached && cached.url !== selected.url) {
    await cached.client.close().catch(() => undefined);
    clients.delete(selected.id);
    cached = undefined;
  }

  if (!cached) {
    cached = {
      url: selected.url,
      client: new Client({
        connect: (address, options) => connect(address, {
          secureTransport: options?.secureTransport ?? "off",
          allowHalfOpen: options?.allowHalfOpen ?? false,
        }),
        proxy: selected.url,
        forceTunnel: true,
        http2: false,
        maxRedirects: 5,
      }),
    };
    clients.set(selected.id, cached);
  }

  try {
    const response = await cached.client.fetch(input, init);
    return { response, proxyId: selected.id };
  } catch (error) {
    reportProxyStatus(selected.id, 0);
    await cached.client.close().catch(() => undefined);
    clients.delete(selected.id);
    const message = error instanceof Error ? error.message : String(error);
    throw new Error("proxy transport failed proxy_id=" + selected.id + ": " + message);
  }
}

export async function reportProxyResponse(proxyId: string, status: number): Promise<void> {
  reportProxyStatus(proxyId, status);
  if ([403, 407, 429, 502, 503, 504].includes(status)) {
    const cached = clients.get(proxyId);
    if (cached) {
      await cached.client.close().catch(() => undefined);
      clients.delete(proxyId);
    }
  }
}
