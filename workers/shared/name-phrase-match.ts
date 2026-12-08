/**
 * Strict participant-name evidence for bookmaker fixture matching.
 *
 * A valid phrase is a complete alphanumeric word (or a hyphenated compound)
 * longer than one character. Initials such as "C." and "H." are discarded.
 * Token order is irrelevant; a hyphenated compound also matches the same
 * adjacent words written with a space.
 */
function phraseKeys(value: unknown): Set<string> {
  const normalized = String(value ?? "")
    .replace(/[ßẞ]/g, "ss").replace(/[æÆ]/g, "ae").replace(/[œŒ]/g, "oe")
    .replace(/[øØ]/g, "o").replace(/[łŁ]/g, "l").replace(/[đĐ]/g, "d")
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9-]+/g, " ").replace(/-+/g, "-")
    .trim().replace(/\s+/g, " ");
  const tokens = normalized.split(" ").filter(token => token.replace(/-/g, "").length > 1);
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
