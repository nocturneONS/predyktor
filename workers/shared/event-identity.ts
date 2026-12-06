/**
 * Cross-bookmaker tennis event resolution.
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

const PARTICLES = new Set(["de", "del", "della", "di", "da", "dos", "das", "van", "von", "der", "den", "la", "le", "el", " al"]);
export function normalizeIdentityText(value: unknown): string {
  const special: Record<string, string> = { "ß":"ss", "æ":"ae", "œ":"oe", "ø":"o", "ł":"l", "đ":"d", "ð":"d", "þ":"th", "ı":"i" };
  return String(value ?? "").replace(/[ßæœøłđðþı]/gi, c => special[c.toLowerCase()] ?? c)
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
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
export function playerNameCompatible(observed: string, canonical: string): boolean {
  const a = splitPlayerName(observed), b = splitPlayerName(canonical);
  if (!a.fullTokens.length || !b.fullTokens.length) return false;
  const remaining = [...b.fullTokens];
  for (const token of a.fullTokens) {
    const i = remaining.indexOf(token);
    if (i < 0) return false;
    remaining.splice(i, 1);
  }
  for (const initial of a.initials) {
    const i = remaining.findIndex(token => token.startsWith(initial));
    if (i < 0) return false;
    remaining.splice(i, 1);
  }
  return remaining.length === 0;
}
function timestamp(value: string | Date): number {
  const n = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(n) ? n : NaN;
}
function tournamentTokens(value: string): Set<string> {
  const ignored = new Set(["atp","wta","itf","challenger","tour","tennis","men","women","singles"]);
  return new Set(normalizeIdentityText(value).split(" ").filter(t => t.length > 1 && !ignored.has(t)));
}
export function tournamentCompatible(a: string, b: string): boolean {
  const aa = tournamentTokens(a), bb = tournamentTokens(b);
  if (!aa.size || !bb.size) return false;
  const intersection = [...aa].filter(t => bb.has(t)).length;
  return intersection > 0 && intersection / Math.max(aa.size, bb.size) >= 0.5;
}
export function resolveFixtureAgainstEvents(
  incoming: ProviderFixture,
  candidates: CanonicalFixture[],
  options: { maxStartDifferenceMs?: number } = {},
): EventMatchResult {
  const incomingTime = timestamp(incoming.scheduledAt);
  if (!Number.isFinite(incomingTime)) return { status:"unmatched", candidateEventIds:[], reason:"invalid_fixture_time" };
  if (incoming.participants.length !== 2) return { status:"unmatched", candidateEventIds:[], reason:"not_singles" };
  const maxDelta = options.maxStartDifferenceMs ?? 5 * 60_000;
  const ids = incoming.participants.map(p => p.playerId ?? null);
  const viable = candidates.filter(event => {
    const eventTime = timestamp(event.scheduledAt);
    if (!Number.isFinite(eventTime) || Math.abs(eventTime - incomingTime) > maxDelta) return false;
    if (!tournamentCompatible(incoming.tournament, event.tournament)) return false;
    if (incoming.category && event.category && normalizeIdentityText(incoming.category) !== normalizeIdentityText(event.category)) return false;
    const known = ids.filter((id): id is string => Boolean(id));
    if (!known.length) return false;
    return known.every(id => event.playerIds.includes(id));
  });
  if (!viable.length) return { status:"unmatched", candidateEventIds:[], reason:"no_event_matches_time_tournament_and_known_player" };
  if (viable.length > 1) return { status:"ambiguous", candidateEventIds:viable.map(e=>e.eventId), reason:"multiple_events_share_context" };
  const event = viable[0];
  const known = ids.filter((id): id is string => Boolean(id));
  if (known.length === 2) {
    if (new Set(known).size !== 2) return { status:"unmatched", candidateEventIds:[event.eventId], reason:"duplicate_participant_identity" };
    return { status:"matched", eventId:event.eventId, method:"two_player_ids", evidence:["both_player_ids","start_time","tournament","category"] };
  }
  const inferred = event.playerIds.find(id => id !== known[0]);
  if (!inferred || event.playerIds.includes(known[0] ?? "" ) === false) {
    return { status:"unmatched", candidateEventIds:[event.eventId], reason:"cannot_infer_missing_opponent" };
  }
  return { status:"matched", eventId:event.eventId, method:"one_player_context", inferredPlayerId:inferred,
    evidence:["one_confirmed_player_id","unique_event","start_time","tournament","category"] };
}
