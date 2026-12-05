export function normalizeName(value: unknown): string {
  return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

export function resolvePlayer(name: string, aliases: Map<string, Set<string>>, canonical: Map<string, string>): string | null {
  const key = normalizeName(name);
  if (!key) return null;
  const exact = aliases.get(key) ?? new Set<string>();
  if (exact.size === 1) return [...exact][0];
  if (exact.size > 1) return null;
  const parts = key.split(" ");
  if (parts.length < 2 || parts[0].length !== 1) return null;
  const initial = parts[0];
  const surname = parts[parts.length - 1];
  const candidates = [...canonical.entries()].filter(([, full]) => {
    const tokens = normalizeName(full).split(" ");
    return tokens.length >= 2 && tokens[0][0] === initial && tokens[tokens.length - 1] === surname;
  }).map(([id]) => id);
  return candidates.length === 1 ? candidates[0] : null;
}

export function matchEvent(event: any, prediction: any, aliases: Map<string, Set<string>>, canonical: Map<string, string>) {
  const participants = Array.isArray(event?.participants) ? event.participants : [];
  let names = participants.map((p: any) => typeof p === "string" ? p.trim() : String(p?.participantName ?? p?.name ?? p?.competitorName ?? p?.title ?? "").trim()).filter(Boolean).slice(0, 2);
  if (names.length !== 2) {
    const label = String(event?.eventName ?? event?.name ?? "");
    const split = label.split(/\s+(?:-|–|—|vs\.?|v\.?|:|\/)\s+/i);
    if (split.length === 2) names = split.map((x: string) => x.trim());
  }
  if (names.length !== 2) return null;
  const ids = names.map((name: string) => resolvePlayer(name, aliases, canonical));
  if (ids.some((id: string | null) => !id)) return null;
  const wanted = new Set([String(prediction.player_a_id), String(prediction.player_b_id)]);
  if (wanted.size !== 2 || new Set(ids).size !== 2 || ids.some((id: string) => !wanted.has(id))) return null;
  return { names, ids: ids as string[] };
}

function findGame(event: any, name: string, type: number, argument?: number) {
  const matches = (Array.isArray(event?.games) ? event.games : []).filter((game: any) =>
    normalizeName(game?.gameName) === normalizeName(name) && Number(game?.gameType) === type &&
    (argument === undefined || Number(game?.argument) === argument));
  return matches.length === 1 ? matches[0] : null;
}

function findOutcome(game: any, name: string) {
  const matches = (Array.isArray(game?.outcomes) ? game.outcomes : []).filter((outcome: any) =>
    normalizeName(outcome?.outcomeName) === normalizeName(name) &&
    ["100", "100.0"].includes(String(outcome?.status)) &&
    Number(outcome?.outcomeOdds) > 1 &&
    Number.isFinite(Number(outcome?.outcomeOdds)));
  return matches.length === 1 ? matches[0] : null;
}

export function selectMarkets(event: any, names: string[], ids: string[], prediction: any) {
  const result: Record<string, any> = {};
  const sides = ids.map((id) => id === String(prediction.player_a_id) ? "A" : id === String(prediction.player_b_id) ? "B" : null);
  const winner = findGame(event, "Zwycięzca", 6);
  if (winner) {
    for (let i = 0; i < 2; i++) {
      const side = sides[i]; const outcome = findOutcome(winner, names[i]);
      if (side && outcome) result["winner_" + side.toLowerCase()] = { game: winner, outcome, market: "match_winner", selection: side };
    }
    const favoriteIndex = sides.findIndex((side) => side === prediction.model_favorite_side);
    const favorite = favoriteIndex >= 0 ? findOutcome(winner, names[favoriteIndex]) : null;
    if (favorite) result.hera = { game: winner, outcome: favorite, market: "match_winner", selection: prediction.model_favorite_side };
  }
  const sets = findGame(event, "Liczba setów", 174, 2.5);
  const over = sets ? findOutcome(sets, "Powyżej 2.5") : null;
  if (over) result.hades = { game: sets, outcome: over, market: "sets_over_2_5", selection: "over_2_5" };
  if (Number(prediction.best_of ?? 3) === 3) {
    const exact = findGame(event, "Dokładny wynik", 42);
    const favoriteIndex = sides.findIndex((side) => side === prediction.model_favorite_side);
    const score = favoriteIndex === 0 ? "2:0" : favoriteIndex === 1 ? "0:2" : null;
    const outcome = exact && score ? findOutcome(exact, score) : null;
    if (outcome) result.zeus = { game: exact, outcome, market: "exact_score_2_0", selection: score };
  }
  return result;
}

/** Returns a canonical event ID only when the database supplied exactly one candidate. */
export function selectUniqueCanonicalEventId(rows: Array<{ id?: unknown }>): string | null {
  if (rows.length !== 1) return null;
  const id = String(rows[0]?.id ?? "").trim();
  return id || null;
}
