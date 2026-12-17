// Same rule as the server (server/db.js wordKey), so "Ház" and "ház" are one word.
export const wordKey = (w, lang) => w.normalize('NFC').toLocaleLowerCase(lang);

// "48% seen · 3% known": the share of the text's running words you've clicked (seen) and marked known.
// Both count every occurrence, so common words weigh most: what matters for following a text.
export function coverageText({ seenTokens, knownTokens, tokens, knownLemmas, lemmas }) {
  if (!tokens) return null;
  const pct = (n) => Math.round((100 * n) / tokens);
  return {
    text: `${pct(seenTokens)}% seen · ${pct(knownTokens)}% known`,
    title: `Of the ${tokens} words in the text, ${pct(seenTokens)}% are words you've clicked (seen) and `
      + `${pct(knownTokens)}% are words you've marked known (${knownLemmas} of its ${lemmas} distinct words)`,
  };
}

// The same from a server row (texts, collections, lessons). Null until the text has words.
export const knownSummary = (r) => (r?.token_count ? coverageText({
  seenTokens: r.seen_tokens, knownTokens: r.known_tokens, tokens: r.token_count, knownLemmas: r.known_count, lemmas: r.lemma_count,
}) : null);
