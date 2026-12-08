/**
 * Strict participant-name evidence for bookmaker fixture matching.
 *
 * A valid phrase is a complete alphanumeric word (or a hyphenated compound)
 * longer than an initial. Initials such as "C." and "H." are discarded.
 * Token order is irrelevant; a hyphenated compound also matches the same
 * adjacent words written with a space.
 */
const NON_NAME_TOKENS = new Set(["typ", "type", "player", "zawodnik", "zawodniczka", "winner", "loser"]);

function normalizePhraseText(value: unknown): string {
  return String(value ?? "")
    .replace(/[äÄ]/g, "ae").replace(/[öÖ]/g, "oe").replace(/[üÜ]/g, "ue")
    .replace(/[ßẞ]/g, "ss").replace(/[æÆ]/g, "ae").replace(/[œŒ]/g, "oe")
    .replace(/[øØ]/g, "o").replace(/[łŁ]/g, "l").replace(/[đĐ]/g, "d")
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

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

function fullNameTokenCount(value: unknown): number {
  const normalized = normalizePhraseText(value);
  let count = 0;
  for (const match of normalized.matchAll(/[a-z]+(?:-[a-z]+)*/g)) {
    const token = match[0];
    const end = (match.index ?? 0) + token.length;
    if (normalized[end] !== "." && token.replace(/-/g, "").length > 1 && !NON_NAME_TOKENS.has(token)) count++;
  }
  return count;
}

function phraseKeys(value: unknown): Set<string> {
  const normalized = normalizePhraseText(value);
  const tokens: string[] = [];
  for (const match of normalized.matchAll(/[a-z]+(?:-[a-z]+)*/g)) {
    const token = match[0];
    const end = (match.index ?? 0) + token.length;
    // A dot immediately after a token marks an abbreviation (e.g. "Alc.",
    // "C.", or "G."); it must never be treated as a full-word phrase.
    if (normalized[end] === ".") continue;
    if (token.replace(/-/g, "").length > 1 && !NON_NAME_TOKENS.has(token)) {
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
  const shared = [...observedPhrases].filter(phrase => canonicalPhrases.has(phrase));
  // When both sides provide at least two full tokens, one shared given name or
  // surname is not enough. Require two independent full-name phrases. This
  // rejects "Talajka Tomas" -> "Tomas Lanik" while retaining transliterations
  // such as "Moeller Elmer" -> "Elmer Moller" and middle-name variants.
  const requiredMatches = fullNameTokenCount(observed) >= 2 && fullNameTokenCount(canonical) >= 2 ? 2 : 1;
  return shared.length >= requiredMatches;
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
