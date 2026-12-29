// Dropping Odds: shared builder and plan scoping.
//
// The full list is a Premium product (docs/architecture-v2/PRODUCT_SCOPE.md:
// Free sees up to 3 Dropping Odds entries, Premium the full list). Every
// endpoint that serves this data must scope it on the server through
// limitDroppingOdds(); hiding entries in the UI is not authorization.

export const DROPPING_ODDS_FREE_LIMIT = 3;
const MIN_DROP_PCT = 5;
const MIN_BOOKMAKERS = 3;

function normalizePlayerName(value: unknown): string {
  return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

// Same rule as public-api's sameCanonicalPlayer: at least two pieces of
// evidence and every supplied token/initial must match a distinct name part.
export function sameCanonicalPlayer(observedName: unknown, canonicalName: unknown): boolean {
  const observed = normalizePlayerName(observedName).split(" ").filter(Boolean);
  const canonical = normalizePlayerName(canonicalName).split(" ").filter(Boolean);
  const full = observed.filter((token) => token.length > 1);
  const initials = observed.filter((token) => token.length === 1);
  if (!canonical.length || !full.length || full.length + initials.length < 2) return false;
  const unmatched = [...canonical];
  for (const token of full) {
    const index = unmatched.indexOf(token);
    if (index < 0) return false;
    unmatched.splice(index, 1);
  }
  for (const initial of initials) {
    const index = unmatched.findIndex((token) => token.startsWith(initial));
    if (index < 0) return false;
    unmatched.splice(index, 1);
  }
  return true;
}

function stableLine(value: unknown): string {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return "";
  const spec = value as Record<string, unknown>;
  const keys = ["line", "total", "points", "handicap", "special_bet_value", "line_value"];
  return JSON.stringify(Object.fromEntries(keys.filter((key) => spec[key] != null)
    .map((key) => [key, String(spec[key]).replace(",", ".").trim()])));
}

function stableSelection(value: unknown): string {
  return normalizePlayerName(value);
}

/** Bukmacherzy, którzy mają ten sam zakład, ale nie obniżyli kursu o próg: do porównania kursów na rewersie kafelka (24.12.2026). Najwyższy kurs pierwszy. */
export type OtherOdds = { provider: string; opening_odds: number | null; current_odds: number };
export const otherOdds = (all: OtherOdds[], dropped: { provider: string }[]): OtherOdds[] =>
  all.filter((o, i) => !dropped.some((d) => d.provider === o.provider) && all.findIndex((x) => x.provider === o.provider) === i).sort((a, b) => b.current_odds - a.current_odds);

function selectionKey(outcomeName: unknown, event: Record<string, any>): string {
  const raw = String(outcomeName ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  if (/^(over|o|powyzej|ponad)\b/.test(raw)) return "over";
  if (/^(under|u|ponizej)\b/.test(raw)) return "under";
  if (sameCanonicalPlayer(outcomeName, event.home_player)) return "player_a";
  if (sameCanonicalPlayer(outcomeName, event.away_player)) return "player_b";
  return stableSelection(outcomeName).replace(/\s*[:–-]\s*/g, ":");
}

// Stage 2: when the catalogue carries the canonical dictionary, group only by
// canonical market + line + selection. Untagged markets/selections are skipped
// (fail-closed). Catalogues published before the dictionary have no
// canonical_market_id key at all and use the legacy label-based grouping.
function canonicalSelectionKey(outcome: Record<string, any>): string | null {
  switch (outcome.canonical_selection) {
    case "PARTICIPANT_A": return "player_a";
    case "PARTICIPANT_B": return "player_b";
    case "OVER": return "over";
    case "UNDER": return "under";
    case "EXACT_SCORE": {
      const value = String(outcome.canonical_selection_value ?? "");
      return /^[0-3]-[0-3]$/.test(value) ? value.replace("-", ":") : null;
    }
    default: return null;
  }
}

export interface DroppingOddsEvent {
  event_id: string;
  event_start: unknown;
  event_name: unknown;
  home_player: unknown;
  away_player: unknown;
  tournament_name: unknown;
  tour: unknown;
  category_name: unknown;
  drops: Array<Record<string, any>>;
}

export function buildDroppingOddsSnapshot(
  catalogueEvents: Array<Record<string, any>>,
  now = new Date(),
): { count: number; events: DroppingOddsEvent[] } {
  const events: DroppingOddsEvent[] = [];
  for (const event of catalogueEvents) {
    const start = Date.parse(String(event.event_start ?? ""));
    if (!Number.isFinite(start) || start <= now.getTime()
      || String(event.status ?? "scheduled").toLowerCase() !== "scheduled") continue;
    const groups = new Map<string, { market: any; selection: string; providers: any[] }>(), offers = new Map<string, OtherOdds[]>();
    for (const [provider, bookmaker] of Object.entries(event.bookmakers ?? {}) as Array<[string, any]>) {
      for (const market of Array.isArray(bookmaker?.markets) ? bookmaker.markets : []) {
        const canonicalMode = Object.prototype.hasOwnProperty.call(market, "canonical_market_id");
        const canonicalId = canonicalMode && market.canonical_market_id ? String(market.canonical_market_id) : null;
        if (canonicalMode && !canonicalId) continue;
        const kind = String(market.kind ?? market.source_market_kind ?? "").trim().toLowerCase();
        if (!kind) continue;
        const canonicalLine = Number(market.canonical_line);
        const line = canonicalId
          ? (market.canonical_line == null ? "" : Number.isFinite(canonicalLine) ? String(canonicalLine) : null)
          : stableLine(market.specifiers ?? {});
        if (line === null) continue;
        const marketKey = canonicalId ?? kind;
        for (const outcome of Array.isArray(market.outcomes) ? market.outcomes : []) {
          const opening = Number(outcome.first_update_odds), current = Number(outcome.odds);
          if (!Number.isFinite(opening) || !Number.isFinite(current) || opening <= 1 || current <= 1) continue;
          const drop = (opening - current) / opening * 100;
          const selection = canonicalId ? canonicalSelectionKey(outcome) : selectionKey(outcome.quote_name ?? outcome.name, event);
          if (!selection) continue;
          const key = [marketKey, line, selection].join("|");
          offers.set(key, [...(offers.get(key) ?? []), { provider, opening_odds: opening, current_odds: current }]);
          if (drop < MIN_DROP_PCT) continue;
          const group = groups.get(key)
            ?? { market: { kind, name: market.label || market.name || kind, specifiers: market.specifiers ?? {},
              ...(canonicalId ? { canonical_market_id: canonicalId, canonical_line: market.canonical_line ?? null } : {}) },
              selection, providers: [] };
          if (group.providers.some((item) => item.provider === provider)) continue;
          group.providers.push({ provider, opening_odds: opening, current_odds: current,
            drop_pct: Number(drop.toFixed(2)), updated_at: outcome.updated_at ?? null });
          groups.set(key, group);
        }
      }
    }
    const qualifying = [...groups.entries()].map(([key, group]) => ({ ...group, others: otherOdds(offers.get(key) ?? [], group.providers) }))
      .filter((group) => group.providers.length >= MIN_BOOKMAKERS)
      .map((group) => ({ ...group, providers: group.providers.sort((a, b) => b.drop_pct - a.drop_pct) }))
      .sort((a, b) => b.providers[0].drop_pct - a.providers[0].drop_pct);
    if (!qualifying.length) continue;
    events.push({
      event_id: String(event.event_id), event_start: event.event_start, event_name: event.event_name,
      home_player: event.home_player, away_player: event.away_player, tournament_name: event.tournament_name,
      tour: event.tour, category_name: event.category_name,
      drops: qualifying.map((group) => ({ market: group.market, selection: group.selection,
        bookmaker_count: group.providers.length, best_drop: group.providers[0], bookmakers: group.providers, others: group.others })),
    });
  }
  // Strongest signal first, so a limited plan sees the most relevant entries.
  events.sort((a, b) => Number(b.drops[0]?.best_drop?.drop_pct ?? 0) - Number(a.drops[0]?.best_drop?.drop_pct ?? 0));
  return { count: events.length, events };
}

/** Server-side plan scoping. `limit` null means unlimited (Premium). */
export function limitDroppingOdds<T>(events: T[], limit: number | null): T[] {
  if (limit === null) return events;
  return events.slice(0, Math.max(0, limit));
}

interface SnapshotBucket {
  get(key: string): Promise<{ text(): Promise<string> } | null>;
}

export async function readDroppingOddsFromSnapshots(bucket: SnapshotBucket, now = new Date()): Promise<
  { ok: true; generated_at: string | null; events: DroppingOddsEvent[] } | { ok: false; error: string }
> {
  const manifestObject = await bucket.get("current/manifest.json");
  if (!manifestObject) return { ok: false, error: "snapshot_not_published" };
  const manifest = JSON.parse(await manifestObject.text()) as { files?: { catalogue?: string }; published_at?: string };
  const key = manifest.files?.catalogue;
  if (!key || !key.startsWith("snapshots/") || key.includes("..")) return { ok: false, error: "snapshot_manifest_invalid" };
  const object = await bucket.get(key);
  if (!object) return { ok: false, error: "snapshot_object_missing" };
  const catalogue = JSON.parse(await object.text()) as { events?: Array<Record<string, any>> };
  const result = buildDroppingOddsSnapshot(Array.isArray(catalogue.events) ? catalogue.events : [], now);
  return { ok: true, generated_at: manifest.published_at ?? null, events: result.events };
}
