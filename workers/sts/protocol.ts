export const STS_INDEX_SOCKET_URL = "https://www.sts.pl/sbk/api/sbk";

export type StsFrameSummary = {
  index: number;
  bytes: number;
  json: boolean;
  top_level_keys: string[];
  nested_keys: Record<string, string[]>;
  sample: string;
};

export function buildIndexSubscription(): string {
  return JSON.stringify({ t: 1, u: [{ s: "i_pl", n: 0 }] });
}

/**
 * Mirrors the non-runtime-managed headers observed in Chrome's successful
 * STS WebSocket handshake. Sec-WebSocket-* headers are intentionally omitted:
 * the Workers runtime owns the WebSocket handshake fields and negotiation.
 */
export function buildStsHandshakeHeaders(userAgent: string): Record<string, string> {
  return {
    Upgrade: "websocket",
    Origin: "https://www.sts.pl",
    Pragma: "no-cache",
    "Sec-GPC": "1",
    "User-Agent": userAgent,
  };
}

export function summarizeFrame(text: string, index: number): StsFrameSummary {
  let parsed: unknown;
  let isJson = false;
  try {
    parsed = JSON.parse(text);
    isJson = true;
  } catch {
    parsed = null;
  }

  const root = parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? parsed as Record<string, unknown>
    : {};
  const nestedKeys: Record<string, string[]> = {};
  for (const key of ["B", "P", "Y", "t", "u"]) {
    const value = root[key];
    if (value && typeof value === "object" && !Array.isArray(value)) {
      nestedKeys[key] = Object.keys(value as Record<string, unknown>).slice(0, 30);
    }
  }

  return {
    index,
    bytes: new TextEncoder().encode(text).byteLength,
    json: isJson,
    top_level_keys: Object.keys(root).slice(0, 30),
    nested_keys: nestedKeys,
    sample: text.slice(0, 1200),
  };
}
