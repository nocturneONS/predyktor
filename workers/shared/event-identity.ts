/**
 * Cross-bookmaker tennis event resolution.
 *
 * Deployment note: this shared resolver is bundled by every bookmaker adapter;
 * changes here must trigger the production deployment workflow for each provider.
 *
 * The resolver works on complete singles fixtures, not isolated player strings.
 * It only auto-links a fixture when the candidate event is unique and the
 * supplied evidence is internally consistent. Ambiguous cases remain unresolved.
 */
export type FixtureParticipant = { name: string; playerId?: string | null };
export type ProviderFixture = {
  provider: string;
  providerEventId: string;
  scheduledAt: string | Date;
  tournament: string;
  category?: string | null;
  participants: [FixtureParticipant, FixtureParticipant];
};
export type CanonicalFixture = {
  eventId: string;
  scheduledAt: string | Date;
  tournament: string;
  category?: string | null;
  playerIds: [string, string];
};
export type EventMatchResult =
  | { status: "matched"; eventId: string; method: "two_player_ids" | "one_player_context"; inferredPlayerId?: string; evidence: string[] }
  | { status: "unmatched" | "ambiguous"; candidateEventIds: string[]; reason: string };

const PARTICLES = new Set(["de", "del", "della", "di", "da", "dos", "das", "van", "von", "der", "den", "la", "le", "el"]);

export function normalizeIdentityText(value: unknown): string {
  const special: Record<string, string> = {
    "ä":"ae", "ö":"oe", "ü":"ue", "ß":"ss", "æ":"ae", "œ":"oe",
    "ø":"o", "ł":"l", "đ":"d", "ð":"d", "þ":"th", "ı":"i",
  };
  return String(value ?? "").replace(/[äöüßæœøłđðþı]/gi, c => special[c.toLowerCase()] ?? c)
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

/**
 * Narrow German transliteration equivalence: ä/ae/a, ö/oe/o and ü/ue/u.
 * Only one digraph-vs-base difference in a sufficiently long token is allowed.
 * This is a comparison exception, not a fuzzy edit-distance matcher.
 */
export function identityTokenCompatible(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 4) return false;
  const pairs = [["ae", "a"], ["oe", "o"], ["ue", "u"]] as const;
  for (const [digraph, plain] of pairs) {
    const aCount = (a.match(new RegExp(digraph, "g")) ?? []).length;
    const bCount = (b.match(new RegExp(digraph, "g")) ?? []).length;
    if (aCount + bCount !== 1) continue;
    if (a.replace(digraph, plain) === b.replace(digraph, plain)) return true;
  }
  return false;
}

export function splitPlayerName(value: unknown): { tokens: string[]; initials: string[]; fullTokens: string[]; surnameCandidates: string[] } {
  const tokens = normalizeIdentityText(value).split(" ").filter(Boolean);
  const initials = tokens.filter(t => t.length === 1);
  const fullTokens = tokens.filter(t => t.length > 1);
  // Surname-first and given-name-first feeds are both common. Preserve the full
  // token set; do not make a brittle "last word is surname" assumption.
  const surnameCandidates = fullTokens.filter(t => !PARTICLES.has(t));
  return { tokens, initials, fullTokens, surnameCandidates };
}

/**
 * Compare names independent of token order. Shared full tokens are paired first;
 * remaining full tokens must be uniquely explained by initials on the other side.
 * One extra full token is permitted as a middle name only when both full tokens
 * from the shorter name already match; this avoids surname-only or token-overlap
 * matches such as two different players sharing a surname.
 */
export function playerNameCompatible(observed: string, canonical: string): boolean {
  const a = splitPlayerName(observed), b = splitPlayerName(canonical);
  if (!a.fullTokens.length || !b.fullTokens.length) return false;

  const remainingA = [...a.fullTokens];
  const remainingB = [...b.fullTokens];
  for (let i = remainingA.length - 1; i >= 0; i--) {
    const j = remainingB.findIndex(token => identityTokenCompatible(remainingA[i], token));
    if (j >= 0) {
      remainingA.splice(i, 1);
      remainingB.splice(j, 1);
    }
  }

  const sharedFullTokenCount = Math.min(a.fullTokens.length, b.fullTokens.length)
    - Math.min(remainingA.length, remainingB.length);
  const oneOptionalMiddleName = a.initials.length === 0 && b.initials.length === 0
    && sharedFullTokenCount >= 2
    && ((remainingA.length === 1 && remainingB.length === 0)
      || (remainingB.length === 1 && remainingA.length === 0));
  if (oneOptionalMiddleName) return true;

  const matchesInitials = (tokens: string[], initials: string[]) => {
    if (tokens.length !== initials.length) return false;
    const available = [...tokens];
    for (const initial of initials) {
      const matches = available.filter(token => token.startsWith(initial));
      if (matches.length !== 1) return false;
      available.splice(available.indexOf(matches[0]), 1);
    }
    return available.length === 0;
  };

  return matchesInitials(remainingA, b.initials) &&
    matchesInitials(remainingB, a.initials) &&
    a.initials.length === remainingB.length &&
    b.initials.length === remainingA.length;
}

