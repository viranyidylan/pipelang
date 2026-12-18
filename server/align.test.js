// Run with: node align.test.js
import assert from 'node:assert/strict';
import { alignSentences } from './align.js';
import { splitSentences, tokenize, splitHeard } from './segment.js';
import { transcriptText } from './stt.js';
import { chunkSentences, SIZES } from './chunks.js';
import { groundedPoints } from './translate.js';

const text = 'Szia! A kőből épült házainkban öröm lakni. Tegnap elmentünk a piacra.';
const sentences = splitSentences(text, 'hu').map((s) => ({ tokens: tokenize(s, 'hu') }));
assert.equal(sentences.length, 3);

// What Whisper "heard": a misheard word (házainkba), a missing word (öröm),
// an extra filler word (öö), different capitalisation and punctuation.
const heard = [
  ['Szia!', 0.0, 0.5],
  ['a', 1.0, 1.1], ['kőből', 1.1, 1.5], ['épült', 1.5, 1.9], ['házainkba', 1.9, 2.6], ['lakni.', 2.9, 3.3],
  ['öö', 3.6, 3.8],
  ['tegnap', 4.0, 4.4], ['elmentünk', 4.4, 5.0], ['a', 5.0, 5.1], ['piacra', 5.1, 5.6],
].map(([word, start, end]) => ({ word, start, end }));

const r = alignSentences(sentences, heard);
const near = (a, b) => Math.abs(a - b) < 1e-6;

assert.ok(near(r[0].start, 0) && near(r[0].end, 0.65), `sentence 1: ${JSON.stringify(r[0])}`);
assert.ok(near(r[1].start, 0.85) && near(r[1].end, 3.45), `sentence 2: ${JSON.stringify(r[1])}`);
assert.ok(near(r[2].start, 3.85) && near(r[2].end, 5.75), `sentence 3: ${JSON.stringify(r[2])}`);
assert.ok(r[1].words[6], 'misheard "házainkban" still matched');
assert.equal(r[1].words[8], undefined, 'missing "öröm" has no time');

// A sentence Whisper missed entirely gets the time between its neighbours.
const gappy = alignSentences(sentences, heard.filter((h) => h.start < 1 || h.start >= 4));
assert.ok(gappy[1].start >= gappy[0].end && gappy[1].end <= gappy[2].start, `gap fill: ${JSON.stringify(gappy)}`);

// Neighbouring sentences never overlap.
for (let k = 1; k < r.length; k++) assert.ok(r[k].start >= r[k - 1].end);

// Sentences only 0.1 s apart: the boundary falls mid-gap instead of overlapping.
const tight = alignSentences(sentences.slice(0, 2), [
  { word: 'Szia', start: 0, end: 1.0 },
  { word: 'a', start: 1.1, end: 1.2 }, { word: 'kőből', start: 1.2, end: 1.6 },
]);
assert.ok(near(tight[0].end, 1.05) && near(tight[1].start, 1.05), `tight gap: ${JSON.stringify(tight)}`);

// An hour of speech (~9,000 words): finishes quickly (banded alignment) and still lines up,
// with words dropped, misheard and filler words added along the way.
{
  let seed = 1;
  const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const syl = ['ka', 'te', 'lo', 'mi', 'szö', 'ra', 'gyu', 'ne', 'bá', 'zo'];
  const word = () => Array.from({ length: 2 + Math.floor(rand() * 3) }, () => syl[Math.floor(rand() * syl.length)]).join('');
  const sents = Array.from({ length: 900 }, () => Array.from({ length: 10 }, word));
  const long = sents.map((ws) => ({ tokens: tokenize(ws.join(' ') + '.', 'hu') }));
  const heardLong = [];
  let t = 0;
  sents.flat().forEach((w) => {
    const r = rand();
    if (r < 0.03) return; // dropped
    if (r < 0.05) heardLong.push({ word: 'öö', start: t, end: (t += 0.2) }); // filler
    heardLong.push({ word: r < 0.1 ? w.slice(0, -1) : w, start: t, end: (t += 0.4) }); // sometimes misheard
  });
  const started = Date.now();
  const out = alignSentences(long, heardLong);
  const secs = (Date.now() - started) / 1000;
  assert.ok(secs < 30, `long alignment took ${secs}s`);
  const matched = out.filter((r) => Object.keys(r.words).length >= 7).length;
  assert.ok(matched >= 0.97 * out.length, `long alignment matched only ${matched}/${out.length} sentences`);
  assert.ok(out.every((r, k) => k === 0 || r.start >= out[k - 1].start), 'long alignment is in order');
  console.log(`align: 9,000-word alignment in ${secs.toFixed(1)}s`);
}

