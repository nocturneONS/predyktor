import {
  STS_INDEX_SOCKET_URL,
  buildIndexSubscription,
  buildEventDetailSubscription,
  buildStsHandshakeHeaders,
  summarizeFrame,
  type StsFrameSummary,
} from "./protocol";

interface Env {
  PROBE_TOKEN?: string;
  EGRESS: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
}

const SERVICE = "predyktor-sts-probe";
const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";
const DEFAULT_CAPTURE_SECONDS = 8;
const MAX_CAPTURE_SECONDS = 12;
const MAX_FRAMES = 8;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function constantTimeEqual(left: string, right: string): boolean {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

function authorized(request: Request, env: Env): boolean {
  if (!env.PROBE_TOKEN) return false;
  const value = request.headers.get("authorization") ?? "";
  return constantTimeEqual(value, "Bearer " + env.PROBE_TOKEN);
}

function captureSeconds(value: string | null): number {
  if (value === null) return DEFAULT_CAPTURE_SECONDS;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 3 || parsed > MAX_CAPTURE_SECONDS) {
    throw new Error("capture_seconds must be an integer from 3 to " + MAX_CAPTURE_SECONDS);
  }
  return parsed;
}

async function frameText(data: unknown): Promise<string> {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  if (ArrayBuffer.isView(data)) {
    return new TextDecoder().decode(data as ArrayBufferView);
  }
  if (data instanceof Blob) return await data.text();
  return String(data);
}

async function runProbe(
  seconds: number,
  upstreamFetch: typeof fetch = fetch,
  egressMode: "standard" | "gateway_vpc" = "standard",
  subscription = buildIndexSubscription(),
  subscriptionLabel = "i_pl",
) {
  const started = Date.now();
  const handshake = await upstreamFetch(STS_INDEX_SOCKET_URL, {
    headers: buildStsHandshakeHeaders(USER_AGENT),
    signal: AbortSignal.timeout(10_000),
  });

  const socket = handshake.webSocket;
  if (!socket) {
    const body = await handshake.text().catch(() => "");
    const responseHeaders: Record<string, string> = {};
    for (const name of ["server", "cf-ray", "via", "content-type", "retry-after", "x-cache"]) {
      const value = handshake.headers.get(name);
      if (value) responseHeaders[name] = value;
    }
    throw new Error(
      "STS WebSocket upgrade rejected: HTTP " + handshake.status +
      " response_headers=" + JSON.stringify(responseHeaders) +
      (body ? " body=" + body.slice(0, 500) : ""),
    );
  }

  socket.accept();

  const frames: StsFrameSummary[] = [];
  let messages = 0;
  let totalBytes = 0;
  let socketError: string | null = null;
  let closeCode: number | null = null;
  let closeReason: string | null = null;
  let finish!: (reason: string) => void;

  const completed = new Promise<string>((resolve) => {
    finish = resolve;
  });

  let finished = false;
  let maxTimer: ReturnType<typeof setTimeout>;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  const complete = (reason: string) => {
    if (finished) return;
    finished = true;
    clearTimeout(maxTimer);
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    finish(reason);
  };

  maxTimer = setTimeout(() => complete("capture_limit"), seconds * 1000);

  socket.addEventListener("message", (event: MessageEvent) => {
    void (async () => {
      try {
        const text = await frameText(event.data);
        messages++;
        totalBytes += new TextEncoder().encode(text).byteLength;
        if (frames.length < MAX_FRAMES) frames.push(summarizeFrame(text, messages));
        if (idleTimer !== undefined) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => complete("quiet_period"), 1_500);
      } catch (error) {
        socketError = error instanceof Error ? error.message : String(error);
        complete("frame_decode_error");
      }
    })();
  });

  socket.addEventListener("close", (event: CloseEvent) => {
    closeCode = event.code;
    closeReason = event.reason || null;
    complete("remote_close");
  });

  socket.addEventListener("error", () => {
    socketError = "WebSocket emitted an error event";
    complete("socket_error");
  });

  try {
    socket.send(subscription);
    const finishReason = await completed;
    return {
      service: SERVICE,
      provider: "sts",
      probe: "readonly",
      endpoint: "wss://www.sts.pl/sbk/api/sbk",
      subscription: subscriptionLabel,
      egress_mode: egressMode,
      handshake_status: handshake.status,
      finish_reason: finishReason,
      messages,
      total_bytes: totalBytes,
      frames,
      socket_error: socketError,
      close: closeCode === null ? null : { code: closeCode, reason: closeReason },
      elapsed_ms: Date.now() - started,
      database_touched: false,
      writes_performed: false,
    };
  } finally {
    try {
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
        socket.close(1000, "read-only probe complete");
      }
    } catch {
      // The remote side may already have closed the socket.
    }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
      return json({
        service: SERVICE,
        provider: "sts",
        mode: "read-only",
        probe_token_configured: Boolean(env.PROBE_TOKEN),
        websocket_target: "www.sts.pl/sbk/api/sbk",
        database_binding: false,
        cron_trigger: false,
      });
    }

    if (url.pathname === "/probe" || url.pathname === "/probe-vpc" || url.pathname === "/probe-events" || url.pathname === "/probe-events-vpc") {
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
      if (!env.PROBE_TOKEN) return json({ error: "probe_token_not_configured" }, 503);
      if (!authorized(request, env)) return json({ error: "unauthorized" }, 401);
      try {
        const seconds = captureSeconds(url.searchParams.get("capture_seconds"));
        const useVpcEgress = url.pathname === "/probe-vpc" || url.pathname === "/probe-events-vpc";
        const isEventProbe = url.pathname === "/probe-events" || url.pathname === "/probe-events-vpc";
        const upstreamFetch = useVpcEgress ? env.EGRESS.fetch.bind(env.EGRESS) : fetch;
        let subscription = buildIndexSubscription();
        let subscriptionLabel = "i_pl";
        if (isEventProbe) {
          const rawIds = url.searchParams.get("event_ids");
          const eventIds = rawIds ? rawIds.split(",").map((value) => value.trim()).filter(Boolean) : [];
          subscription = buildEventDetailSubscription(eventIds);
          subscriptionLabel = eventIds.map((eventId) => "f_" + eventId + "_pl").join(",");
        }
        return json(await runProbe(seconds, upstreamFetch, useVpcEgress ? "gateway_vpc" : "standard", subscription, subscriptionLabel));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(JSON.stringify({
          event: "sts_readonly_probe_failed",
          request_id: request.headers.get("cf-ray") ?? crypto.randomUUID(),
          error: message,
        }));
        return json({
          service: SERVICE,
          provider: "sts",
          probe: "readonly",
          error: message,
          database_touched: false,
          writes_performed: false,
        }, 502);
      }
    }

    return json({
      service: SERVICE,
      error: "not_found",
      endpoints: ["/health", "GET /probe (index; standard egress; Bearer token required)", "GET /probe-vpc (index; Gateway VPC egress; Bearer token required)", "GET /probe-events?event_ids=f3864378 (event details; standard egress; Bearer token required)", "GET /probe-events-vpc?event_ids=f3864378 (event details; Gateway VPC egress; Bearer token required)"],
    }, 404);
  },
};