function timestamp(value: string | Date): number {
  const n = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(n) ? n : NaN;
}
function warsawCalendarDate(value: string | Date): string {
  const date = new Date(timestamp(value));
  if (!Number.isFinite(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date);
  const part = (type: string) => parts.find(item => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}
function tournamentTokens(value: string): Set<string> {
  const ignored = new Set(["atp","wta","itf","challenger","chall","tour","tennis","men","women","singles","singiel","korty","court","hard","clay","grass","indoor","outdoor","twarde","ziemne","trawiaste","oglad","ogladac","ogladal","ogladac","ogladaj","zywo","live","watch","stream","transmisja","m","k","qualification","qualifications","qualifying","qualifier","qualifiers","kwalifikacje","kwalifikacja","singiel","singles","main draw"]);
  let normalized = normalizeIdentityText(value);
  // French Open and Roland-Garros are provider-specific names for the same event.
  if (/\bfrench open\b/.test(normalized)) normalized = normalized.replace(/\bfrench open\b/g, "roland garros");
  return new Set(normalized.split(" ").filter(t => t.length > 1 && !ignored.has(t)));
}
function tournamentTokenCompatible(a: string, b: string): boolean {
  if (a === b) return true;
  // Providers sometimes differ by a single character in a transliterated
  // tournament token (e.g. Trnava / Trnawa). Restrict fuzzy matching to
  // longer tokens and edit distance 1 to avoid broad city-name collisions.
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else { i++; j++; }
  }
  if (i < a.length || j < b.length) edits++;
  return edits <= 1;
}
export function tournamentCompatible(a: string, b: string): boolean {
  const aa = tournamentTokens(a), bb = tournamentTokens(b);
  if (!aa.size || !bb.size) return false;
  const matched = new Set<string>();
  for (const tokenA of aa) {
    const tokenB = [...bb].find(candidate => !matched.has(candidate) && tournamentTokenCompatible(tokenA, candidate));
    if (tokenB) matched.add(tokenB);
  }
  return matched.size > 0 && matched.size / Math.max(aa.size, bb.size) >= 0.5;
}
export function resolveFixtureAgainstEvents(
  incoming: ProviderFixture,
  candidates: CanonicalFixture[],
): EventMatchResult {
  const incomingTime = timestamp(incoming.scheduledAt);
  if (!Number.isFinite(incomingTime)) return { status:"unmatched", candidateEventIds:[], reason:"invalid_fixture_time" };
  const incomingDay = warsawCalendarDate(incoming.scheduledAt);
  const ids = incoming.participants.map(p => p.playerId ?? null);
  const known = ids.filter((id): id is string => Boolean(id));
  if (!known.length) return { status:"unmatched", candidateEventIds:[], reason:"no_confirmed_player_identity" };
  if (new Set(known).size !== known.length) {
    return { status:"unmatched", candidateEventIds:[], reason:"duplicate_participant_identity" };
  }

  const viable = candidates.filter(event => {
    const eventTime = timestamp(event.scheduledAt);
    if (!Number.isFinite(eventTime)) return false;
    const eventDay = warsawCalendarDate(event.scheduledAt);
    if (eventDay !== incomingDay) return false;
    // Tournament names, slugs and category labels are provider metadata, not
    // identity keys. Player IDs plus the calendar date are the fallback.
    return known.every(id => event.playerIds.includes(id));
  });
  if (!viable.length) return { status:"unmatched", candidateEventIds:[], reason:"no_event_matches_warsaw_date_and_known_player" };
  if (viable.length > 1) return { status:"ambiguous", candidateEventIds:viable.map(e=>e.eventId), reason:"multiple_events_share_context" };
  const event = viable[0];
  if (known.length === 2) {
    return { status:"matched", eventId:event.eventId, method:"two_player_ids", evidence:["both_player_ids","warsaw_date"] };
  }
  const inferred = event.playerIds.find(id => id !== known[0]);
  if (!inferred) return { status:"unmatched", candidateEventIds:[event.eventId], reason:"cannot_infer_missing_opponent" };
  return { status:"matched", eventId:event.eventId, method:"one_player_context", inferredPlayerId:inferred,
    evidence:["one_confirmed_player_id","unique_event","warsaw_date"] };
}
