// Align Whisper's timed words to our known text, to get per-sentence (and per-word) timestamps.
//
// sentences: [{ tokens: [{ t, w }] }]   (from segment.js)
// heard:     [{ word, start, end }]     (from Whisper, in seconds)
// Returns:   [{ start, end, words: { [tokenIndex]: [start, end] } }] one entry per sentence.

const PAD = 0.15; // seconds of breathing room around each sentence, so words aren't clipped

export function normalize(word) {
  return word.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

// Similarity 0..1 from edit distance, so slightly misheard words still count as a match.
// Called millions of times for long recordings, so it reuses two buffers instead of allocating.
let rowA = new Int32Array(64), rowB = new Int32Array(64);
function similarity(a, b) {
  if (a === b) return 1;
  if (!a || !b) return 0;
  const m = a.length, n = b.length;
  if (n + 1 > rowA.length) { rowA = new Int32Array(2 * n + 2); rowB = new Int32Array(2 * n + 2); }
  let prev = rowA, cur = rowB;
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const sub = prev[j - 1] + (ca === b.charCodeAt(j - 1) ? 0 : 1);
      const del = prev[j] + 1, ins = cur[j - 1] + 1;
      cur[j] = sub < del ? (sub < ins ? sub : ins) : (del < ins ? del : ins);
    }
    const t = prev; prev = cur; cur = t;
  }
  return 1 - prev[n] / Math.max(m, n);
}

const GAP = -0.4; // cost of skipping a word on either side
const matchScore = (sim) => (sim >= 0.5 ? sim : sim - 1); // reward close words, penalize unrelated ones

// Needleman–Wunsch global alignment, banded: only cells within ±B of the scaled diagonal
// (j ≈ i·n/m) are scored, so memory is O(m·B) instead of O(m·n). An hour of speech
// (~9,000 words each side) would need ~400 MB unbanded.
// Returns pairs [i, j] of matched indices (ref i, heard j).
function alignSequences(ref, hyp) {
  const m = ref.length, n = hyp.length;
  if (!m || !n) return [];
  // Wide enough for the length difference plus local drift (skipped intros, misheard stretches).
  const B = Math.max(200, Math.abs(m - n) + Math.ceil(0.03 * Math.max(m, n)));
  const W = 2 * B + 2; // row width; a row's band is at most 2B+1 cells
  const lo = new Int32Array(m + 1);
  const hi = new Int32Array(m + 1);
  for (let i = 0; i <= m; i++) {
    const c = Math.round((i * n) / m);
    lo[i] = Math.max(0, c - B);
    hi[i] = Math.min(n, c + B);
  }
  const score = new Float32Array((m + 1) * W).fill(-Infinity);
  const move = new Uint8Array((m + 1) * W); // 0 diag, 1 up (skip ref), 2 left (skip heard)
  const at = (i, j) => (j < lo[i] || j > hi[i] ? -1 : i * W + j - lo[i]);
  const get = (i, j) => { const k = at(i, j); return k < 0 ? -Infinity : score[k]; };

  for (let i = 0; i <= m; i++) {
    for (let j = lo[i]; j <= hi[i]; j++) {
      const k = i * W + j - lo[i];
      if (i === 0) { score[k] = j * GAP; move[k] = 2; continue; }
      if (j === 0) { score[k] = i * GAP; move[k] = 1; continue; }
      const diag = get(i - 1, j - 1) + matchScore(similarity(ref[i - 1], hyp[j - 1]));
      const up = get(i - 1, j) + GAP;
      const left = (j > lo[i] ? score[k - 1] : -Infinity) + GAP;
      if (diag >= up && diag >= left) { score[k] = diag; move[k] = 0; }
      else if (up >= left) { score[k] = up; move[k] = 1; }
      else { score[k] = left; move[k] = 2; }
    }
  }
  const pairs = [];
  for (let i = m, j = n; i > 0 || j > 0; ) {
    const mv = move[at(i, j)];
    if (i > 0 && j > 0 && mv === 0) {
      if (similarity(ref[i - 1], hyp[j - 1]) >= 0.5) pairs.push([i - 1, j - 1]);
      i--; j--;
    } else if (i > 0 && (mv === 1 || j === 0)) i--;
    else j--;
  }
  return pairs.reverse();
}

export function alignSentences(sentences, heard) {
  // Flatten our word tokens, remembering which sentence/token each came from.
  const refs = [];
  sentences.forEach((s, si) => s.tokens.forEach((tok, ti) => {
    if (tok.w && normalize(tok.t)) refs.push({ si, ti, norm: normalize(tok.t) });
  }));
  const hyp = heard.map((h) => ({ ...h, norm: normalize(h.word) })).filter((h) => h.norm);

  const result = sentences.map(() => ({ start: null, end: null, words: {} }));
  for (const [i, j] of alignSequences(refs.map((r) => r.norm), hyp.map((h) => h.norm))) {
    const { si, ti } = refs[i];
    const { start, end } = hyp[j];
    const r = result[si];
    r.words[ti] = [start, end];
    if (r.start == null || start < r.start) r.start = start;
    if (r.end == null || end > r.end) r.end = end;
  }

  fillGaps(result, hyp.at(-1)?.end ?? 0);

  // Pad each sentence a little. If the gap to a neighbour is too small for both paddings,
  // the boundary goes in the middle of the gap, so neighbours never overlap.
  return result.map((r, k) => {
    const prev = result[k - 1];
    const next = result[k + 1];
    const startLimit = prev ? Math.min(r.start, (prev.end + r.start) / 2) : 0;
    const endLimit = next ? Math.max(r.end, (r.end + next.start) / 2) : Infinity;
    return {
      start: Math.max(startLimit, r.start - PAD),
      end: Math.min(endLimit, r.end + PAD),
      words: r.words,
    };
  });
}

// Sentences with no matched words get the time between their matched neighbours,
// shared out in proportion to their length.
function fillGaps(result, totalEnd) {
  let k = 0;
  while (k < result.length) {
    if (result[k].start != null) { k++; continue; }
    let e = k;
    while (e < result.length && result[e].start == null) e++;
    const from = k > 0 ? result[k - 1].end : 0;
    const to = e < result.length ? result[e].start : totalEnd;
    const step = (to - from) / (e - k);
    for (let x = k; x < e; x++) {
      result[x].start = from + step * (x - k);
      result[x].end = from + step * (x - k + 1);
    }
    k = e;
  }
}
