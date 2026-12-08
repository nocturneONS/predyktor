const BASE = "https://predyktor-";
const DOMAIN = ".psz3ola4.workers.dev";
const token = process.env.SYNC_TOKEN;
if (!token) throw new Error("SYNC_TOKEN missing");
const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };

async function request(provider, path, init = {}) {
  const url = `${BASE}${provider}-ingest-staging${DOMAIN}/${path}`;
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(90000) });
  const raw = await response.text();
  let body;
  try { body = JSON.parse(raw); } catch { throw new Error(`${provider} ${path}: HTTP ${response.status}: ${raw.slice(0, 300)}`); }
  if (!response.ok) throw new Error(`${provider} ${path}: HTTP ${response.status}: ${JSON.stringify(body).slice(0, 700)}`);
  return body;
}
const post = (body) => ({ method: "POST", headers: auth, body: JSON.stringify(body) });

function phraseKeys(value) {
  const normalized = String(value ?? "")
    .replace(/[ßẞ]/g, "ss").replace(/[æÆ]/g, "ae").replace(/[œŒ]/g, "oe")
    .replace(/[øØ]/g, "o").replace(/[łŁ]/g, "l").replace(/[đĐ]/g, "d")
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const tokens = [];
  for (const match of normalized.matchAll(/[a-z]+(?:-[a-z]+)*/g)) {
    const token = match[0], end = (match.index ?? 0) + token.length;
    if (normalized[end] === ".") continue;
    if (token.replace(/-/g, "").length > 1) tokens.push(token);
  }
  const keys = new Set(tokens);
  for (let i = 0; i < tokens.length - 1; i++) keys.add(tokens[i] + "-" + tokens[i + 1]);
  return keys;
}
function hasPhrase(a, b) {
  const left = phraseKeys(a), right = phraseKeys(b);
  for (const phrase of left) if (right.has(phrase)) return true;
  return false;
}
function pairMatches(observed, canonical) {
  return (hasPhrase(observed[0], canonical[0]) && hasPhrase(observed[1], canonical[1])) ||
    (hasPhrase(observed[0], canonical[1]) && hasPhrase(observed[1], canonical[0]));
}
function day(value) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(value));
}
function namesFor(provider, row) {
  if (provider === "efortuna") return (row.participants ?? []).map((p) => typeof p === "string" ? p : p?.name ?? "");
  if (provider === "betfan") return row.names ?? [];
  if (provider === "superbet") return row.names ?? [row.home, row.away];
  return [row.home, row.away];
}
function dateFor(provider, row) {
  if (provider === "efortuna") return row.startDatetime ?? row.start ?? row.date;
  if (provider === "lvbet") return row.date;
  if (provider === "betfan") return row.start;
  return row.start ?? row.date;
}
function idFor(provider, row) {
  if (provider === "efortuna") return row.id;
  if (provider === "lvbet") return row.match_id;
  if (provider === "betfan" || provider === "superbet") return row.event_id;
  return row.event_id;
}
function uniqueMatch(provider, canonical, rows) {
  const found = rows.filter((row) => {
    const names = namesFor(provider, row), date = dateFor(provider, row);
    return names.length === 2 && names.every(Boolean) && date &&
      day(date) === day(canonical.start) && pairMatches(names, [canonical.home, canonical.away]);
  });
  const unique = [...new Map(found.map((row) => [String(idFor(provider, row)), row])).values()];
  return unique.length === 1 ? unique[0] : null;
}