// Sentence splitting: abbreviations and (German) ordinals don't end a sentence.
assert.deepEqual(splitSentences('Dr. Kovács megjött. Pl. holnap.', 'hu'), ['Dr. Kovács megjött.', 'Pl. holnap.']);
assert.deepEqual(
  splitSentences('Am 3. Oktober kam z. B. Dr. Müller. Im Jahr 2020. Dann nicht.', 'de'),
  ['Am 3. Oktober kam z. B. Dr. Müller.', 'Im Jahr 2020.', 'Dann nicht.'],
);
assert.deepEqual(splitSentences('Molo! Ndithetha isiXhosa kancinci.', 'xh'), ['Molo!', 'Ndithetha isiXhosa kancinci.']);

// French: elided words are split; aujourd'hui isn't. Japanese: 。 ends sentences, words without spaces.
const words = (toks) => toks.filter((t) => t.w).map((t) => t.t);
assert.deepEqual(words(tokenize("L'homme qu'il voit aujourd'hui.", 'fr')), ["L'", 'homme', "qu'", 'il', 'voit', "aujourd'hui"]);
assert.deepEqual(splitSentences('M. Dupont arrive. Il est là.', 'fr'), ['M. Dupont arrive.', 'Il est là.']);
assert.deepEqual(splitSentences('本を買いました。面白いです！', 'ja'), ['本を買いました。', '面白いです！']);
assert.equal(transcriptText([{ word: '本を', start: 0, end: 1 }, { word: '買いました。', start: 1, end: 2 }], 'ja'), '本を買いました。');
// Transcript words are re-split like the text, with times from the characters they span.
{
  const heard = splitHeard([{ word: '本を買いました。', start: 0, end: 4 }], 'ja');
  assert.deepEqual(heard.map((h) => h.word), words(tokenize('本を買いました。', 'ja')));
  assert.ok(heard.every((h, k) => h.start < h.end && (!k || h.start >= heard[k - 1].end - 1e-9)), JSON.stringify(heard));
  const fr = splitHeard([{ word: "l'homme", start: 0, end: 0.7 }, { word: 'voit', start: 0.8, end: 1 }], 'fr');
  assert.deepEqual(fr.map((h) => h.word), ["l'", 'homme', 'voit']);
  assert.ok(Math.abs(fr[0].end - 0.2) < 1e-9 && fr[2].start === 0.8);
  const de = [{ word: 'Haus', start: 0, end: 1 }];
  assert.equal(splitHeard(de, 'de'), de, 'spaced languages pass through');
}

// Loop-mode chunks, per size: every sentence, in order, no gaps; each cut at the boundary closest to the target.
for (const TARGET of Object.values(SIZES)) {
  const sent = (n) => ({ tokens: tokenize(Array.from({ length: n }, () => 'szó').join(' ') + '.', 'hu') });
  const lens = [12, 30, 25, 40, 8, 150, 20, 20, 20, 20, 20, 9, 60, 60];
  const chunks = chunkSentences(lens.map(sent), TARGET);
  assert.deepEqual(chunks.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, k) => a + k)), lens.map((_, i) => i));
  const size = ([a, b]) => lens.slice(a, b + 1).reduce((x, y) => x + y, 0);
  chunks.forEach((c, k) => {
    const next = chunks[k + 1];
    if (!next) return;
    // Taking the next sentence too would have been further from TARGET (or it's too long to share).
    assert.ok(lens[next[0]] > TARGET || Math.abs(size(c) + lens[next[0]] - TARGET) > Math.abs(size(c) - TARGET), `chunk ${k} ${JSON.stringify(chunks)}`);
  });
  if (TARGET < 150) assert.deepEqual(chunks.find(([a]) => a === 5), [5, 5], 'a sentence over the target is a chunk on its own');
  assert.deepEqual(chunkSentences([]), []);
}

// Step-3 notes must be anchored in the chunk: the quote in the text, the focus word in the quote.
{
  const chunk = 'A királykisasszony az almát ledobta. Egyszer, honnan, honnan nem, oda betörik egy legényke.';
  const pt = (quote, focus) => ({ quote, focus });
  const kept = groundedPoints([
    pt('az almát ledobta', 'almát'), // fine
    pt('Oda betörik  egy legényke', 'betörik'), // case and spacing don't matter
    pt('oda betörik egy legényke', 'lányát'), // the real bug: a focus word that isn't in the quote
    pt('a lányát adja', 'lányát'), // a quote that isn't in the chunk
    pt('almát', ''), // no focus
  ], chunk, 'hu');
  assert.deepEqual(kept.map((p) => p.focus), ['almát', 'betörik']);
  assert.equal(groundedPoints([pt('買いました', '買い')], '昨日、本を買いました。', 'ja').length, 1, 'no spaces needed');
}

console.log('align: all tests passed');
