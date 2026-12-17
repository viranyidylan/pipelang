// Loop-mode chunks: whole sentences, each chunk closing at the sentence boundary closest to the
// size's target in words. Computed here (not in the client) so step-3 notes have one canonical
// chunking per size to be cached against (notes are keyed by sentence range, so the sizes don't
// clash); stable because a text's sentences never change once made. Changing a target orphans notes.
export const SIZES = { easy: 40, medium: 120, hard: 180 };

const wordCount = (s) => s.tokens.filter((t) => t.w).length;

// sentences: [{ tokens }] in order. Returns [[from, to], …] inclusive sentence indices.
export function chunkSentences(sentences, TARGET = SIZES.medium) {
  const chunks = [];
  let n = 0;
  sentences.forEach((s, i) => {
    const w = wordCount(s);
    // Add the sentence if that leaves the chunk at least as close to TARGET as stopping here.
    // A sentence longer than TARGET is always a chunk on its own.
    if (chunks.length && n && w <= TARGET && Math.abs(n + w - TARGET) <= Math.abs(n - TARGET)) {
      chunks.at(-1)[1] = i;
      n += w;
    } else {
      chunks.push([i, i]);
      n = w;
    }
  });
  return chunks;
}
