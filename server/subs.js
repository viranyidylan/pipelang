// Subtitles (WebVTT) -> timed words, the same shape as a transcript: [{ word, start, end }].
// Human-made YouTube subtitles become a lesson's transcript for free (no Scribe).

const time = (t) => {
  const [h, m, s] = t.includes(':') && t.split(':').length === 3 ? t.split(':') : ['0', ...t.split(':')];
  return Number(h) * 3600 + Number(m) * 60 + Number(s.replace(',', '.'));
};

const clean = (line) => line
  .replace(/<[^>]+>/g, '') // <c>, <00:00:01.000>, <v Speaker>
  .replace(/\[[^\]]*\]|\([A-ZÄÖÜ ]+\)/g, '') // [Musik], [Applaus], (LACHEN)
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/^\s*-\s*/, '') // dialogue dashes
  .trim();

export function vttToWords(vtt) {
  const words = [];
  let prevLines = new Set();
  for (const block of String(vtt).replace(/\r/g, '').split(/\n\n+/)) {
    const lines = block.split('\n');
    const k = lines.findIndex((l) => l.includes('-->'));
    if (k < 0) continue;
    const [a, b] = lines[k].split('-->').map((x) => x.trim().split(/\s+/)[0]);
    const start = time(a);
    const end = time(b);
    const textLines = lines.slice(k + 1).map(clean).filter(Boolean);
    // Rolling captions repeat the previous cue's line; keep only what's new.
    const fresh = textLines.filter((l) => !prevLines.has(l));
    prevLines = new Set(textLines);
    const cueWords = fresh.join(' ').split(/\s+/).filter(Boolean);
    if (!cueWords.length || !(end > start)) continue;
    // Spread the cue's time across its words in proportion to their length.
    const total = cueWords.reduce((n, w) => n + w.length + 1, 0);
    let t = start;
    for (const w of cueWords) {
      const d = ((w.length + 1) / total) * (end - start);
      words.push({ word: w, start: round(t), end: round(t + d) });
      t += d;
    }
  }
  return words;
}

const round = (x) => Math.round(x * 1000) / 1000;

// The words between from and to (seconds), shifted to start at 0: a part's share of the subtitles.
export function sliceWords(words, from, to) {
  return words
    .filter((w) => w.start >= from && w.start < to)
    .map((w) => ({ ...w, start: round(w.start - from), end: round(Math.min(w.end, to) - from) }));
}
