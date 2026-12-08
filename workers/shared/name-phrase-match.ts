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

type ParsedName = { tokens: string[]; initials: string[] };

function parseName(value: unknown): ParsedName {
  const normalized = normalizePhraseText(value);
  const tokens: string[] = [];
  const initials: string[] = [];
  for (const match of normalized.matchAll(/[a-z]+(?:-[a-z]+)*/g)) {
    const token = match[0];
    const end = (match.index ?? 0) + token.length;
    if (normalized[end] === "." || token.length === 1) {
      if (token.length === 1) initials.push(token);
      continue;
    }
    if (!NON_NAME_TOKENS.has(token)) tokens.push(token);
  }
  return { tokens, initials };
}

function phraseKeys(value: unknown): Set<string> {
  const tokens = parseName(value).tokens.flatMap(token => [token, ...germanUmlautVariants(token)]);
  const keys = new Set(tokens);
  for (let index = 0; index < tokens.length - 1; index++) {
    keys.add(tokens[index] + "-" + tokens[index + 1]);
  }
  return keys;
}

function tokenMatches(a: string, b: string): boolean {
  const aKeys = new Set([a, ...germanUmlautVariants(a)]);
  return [b, ...germanUmlautVariants(b)].some(token => aKeys.has(token));
}

export function participantHasSharedNamePhrase(observed: unknown, canonical: unknown): boolean {
  const observedName = parseName(observed);
  const canonicalName = parseName(canonical);
  const observedMatched = observedName.tokens.filter(token =>
    canonicalName.tokens.some(candidate => tokenMatches(token, candidate)));
  const canonicalMatched = canonicalName.tokens.filter(token =>
    observedName.tokens.some(candidate => tokenMatches(token, candidate)));
  const unmatchedObserved = observedName.tokens.filter(token =>
    !canonicalName.tokens.some(candidate => tokenMatches(token, candidate)));
  const unmatchedCanonical = canonicalName.tokens.filter(token =>
    !observedName.tokens.some(candidate => tokenMatches(token, candidate)));

  // If both sides have full multi-token names, require every token to match,
  // except for one additional middle name or an initial-expanded given name.
  // This rejects both "Talajka Tomas" -> "Tomas Lanik" and surname-only
  // overlaps such as "Joaquin Aguilar Cardozo" -> "Federico Aguilar Cardozo".
  if (observedName.tokens.length >= 2 && canonicalName.tokens.length >= 2) {
    if (!unmatchedObserved.length && !unmatchedCanonical.length) return true;
    if (unmatchedObserved.length === 1 && !unmatchedCanonical.length) {
      const extra = unmatchedObserved[0];
      const expandedInitial = canonicalName.initials.some(initial => extra.startsWith(initial));
      const optionalMiddleName = canonicalName.initials.length === 0
        && observedName.tokens.length === canonicalName.tokens.length + 1;
      if (expandedInitial || optionalMiddleName) return true;
    }
    if (unmatchedCanonical.length === 1 && !unmatchedObserved.length) {
      const extra = unmatchedCanonical[0];
      const expandedInitial = observedName.initials.some(initial => extra.startsWith(initial));
      const optionalMiddleName = observedName.initials.length === 0
        && canonicalName.tokens.length === observedName.tokens.length + 1;
      if (expandedInitial || optionalMiddleName) return true;
    }
    return false;
  }

  const observedPhrases = phraseKeys(observed);
  const canonicalPhrases = phraseKeys(canonical);
  return [...observedPhrases].some(phrase => canonicalPhrases.has(phrase));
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