console.log("Discovering live fixtures from STS and five provider staging Workers...");
const sts = await request("sts", "discover?horizon_hours=168");
const efortunaRows = new Map();
for (const filter of ["today", "tomorrow"]) {
  for (const offset of [0, 12, 24, 36]) {
    const page = await request("efortuna", `discover?time_filters=${filter}&offset=${offset}&limit=12`);
    for (const row of page.fixtures ?? []) efortunaRows.set(String(row.id), row);
    if (!page.pagination?.has_more) break;
  }
}
const [lvbet, superbet, betfan, betclic] = await Promise.all([
  request("lvbet", "discover?horizon_hours=168"),
  request("superbet", "discover?horizon_hours=168"),
  request("betfan", "discover"),
  request("betclic", "discover?horizon_hours=168&page_offset=0"),
]);
const feeds = {
  efortuna: [...efortunaRows.values()],
  lvbet: lvbet.fixtures ?? [],
  superbet: superbet.events ?? [],
  betfan: betfan.events ?? [],
};
const chosen = {};
for (const provider of Object.keys(feeds)) {
  for (const canonical of sts.events ?? []) {
    const row = uniqueMatch(provider, canonical, feeds[provider]);
    if (row) {
      chosen[provider] = { canonical, row };
      break;
    }
  }
}
const canonicalIds = [...new Set(Object.values(chosen).map((x) => String(x.canonical.event_id)))];
if (!canonicalIds.length) throw new Error("No unique STS-to-provider fixture matches found; no database writes attempted.");
if (canonicalIds.length > 5) throw new Error("Safety stop: more than five canonical events selected.");
console.log(JSON.stringify({
  sts_discovered: (sts.events ?? []).length,
  provider_discovered: Object.fromEntries(Object.entries(feeds).map(([k, v]) => [k, v.length])),
  selected: Object.fromEntries(Object.entries(chosen).map(([k, v]) => [k, {
    canonical_event_id: v.canonical.event_id,
    match: `${v.canonical.home} vs ${v.canonical.away}`,
    provider_event_id: idFor(k, v.row),
  }])),
  betclic_future_fixtures: (betclic.events ?? []).length,
}));

console.log("1/5 STS canonical seed sync...");
const stsResult = await request("sts", "sync", post({ event_ids: canonicalIds }));
if (Number(stsResult.events_saved ?? 0) < 1) throw new Error("STS did not save any canonical events; stopping provider sequence.");
console.log(JSON.stringify({ step: "sts", events_saved: stsResult.events_saved, markets_saved: stsResult.markets_saved, outcomes_saved: stsResult.outcomes_saved }));

if (chosen.efortuna) {
  console.log("2/5 eFortuna provider link sync...");
  const result = await request("efortuna", "sync", post({ fixtures: [chosen.efortuna.row] }));
  console.log(JSON.stringify({ step: "efortuna", persistence: result.persistence, batch: result.batch, write_errors: result.write_errors }));
} else console.log("2/5 eFortuna skipped: no unique match.");

if (chosen.lvbet) {
  console.log("3/5 LVBet provider link sync...");
  const row = chosen.lvbet.row;
  const offset = feeds.lvbet.findIndex((x) => String(x.match_id) === String(row.match_id));
  if (offset < 0) throw new Error("LVBet fixture offset not found.");
  const result = await request("lvbet", `sync?horizon_hours=168&offset=${offset}&limit=1`, post({}));
  console.log(JSON.stringify({ step: "lvbet", persistence: result.persistence, batch: result.batch, market_fetch: result.market_fetch }));
} else console.log("3/5 LVBet skipped: no unique match.");

if (chosen.superbet) {
  console.log("4/5 Superbet provider link sync...");
  const row = chosen.superbet.row;
  const ref = { event_id: row.event_id, category_id: row.category_id, category_name: row.category_name, tournament_id: row.tournament_id, tournament_name: row.tournament_name };
  const result = await request("superbet", "sync", post({ events: [ref] }));
  console.log(JSON.stringify({ step: "superbet", events_saved: result.events_saved, markets_saved: result.markets_saved, outcomes_saved: result.outcomes_saved }));
} else console.log("4/5 Superbet skipped: no unique match.");

if (chosen.betfan) {
  console.log("5/5 Betfan catalogue sync...");
  const row = chosen.betfan.row;
  const ref = { event_id: row.event_id, category_id: row.category_id, category_name: row.category_name, names: row.names, start: row.start };
  const result = await request("betfan", "odds-sync", post({ events: [ref] }));
  console.log(JSON.stringify({ step: "betfan", scope: result.scope, catalog_persistence: result.catalog_persistence, prediction_tables_touched: result.prediction_tables_touched }));
} else console.log("5/5 Betfan skipped: no unique match.");

console.log(JSON.stringify({
  status: "sequence_completed",
  canonical_sts_events_seeded: stsResult.events_saved,
  providers_tested: Object.keys(chosen),
  betclic: (betclic.events ?? []).length ? "not included in this run; review separately" : "skipped: no eligible future fixtures",
}));
