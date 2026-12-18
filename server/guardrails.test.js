// Run with: node guardrails.test.js
// The cost rule, enforced: paid providers are replaced by counting fakes, and the tests fail if any
// change makes the app pay twice for the same thing, skip a cache, or stop batching.
// Uses a throwaway library in a temp folder; makes no network calls.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'pipelang-guardrails-'));
process.env.PIPELANG_DATA_DIR = dir;
process.env.STT_ENGINE = 'whisper'; // never Scribe, even if the transcribe fake were bypassed
const db = await import('./db.js');
const { raw, providers } = await import('./providers.js');
const { app } = await import('./app.js');
const { resumeAlignments } = await import('./media.js');
const { yt } = await import('./youtube.js');
const { ff } = await import('./split.js');
const { writeFileSync } = await import('node:fs');
const { lem, lemmatizeText } = await import('./lemmas.js');
// Fake lemmatizer: strips a final -n, so "Katzen" and "Katze" share a lemma.
lem.run = async (lang, words) => words.map((w) => w.replace(/n$/, ''));

// --- Counting fakes for every paid call ---
const calls = { translate: 0, gloss: 0, glossBatch: 0, notes: 0, tts: 0, transcribe: 0, download: 0 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
raw.translate = async (text) => { calls.translate++; await sleep(30); return `EN: ${text}`; };
raw.gloss = async (text, tokens) => { calls.gloss++; await sleep(30); return glossesFor(tokens); };
raw.glossBatch = async (ss) => { calls.glossBatch++; await sleep(30); return ss.map((s) => glossesFor(s.tokens)); };
raw.notes = async () => { calls.notes++; await sleep(30); return { points: [] }; };
raw.tts = async () => { calls.tts++; await sleep(30); return Buffer.from('fake mp3'); };
raw.transcribe = async () => {
  calls.transcribe++;
  await sleep(30);
  return [{ word: 'Molo.', start: 0, end: 0.5 }, { word: 'Unjani?', start: 0.6, end: 1.2 }];
};
// Fake YouTube: a 40-video playlist, a 2-hour video without chapters, and one video with subtitles.
const SUBBED = 'https://www.youtube.com/watch?v=subbed';
yt.info = async (url) => {
  if (url.includes('list=')) {
    return { type: 'playlist', title: 'Hörbuch', entries: Array.from({ length: 40 }, (_, k) => ({ url: `https://www.youtube.com/watch?v=v${40 - k}`, title: `Teil ${40 - k}`, duration: 300 })) };
  }
  if (url.includes('long')) return { type: 'video', title: 'Buch', duration: 7200, chapters: [] };
  return { type: 'video', title: 'Kurz', duration: 120, chapters: [] };
};
yt.downloadAudio = async (url, base) => { calls.download++; writeFileSync(`${base}.m4a`, 'audio'); return `${base}.m4a`; };
yt.downloadSubs = async (url, lang, base) => {
  if (url !== SUBBED) return null;
  writeFileSync(`${base}.${lang}.vtt`, 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nHallo Welt.\n');
  return `${base}.${lang}.vtt`;
};
ff.duration = async (file) => (file.includes('import-') ? 7200 : 60); // only the long-video import is long
ff.chapters = async () => [];
ff.quietestNear = async (file, t) => t + 5; // pretend there's a pause 5 s after each cut
ff.cut = async (src, start, end, dest) => writeFileSync(dest, 'part');

const glossesFor = (tokens) => Object.fromEntries(tokens.flatMap((t, i) => (t.w ? [[i, { lemma: t.t, gloss: 'x' }]] : [])));

const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
const post = (path, body, headers = {}) => fetch(base + path, {
  method: 'POST',
  headers: body instanceof Uint8Array ? headers : { 'Content-Type': 'application/json', ...headers },
  body: body instanceof Uint8Array ? body : JSON.stringify(body ?? {}),
}).then(async (r) => ({ status: r.status, body: await r.json() }));
const newText = async (lang, body) => db.getText((await post('/api/texts', { lang, title: 't', body })).body.id);

try {
  // T1: each lookup is paid for at most once per sentence, even when requested twice at the same time.
  {
    const [s] = (await newText('de', 'Das Haus ist alt.')).sentences;
    for (const [route, kind] of [['translation', 'translate'], ['words', 'gloss'], ['audio', 'tts']]) {
      const url = `/api/sentences/${s.id}/${route}`;
      const both = await Promise.all([post(url), post(url)]);
      const again = await post(url);
      assert.ok([...both, again].every((r) => r.status === 200), `${route}: ${JSON.stringify([...both, again])}`);
      assert.equal(again.body.cached, true, `${route} came from the cache the third time`);
      assert.equal(calls[kind], 1, `${route}: ${kind} called ${calls[kind]} times for one sentence`);
    }
    // Loop-mode notes: once per chunk and size.
    const notesUrl = `/api/texts/${s.textId}/chunks/medium/0/notes`;
    const notes = [...(await Promise.all([post(notesUrl), post(notesUrl)])), await post(notesUrl)];
    assert.ok(notes.every((r) => r.status === 200), JSON.stringify(notes));
    assert.equal(notes[2].body.cached, true);
    assert.equal(calls.notes, 1, `notes called ${calls.notes} times for one chunk`);
    // G1 at the boundary: even code that skips the cache can't pay twice.
    await assert.rejects(async () => providers.translate(db.getSentence(s.id)), /Guardrail/);
    await assert.rejects(async () => providers.notes(s.textId, 'medium', 0, 0, 'x', 'de'), /Guardrail/);
    // Each size's notes are pitched at its level, so the same sentence range is made once per size.
    const beginnerUrl = `/api/texts/${s.textId}/chunks/beginner/0/notes`;
    assert.equal((await post(beginnerUrl)).body.cached, false);
    assert.equal((await post(beginnerUrl)).body.cached, true);
    assert.equal(calls.notes, 2, 'beginner notes are their own call, made once');
    // Notes from before levels (size '') still serve easy/medium/hard, but not beginner.
    const [o] = (await newText('de', 'Der Hund schläft.')).sentences;
    db.saveChunkNotes(o.textId, '', 0, 0, { points: [] });
    assert.equal((await post(`/api/texts/${o.textId}/chunks/hard/0/notes`)).body.cached, true);
    assert.equal(calls.notes, 2, 'old notes served hard without a call');
    assert.equal((await post(`/api/texts/${o.textId}/chunks/beginner/0/notes`)).body.cached, false);
    assert.equal(calls.notes, 3);
    // G3: no AI voice for Xhosa, and no call made.
    const [x] = (await newText('xh', 'Molo.')).sentences;
    assert.equal((await post(`/api/sentences/${x.id}/audio`)).status, 400);
    assert.equal((await post(`/api/texts/${x.textId}/audio`)).status, 400);
    assert.equal(calls.tts, 1, 'Xhosa TTS made no call');
  }

  // T2: a recording is transcribed once, however often it's retried or the server restarts.
  {
    const waitReady = async (id) => {
      for (let k = 0; k < 100 && db.getMediaRow(id).media_status === 'aligning'; k++) await sleep(20);
      assert.equal(db.getMediaRow(id).media_status, 'ready', JSON.stringify(db.getText(id).media));
    };
    const { id } = (await post('/api/texts/from-media', new Uint8Array([1, 2, 3]), { 'X-Lang': 'xh', 'X-Title': 'audio' })).body;
    await waitReady(id);
    assert.equal(calls.transcribe, 1);
    assert.equal(db.getText(id).sentences.length, 2, 'transcript became the text');

    await post(`/api/texts/${id}/media/align`); // retry / realign
    await waitReady(id);
    db.setMedia(id, { media_status: 'aligning' }); // as if the server died mid-alignment
    await resumeAlignments(); // what a restart does
    await waitReady(id);
    assert.equal(calls.transcribe, 1, `retry + restart re-transcribed (${calls.transcribe} calls)`);

    await post(`/api/texts/${id}/media`, new Uint8Array([4, 5, 6]), { 'X-Filename': 'new.mp3' }); // a new recording
    await waitReady(id);
    assert.equal(calls.transcribe, 2, 'a replaced recording is transcribed once');
    // G2 at the boundary: transcribing a file that already has its words is refused.
    await assert.rejects(async () => providers.transcribe(db.getMediaRow(id).media_path, 'xh'), /Guardrail/);
  }

  // T3: page-view glosses are batched: one Gemini request for a paragraph, none for repeats.
  {
    const t = await newText('de', 'Eins ist hier. Zwei ist da. Drei geht. Vier kommt. Fünf bleibt.');
    const ids = t.sentences.map((s) => s.id);
    assert.equal(ids.length, 5);
    const r = await post('/api/words-batch', { ids });
    assert.equal(r.body.error, null);
    assert.ok(ids.every((id) => r.body.words[id]?.[0]), `every sentence glossed: ${JSON.stringify(r.body)}`);
    assert.equal(calls.glossBatch, 1, 'one request for the paragraph');
    for (const id of ids) assert.equal((await post(`/api/sentences/${id}/words`)).body.cached, true);
    await post('/api/words-batch', { ids });
    assert.equal(calls.glossBatch, 1, 'a fully glossed paragraph makes no request');
    assert.equal(calls.gloss, 1, 'no single-sentence requests (only T1\'s)');
  }

  // T3b: a failed batch (Gemini 503) is reported to the client, and doesn't crash the server.
  {
    const t = await newText('de', 'Sechs ist neu. Sieben ist neu. Acht ist neu.');
    const ok = raw.glossBatch;
    raw.glossBatch = async () => { await sleep(10); throw Object.assign(new Error('Gemini is overloaded'), { status: 503 }); };
    const r = await post('/api/words-batch', { ids: t.sentences.map((s) => s.id) });
    raw.glossBatch = ok;
    assert.match(r.body.error, /overloaded/);
    await sleep(50); // an unhandled rejection would have killed the process by now
    assert.equal((await fetch(`${base}/api/languages`)).status, 200, 'server still up');
  }

  // T4: collections are lazy. Importing downloads and transcribes nothing; opening a lesson prepares
  // it and the next one only: never more than one ahead, never twice.
  {
    const get = (path) => fetch(base + path).then((r) => r.json());
    const waitImport = async (importId) => {
      for (let k = 0; k < 100; k++) {
        const job = await get(`/api/imports/${importId}`);
        if (job.status === 'done' || job.status === 'error') return job;
        await sleep(20);
      }
      throw new Error('import never finished');
    };
    const settled = async () => { // every lesson out of downloading/aligning
      for (let k = 0; k < 200; k++) {
        if (!db.listTexts('de').collections.length) return;
        const busy = db.getCollection(cid).lessons.some((l) => ['downloading', 'aligning'].includes(l.media_status));
        if (!busy) return;
        await sleep(20);
      }
    };
    const before = { download: calls.download, transcribe: calls.transcribe };
    const job = await waitImport((await post('/api/import/youtube', { url: 'https://www.youtube.com/watch?v=v1&list=PL1', lang: 'de' })).body.importId);
    assert.equal(job.status, 'done', JSON.stringify(job));
    const cid = job.collectionId;
    let lessons = db.getCollection(cid).lessons;
    assert.equal(lessons.length, 40);
    assert.deepEqual(lessons.slice(0, 3).map((l) => l.title), ['Teil 1', 'Teil 2', 'Teil 3'], 'ordered by part number');
    assert.ok(lessons.every((l) => l.media_status === 'remote'));
    assert.deepEqual([calls.download, calls.transcribe], [before.download, before.transcribe], 'importing a playlist downloads nothing');

    const open = async (k) => { await post(`/api/texts/${lessons[k].id}/prepare`); await sleep(30); await settled(); };
    await open(4); // lesson 5
    lessons = db.getCollection(cid).lessons;
    assert.deepEqual(lessons.map((l) => l.media_status).slice(3, 7), ['remote', 'ready', 'ready', 'remote'], 'lesson 5 and the next one only');
    assert.deepEqual([calls.download - before.download, calls.transcribe - before.transcribe], [2, 2]);
    await open(5); // lesson 6: only lesson 7 is new
    assert.deepEqual([calls.download - before.download, calls.transcribe - before.transcribe], [3, 3]);
    await open(4); // lesson 5 again: nothing
    assert.deepEqual([calls.download - before.download, calls.transcribe - before.transcribe], [3, 3]);
    await resumeAlignments(); // a restart leaves remote and pending lessons alone
    assert.equal(calls.transcribe - before.transcribe, 3);
    assert.equal(db.getText(lessons[4].id).collection.nextId, lessons[5].id);
  }

  // T5: human-made subtitles are the transcript; Scribe is never called for them.
  {
    const before = calls.transcribe;
    const { importId } = (await post('/api/import/youtube', { url: SUBBED, lang: 'de' })).body;
    let job;
    for (let k = 0; k < 100 && !['done', 'error'].includes((job = await (await fetch(`${base}/api/imports/${importId}`)).json()).status); k++) await sleep(20);
    assert.ok(job.textId, JSON.stringify(job));
    await post(`/api/texts/${job.textId}/prepare`);
    for (let k = 0; k < 100 && db.getMediaRow(job.textId).media_status !== 'ready'; k++) await sleep(20);
    const t = db.getText(job.textId);
    assert.equal(t.media.status, 'ready');
    assert.equal(t.sentences[0].text, 'Hallo Welt.');
    assert.equal(calls.transcribe, before, 'subtitles cost no transcription');
  }

  // T6: a long video is split into ~30-min parts, and none is transcribed until opened.
  {
    const before = calls.transcribe;
    const { importId } = (await post('/api/import/youtube', { url: 'https://www.youtube.com/watch?v=long', lang: 'de' })).body;
    let job;
    for (let k = 0; k < 100 && !['done', 'error'].includes((job = await (await fetch(`${base}/api/imports/${importId}`)).json()).status); k++) await sleep(20);
    assert.equal(job.status, 'done', JSON.stringify(job));
    const parts = db.getCollection(job.collectionId).lessons;
    assert.equal(parts.length, 4);
    assert.ok(parts.every((p) => p.media_status === 'pending'));
    assert.equal(Math.round(parts[0].duration), 1805, 'the cut moved into the pause');
    assert.equal(calls.transcribe, before, 'splitting transcribes nothing');
  }

  // T7: known-word counts are by lemma, and only words marked known count.
  {
    const { id } = (await post('/api/texts', { lang: 'de', title: 'Lemmas', body: 'Die Katze sah Katzen. Die Katze schlief.' })).body;
    await lemmatizeText(id);
    const stats = () => db.listTexts('de').texts.find((x) => x.id === id);
    // die, katze (katze + katzen), sah, schlief -> 4 lemmas; 7 running words
    assert.deepEqual([stats().lemma_count, stats().token_count, stats().known_count], [4, 7, 0]);
    const mark = (lemma, m) => fetch(`${base}/api/marks/de/${lemma}${m ? `/${m}` : ''}`, { method: m ? 'PUT' : 'DELETE' });
    assert.equal((await mark('Katze', 'known')).status, 204);
    assert.deepEqual([stats().known_count, stats().known_tokens], [1, 3], 'Katze and Katzen both count as known');
    assert.deepEqual(db.getText(id).known, ['katze']);
    await fetch(`${base}/api/seen/de/Katzen`, { method: 'PUT' });
    assert.equal(stats().seen_tokens, 1, 'seen counts exact forms: Katzen, not Katze');
    await mark('katze', null);
    assert.equal(stats().known_count, 0);
    // A lemma has one mark: familiar replaces known, and counts nowhere.
    await mark('katze', 'known');
    await mark('katze', 'familiar');
    assert.deepEqual([db.getText(id).known, db.getText(id).familiar, stats().known_count], [[], ['katze'], 0]);
    assert.equal(stats().lemma_count, 4, 'familiar words still count as words');
    // Ignored: out of every count, seen included (Katzen was seen above).
    await mark('katze', 'ignored');
    assert.deepEqual(db.getText(id).ignored, ['katze']);
    assert.deepEqual([stats().lemma_count, stats().token_count, stats().seen_tokens], [3, 4, 0]);
    assert.equal(db.getText(id).familiar.length, 0, 'ignoring replaced familiar');
    await mark('katze', null);
    assert.deepEqual([stats().lemma_count, stats().token_count, stats().seen_tokens], [4, 7, 1], 'un-ignoring brings it all back');
    assert.equal((await mark('katze', 'nonsense')).status, 400);
    assert.equal(calls.gloss, 1, 'counting lemmas costs no Gemini calls');
  }

  console.log('guardrails: all tests passed', JSON.stringify(calls));
} finally {
  server.close();
  rmSync(dir, { recursive: true, force: true });
}
