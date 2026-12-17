// Split text into sentences and word tokens using the built-in Intl.Segmenter.
import { LANGUAGES } from './languages.js';

const segmenters = {};
function seg(lang) {
  segmenters[lang] ??= {
    sentence: new Intl.Segmenter(lang, { granularity: 'sentence' }),
    word: new Intl.Segmenter(lang, { granularity: 'word' }),
    abbrev: new Set(LANGUAGES[lang].abbrev),
  };
  return segmenters[lang];
}

// True if this piece ends where the segmenter wrongly broke a sentence: after an abbreviation,
// or (in German) after an ordinal like "3.".
function falseEnd(piece, lang) {
  if (LANGUAGES[lang].ordinals && /(^|\s)\d{1,2}\.$/.test(piece)) return true;
  return seg(lang).abbrev.has((piece.match(/(\p{L}+)\.$/u)?.[1] ?? '').toLocaleLowerCase(lang));
}

export function splitSentences(body, lang) {
  const parts = [...seg(lang).sentence.segment(body.replace(/\r\n/g, '\n'))]
    .map((s) => s.segment.trim())
    .filter(Boolean);
  const out = [];
  for (const p of parts) {
    if (out.length && falseEnd(out[out.length - 1], lang)) out[out.length - 1] += ' ' + p;
    else out.push(p);
  }
  return out;
}

// Each token: { t: text, w: true if it's a word }. Joining all t's rebuilds the sentence.
// French elision: "l'homme", "qu'il", "jusqu'à" become two words (l' + homme), so each has its own
// gloss and lemma. "aujourd'hui" stays whole.
const ELISION = /^((?:[cdjlmnst]|qu|jusqu|lorsqu|puisqu|quoiqu)['’])(\p{L}.*)$/iu;

export function tokenize(sentence, lang) {
  const out = [];
  for (const s of seg(lang).word.segment(sentence)) {
    const m = LANGUAGES[lang].elision && s.isWordLike && s.segment.match(ELISION);
    if (m) out.push({ t: m[1], w: true }, { t: m[2], w: true });
    else out.push({ t: s.segment, w: Boolean(s.isWordLike) });
  }
  return out;
}

// Re-splits timed transcript words the way tokenize() splits text, so alignment compares like with
// like: Japanese transcripts don't come in the same word units, French ones keep "l'homme" whole.
// Each new word's times come from the characters it spans. Other languages pass through unchanged.
export function splitHeard(words, lang) {
  const { spaces = true, elision } = LANGUAGES[lang];
  if (spaces && !elision) return words;
  let str = '';
  const times = []; // per character: [start, end]
  words.forEach((w, k) => {
    if (k && spaces) { str += ' '; times.push(null); }
    const chars = [...w.word];
    const step = (w.end - w.start) / Math.max(chars.length, 1);
    for (let c = 0; c < w.word.length; c++) times.push([w.start + step * Math.min(c, chars.length - 1), w.start + step * Math.min(c + 1, chars.length)]);
    str += w.word;
  });
  const out = [];
  let at = 0;
  for (const tok of tokenize(str, lang)) {
    const from = at;
    at += tok.t.length;
    if (!tok.w) continue;
    const span = times.slice(from, at).filter(Boolean);
    if (span.length) out.push({ word: tok.t, start: span[0][0], end: span.at(-1)[1] });
  }
  return out;
}
