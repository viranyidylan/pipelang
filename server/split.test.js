// Run with: node split.test.js — part planning, subtitles -> words, playlist ordering. Pure, no files.
import assert from 'node:assert/strict';
import { planParts } from './split.js';
import { vttToWords, sliceWords } from './subs.js';
import { byPartNumber } from './youtube.js';

const covers = (parts, duration) => {
  assert.equal(parts[0].start, 0);
  assert.equal(parts.at(-1).end, duration);
  parts.forEach((p, k) => {
    assert.ok(p.end > p.start, `part ${k} is empty`);
    if (k) assert.equal(p.start, parts[k - 1].end, `gap or overlap before part ${k}`);
    assert.ok(p.title, `part ${k} has a title`);
  });
};

// No chapters: a 6-hour book becomes ~30-minute parts.
{
  const parts = planParts(6 * 3600, []);
  covers(parts, 6 * 3600);
  assert.equal(parts.length, 12);
  assert.ok(parts.every((p) => Math.abs(p.end - p.start - 1800) < 1));
}

// Chapters: kept as they are, short ones merged into the next, long ones cut.
{
  const m = 60;
  const ch = (start, end, title) => ({ start: start * m, end: end * m, title });
  const parts = planParts(150 * m, [
    ch(0, 1, 'Intro'), ch(1, 20, 'Kapitel 1'), ch(20, 40, 'Kapitel 2'), ch(40, 130, 'Kapitel 3'), ch(130, 148, 'Kapitel 4'), ch(148, 150, 'Outro'),
  ]);
  covers(parts, 150 * m);
  assert.equal(parts[0].title, 'Intro', 'the 1-min intro merged into chapter 1 (keeps the first title)');
  assert.equal(parts[0].end, 20 * m);
  assert.deepEqual(parts.filter((p) => p.title.startsWith('Kapitel 3')).map((p) => p.title), ['Kapitel 3 (1/3)', 'Kapitel 3 (2/3)', 'Kapitel 3 (3/3)']);
  assert.equal(parts.at(-1).title, 'Kapitel 4', 'the 2-min outro merged into the chapter before');
  assert.equal(parts.at(-1).end, 150 * m);
}

// Subtitles: tags and sound labels stripped, rolling repeats dropped, times in order.
{
  const vtt = `WEBVTT
Kind: captions

00:00:01.000 --> 00:00:03.000
<c.colorE5E5E5>Es war einmal</c> ein Drache.

00:00:03.000 --> 00:00:05.000
Es war einmal ein Drache.
[Musik] Er hieß Lung.

00:01:05.500 --> 00:01:06.500
&quot;Komm!&quot;`;
  const words = vttToWords(vtt);
  assert.deepEqual(words.map((w) => w.word), ['Es', 'war', 'einmal', 'ein', 'Drache.', 'Er', 'hieß', 'Lung.', '"Komm!"']);
  assert.ok(words.every((w, k) => w.end > w.start && (!k || w.start >= words[k - 1].start)), JSON.stringify(words));
  assert.equal(words[0].start, 1);
  assert.equal(words.at(-1).end, 66.5);
  assert.deepEqual(sliceWords(words, 3, 60).map((w) => [w.word, w.start >= 0]), [['Er', true], ['hieß', true], ['Lung.', true]]);
}

// Playlists: ordered by part number when every title has a distinct one, else left alone.
{
  const t = (...titles) => titles.map((title) => ({ title }));
  assert.deepEqual(byPartNumber(t('Teil 2', 'Teil 49', 'Teil 10', 'Teil 1')).map((e) => e.title), ['Teil 1', 'Teil 2', 'Teil 10', 'Teil 49']);
  assert.deepEqual(byPartNumber(t('Intro', 'Teil 2', 'Teil 1')).map((e) => e.title), ['Intro', 'Teil 2', 'Teil 1']);
  assert.deepEqual(byPartNumber(t('Folge 1 (2020)', 'Folge 2 (2020)')).map((e) => e.title), ['Folge 1 (2020)', 'Folge 2 (2020)']);
}

console.log('split: all tests passed');
