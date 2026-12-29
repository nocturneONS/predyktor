const root = "https://predyktor";
const suffix = ".psz3ola4.workers.dev";

const providers = {
  sts: { worker: "sts-ingest-staging", token: "TOKEN_STS", discovery: "/discover?horizon_hours=168" },
  betfan: { worker: "betfan-ingest-staging", token: "TOKEN_BETFAN", discovery: "/discover?horizon_hours=168" },
  efortuna: { worker: "efortuna-ingest-staging", token: "TOKEN_EFORTUNA", discovery: "/discover?time_filters=today,tomorrow&limit=10" },
  lvbet: { worker: "lvbet-ingest-staging", token: "TOKEN_LVBET", discovery: "/discover?horizon_hours=168" },
  superbet: { worker: "superbet-ingest-staging", token: "TOKEN_SUPERBET", discovery: "/discover?horizon_hours=168" },
  betclic: { worker: "betclic-ingest-staging", token: "TOKEN_BETCLIC", discovery: "/discover?horizon_hours=168" },
};

async function request(url, options = {}) {
  const response = await fetch(url, options);
  let body;
  try { body = await response.json(); } catch { body = {}; }
  if (!response.ok) throw new Error(`${url.replace(root, "worker")}: HTTP ${response.status}; ${body.error ?? "request failed"}`);
  return body;
}

for (const [provider, config] of Object.entries(providers)) {
  const base = `${root}-${config.worker}${suffix}`;
  const health = await request(`${base}/health`);
  if (health.service !== `predyktor-${provider}-ingest`) throw new Error(`${provider}: unexpected health service`);
  if (health.database_configured === false || health.database?.connected === false) throw new Error(`${provider}: database health check failed`);

  const discovered = await request(`${base}${config.discovery}`);
  const events = discovered.events ?? discovered.fixtures ?? [];
  if (!events.length) throw new Error(`${provider}: no eligible event available for controlled staging sync`);
  const event = events[0];
  const id = event.event_id ?? event.eventId ?? event.id ?? event.match_id;
  if (!id) throw new Error(`${provider}: discovery returned no usable event id`);

  if (provider === "sts") await request(`${base}/preview?event_ids=${encodeURIComponent(id)}`);
  if (provider === "efortuna") await request(`${base}/preview?time_filters=today,tomorrow`);
  if (provider === "lvbet") await request(`${base}/preview?horizon_hours=168&limit=1`);
  if (provider === "betclic") await request(`${base}/preview?event_id=${encodeURIComponent(id)}`);

  const token = process.env[config.token];
  if (!token) throw new Error(`${provider}: missing ephemeral sync token`);
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  let path = "/sync";
  let payload;
  if (provider === "sts" || provider === "betclic") payload = { event_ids: [String(id)] };
  if (provider === "betfan") { path = "/odds-sync"; payload = { events: [event] }; }
  if (provider === "efortuna") payload = { fixtures: [event] };
  if (provider === "superbet") payload = { events: [event] };
  if (provider === "lvbet") path = "/sync?horizon_hours=168&offset=0&limit=1";

  let result;
  const syncCandidates = provider === "betfan" ? events.slice(0, 10) : [event];
  for (const candidate of syncCandidates) {
    const candidateId = candidate.event_id ?? candidate.eventId ?? candidate.id ?? candidate.match_id;
    const candidatePayload = provider === "betfan"
      ? { events: [candidate] }
      : provider === "sts" || provider === "betclic"
        ? { event_ids: [String(candidateId)] }
        : provider === "efortuna"
          ? { fixtures: [candidate] }
          : provider === "superbet"
            ? { events: [candidate] }
            : undefined;
    const candidateResult = await request(`${base}${path}`, {
      method: "POST", headers,
      ...(candidatePayload ? { body: JSON.stringify(candidatePayload) } : {}),
    });
    if (provider === "betfan") {
      const saved = candidateResult.shared_persistence;
      if (Number(saved?.events_saved ?? 0) < 1) continue;
    }
    result = candidateResult;
    break;
  }
  if (!result) throw new Error(`${provider}: no eligible event persisted during controlled staging sync`);
  if (result.error || (Array.isArray(result.skipped) && result.skipped.length)) {
    throw new Error(`${provider}: staging sync did not complete successfully`);
  }
  console.log(`${provider}: health, discovery, controlled sync passed (event id redacted)`);
}
