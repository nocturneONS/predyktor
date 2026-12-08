/**
 * Strict participant-name evidence for bookmaker fixture matching.
 *
 * A valid phrase is a complete alphanumeric word (or a hyphenated compound)
 * longer than an initial. Initials such as "C." and "H." are discarded.
 * Token order is irrelevant; a hyphenated compound also matches the same
 * adjacent words written with a space.
 */
function germanUmlautVariants(token: string): string[] {
  if (token.length < 4) return [];
  const variants = new Set<string>();
  for (const [digraph, plain] of [["ae", "a"], ["oe", "o"], ["ue", "u"]] as const) {
    if ((token.match(new RegExp(digraph, "g")) ?? []).length === 1) {
      variants.add(token.replace(digraph, plain));
    }
  }
  return [...variants];
}

function phraseKeys(value: unknown): Set<string> {
  const normalized = String(value ?? "")
    .replace(/[äÄ]/g, "ae").replace(/[öÖ]/g, "oe").replace(/[üÜ]/g, "ue")
    .replace(/[ßẞ]/g, "ss").replace(/[æÆ]/g, "ae").replace(/[œŒ]/g, "oe")
    .replace(/[øØ]/g, "o").replace(/[łŁ]/g, "l").replace(/[đĐ]/g, "d")
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const tokens: string[] = [];
  // Generic bookmaker placeholders are not player-name evidence. In
  // particular, "Typ A" / "Player B" must never match on "typ" or "player".
  const nonNameTokens = new Set(["typ", "type", "player", "zawodnik", "zawodniczka", "winner", "loser"]);
  for (const match of normalized.matchAll(/[a-z]+(?:-[a-z]+)*/g)) {
    const token = match[0];
    const end = (match.index ?? 0) + token.length;
    // A dot immediately after a token marks an abbreviation (e.g. "Alc.",
    // "C.", or "G."); it must never be treated as a full-word phrase.
    if (normalized[end] === ".") continue;
    if (token.replace(/-/g, "").length > 1 && !nonNameTokens.has(token)) {
      tokens.push(token);
      tokens.push(...germanUmlautVariants(token));
    }
  }
  const keys = new Set(tokens);
  for (let index = 0; index < tokens.length - 1; index++) {
    keys.add(tokens[index] + "-" + tokens[index + 1]);
  }
  return keys;
}

export function participantHasSharedNamePhrase(observed: unknown, canonical: unknown): boolean {
  const observedPhrases = phraseKeys(observed);
  const canonicalPhrases = phraseKeys(canonical);
  for (const phrase of observedPhrases) {
    if (canonicalPhrases.has(phrase)) return true;
  }
  return false;
}

export function participantPairMatchesByNamePhrases(
  observed: readonly [unknown, unknown],
  canonical: readonly [unknown, unknown],
): boolean {
  return (
    participantHasSharedNamePhrase(observed[0], canonical[0]) &&
    participantHasSharedNamePhrase(observed[1], canonical[1])
  ) || (
    participantHasSharedNamePhrase(observed[0], canonical[1]) &&
    participantHasSharedNamePhrase(observed[1], canonical[0])
  );
}
