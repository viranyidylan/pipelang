import express from 'express';
import * as db from './db.js';
import { rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { TranslateError } from './translate.js';
import { providers } from './providers.js';
import { saveUpload, receiveUpload, attachUpload, align } from './media.js';
import { prepare, imports, importYoutube, splitUploadIfLong } from './lessons.js';
import { lemmatizeText } from './lemmas.js';
import { LANGUAGES, isLang, languageList } from './languages.js';

export const app = express();
app.use(express.json({ limit: '2mb' }));
app.use('/media/tts', express.static(db.TTS_DIR, { maxAge: '30d', immutable: true }));
app.use('/media/files', express.static(db.MEDIA_DIR)); // supports Range requests, so seeking works

// The language picker: every language, with how many texts you have in it.
app.get('/api/languages', (req, res) => {
  const counts = db.textCounts();
  const known = db.knownCounts();
  const seen = db.seenCounts();
  res.json(languageList().map((l) => ({ ...l, texts: counts[l.code] ?? 0, known: known[l.code] ?? 0, seen: seen[l.code] ?? 0 })));
});

const badLang = (res) => res.status(400).json({ error: 'Unknown language' });

app.get('/api/texts', (req, res) => (isLang(req.query.lang) ? res.json(db.listTexts(req.query.lang)) : badLang(res)));

app.post('/api/texts', (req, res) => {
  const lang = req.body?.lang;
  if (!isLang(lang)) return badLang(res);
  const title = String(req.body?.title ?? '').trim() || 'Untitled';
  const body = String(req.body?.body ?? '').trim();
  if (!body) return res.status(400).json({ error: 'Text is empty' });
  const id = db.createText(lang, title, body);
  lemmatizeText(id); // free and local, in the background (known-word counts)
  res.status(201).json({ id });
});

// Audio/video only: the transcript becomes the text. Raw file body, like the media upload.
app.post('/api/texts/from-media', async (req, res) => {
  const lang = req.get('X-Lang');
  if (!isLang(lang)) return badLang(res);
  const title = decodeURIComponent(req.get('X-Title') || '').trim() || 'Untitled';
  let upload;
  try {
    upload = await receiveUpload(req);
    // A long recording (audiobook) becomes a collection of ~30-min parts, each transcribed when opened.
    const collectionId = upload.kind === 'audio' ? await splitUploadIfLong(upload.path, lang, title) : null;
    if (collectionId) return res.status(201).json({ collectionId });
    const id = db.createText(lang, title, '');
    attachUpload(id, upload);
    res.status(202).json({ id });
  } catch (e) {
    console.error(e);
    if (upload) rmSync(upload.path, { force: true });
    res.status(500).json({ error: `Upload failed: ${e.message}` });
  }
});

// --- YouTube import and collections ---
// POST /api/import/youtube { url, lang } -> { importId }; progress at GET /api/imports/:id.
app.post('/api/import/youtube', (req, res) => {
  const { url, lang } = req.body ?? {};
  if (!isLang(lang)) return badLang(res);
  if (!/^https?:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//.test(String(url))) {
    return res.status(400).json({ error: 'That doesn\'t look like a YouTube link' });
  }
  res.status(202).json({ importId: importYoutube(String(url), lang) });
});
app.get('/api/imports/:id', (req, res) => {
  const job = imports.get(Number(req.params.id));
  job ? res.json(job) : res.status(404).json({ error: 'Not found' });
});

// Opening a lesson: download/transcribe it if needed, then the next one in its collection.
// Never more than one ahead (see lessons.js).
app.post('/api/texts/:id/prepare', (req, res) => {
  const id = Number(req.params.id);
  if (!db.getLessonRow(id)) return res.status(404).json({ error: 'Not found' });
  const next = db.nextLesson(id);
  prepare(id).then(() => next && prepare(next)).catch((e) => console.error(e));
  res.status(202).json({ ok: true });
});

app.get('/api/collections/:id', (req, res) => {
  const c = db.getCollection(Number(req.params.id));
  c ? res.json(c) : res.status(404).json({ error: 'Not found' });
});
app.post('/api/collections', (req, res) => {
  const { lang } = req.body ?? {};
  const title = String(req.body?.title ?? '').trim();
  if (!isLang(lang)) return badLang(res);
  if (!title) return res.status(400).json({ error: 'Give the collection a name' });
  res.status(201).json({ id: db.createCollection(lang, title, 'own') });
});
app.delete('/api/collections/:id', (req, res) => {
  db.deleteCollection(Number(req.params.id)) ? res.status(204).end() : res.status(404).json({ error: 'Not found' });
});
// { ids }: the collection's lessons in their new order.
app.post('/api/collections/:id/order', (req, res) => {
  db.orderCollection(Number(req.params.id), (req.body?.ids ?? []).map(Number));
  res.status(204).end();
});
// { collectionId }: move a text into a collection (at the end), or out of it with null.
app.patch('/api/texts/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!db.getLessonRow(id)) return res.status(404).json({ error: 'Not found' });
  const cid = req.body?.collectionId == null ? null : Number(req.body.collectionId);
  if (cid != null && !db.getCollection(cid)) return res.status(404).json({ error: 'No such collection' });
  db.moveText(id, cid);
  res.status(204).end();
});
app.put('/api/texts/:id/done', (req, res) => { db.setDone(Number(req.params.id)); res.status(204).end(); });

app.get('/api/texts/:id', (req, res) => {
  const text = db.getText(Number(req.params.id));
  text ? res.json({ ...text, audioJob: audioJobs.get(text.id) ?? null }) : res.status(404).json({ error: 'Not found' });
});

app.delete('/api/texts/:id', (req, res) => {
  db.deleteText(Number(req.params.id)) ? res.status(204).end() : res.status(404).json({ error: 'Not found' });
});

// Two cached lookups per sentence, each made at most once:
//   POST /api/sentences/:id/translation -> { translation }  (DeepL)
//   POST /api/sentences/:id/words       -> { words }        (Gemini)
// If the same lookup is requested twice at once (e.g. prefetch + click), both share one API call.
const inFlight = new Map();

// Runs fetch for a sentence at most once at a time; concurrent callers share the same promise.
function once(kind, s, fetch, save) {
  const key = `${kind}:${s.id}`;
  if (!inFlight.has(key)) {
    inFlight.set(key, fetch(s).then((value) => { save(s.id, value); return value; }).finally(() => inFlight.delete(key)));
  }
  return inFlight.get(key);
}

// present: turns the stored value into what the client gets (e.g. a file name into a URL).
function cachedLookup(kind, field, fetch, save, present = (v) => v) {
  return async (req, res) => {
    const s = db.getSentence(Number(req.params.id));
    if (!s) return res.status(404).json({ error: 'Not found' });
    if (s[field] != null) return res.json({ [field]: s[field], cached: true });
    try {
      res.json({ [field]: present(await once(kind, s, fetch, save)), cached: false });
    } catch (e) {
      console.error(e);
      res.status(e instanceof TranslateError ? e.status : 500).json({ error: e.message });
    }
  };
}

// Mark a word seen (PUT) or unseen (DELETE), across all texts in that language.
function seen(value) {
  return (req, res) => {
    if (!isLang(req.params.lang)) return badLang(res);
    db.setSeen(req.params.lang, req.params.word, value);
    res.status(204).end();
  };
}
app.put('/api/seen/:lang/:word', seen(true));
app.delete('/api/seen/:lang/:word', seen(false));

// Give a lemma a mark (PUT /api/marks/:lang/:lemma/known|familiar|ignored), replacing any other, or clear
// it (DELETE /api/marks/:lang/:lemma). Only ever by hand, from the word pop-up.
app.put('/api/marks/:lang/:lemma/:mark', (req, res) => {
  if (!isLang(req.params.lang)) return badLang(res);
  if (!db.MARKS.includes(req.params.mark)) return res.status(400).json({ error: 'Unknown mark' });
  db.setMark(req.params.lang, req.params.lemma, req.params.mark);
  res.status(204).end();
});
app.delete('/api/marks/:lang/:lemma', (req, res) => {
  if (!isLang(req.params.lang)) return badLang(res);
  db.setMark(req.params.lang, req.params.lemma, null);
  res.status(204).end();
});

app.post('/api/sentences/:id/translation',
  cachedLookup('translation', 'translation', (s) => providers.translate(s), db.saveTranslation));
app.post('/api/sentences/:id/words',
  cachedLookup('words', 'words', (s) => providers.gloss(s), db.saveWords));

// POST /api/words-batch { ids } -> { words: { [id]: words }, error }
// Glosses several sentences (a page-view paragraph) in ONE Gemini call per ~BATCH_WORDS words.
// Sentences already glossed are skipped; ones already being looked up share that lookup.
// Each sentence's `words:<id>` key goes into inFlight, so a single lookup made meanwhile waits for the batch.
const BATCH_WORDS = 150;
app.post('/api/words-batch', async (req, res) => {
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number);
  const todo = ids.map(db.getSentence).filter((s) => s && s.words == null && !inFlight.has(`words:${s.id}`));

  // Chunks of whole sentences, one language each, of at most about BATCH_WORDS words.
  const chunks = [];
  let n = 0;
  for (const s of todo) {
    const w = s.tokens.filter((t) => t.w).length;
    const last = chunks.at(-1);
    if (last && n + w <= BATCH_WORDS && last[0].lang === s.lang) { last.push(s); n += w; } else { chunks.push([s]); n = w; }
  }
  for (const chunk of chunks) {
    const batch = providers.glossBatch(chunk).then((results) => {
      chunk.forEach((s, k) => db.saveWords(s.id, results[k]));
      return results;
    });
    chunk.forEach((s, k) => {
      const key = `words:${s.id}`;
      const p = batch.then((r) => r[k]).finally(() => inFlight.delete(key));
      // A failed batch rejects every sentence's promise at once, while the loop below is still awaiting
      // the first; without this, the others are "unhandled" and Node exits. Awaiters still see the error.
      p.catch(() => {});
      inFlight.set(key, p);
    });
  }

  const words = {};
  let error = null;
  for (const id of ids) {
    const s = db.getSentence(id);
    if (!s) continue;
    try {
      words[id] = s.words ?? (await inFlight.get(`words:${id}`)) ?? null;
    } catch (e) {
      error ??= e.message;
    }
  }
  if (error) console.error('gloss batch failed:', error);
  res.json({ words, error });
});

// POST /api/texts/:id/chunks/:size/:k/notes -> { notes, cached }
// Loop mode step 3: the points worth noticing in chunk k of a size (db.getText's `chunks`), pitched at
// that size's level, made once per size.
app.post('/api/texts/:id/chunks/:size/:k/notes', async (req, res) => {
  const text = db.getText(Number(req.params.id));
  const chunk = Object.hasOwn(text?.chunks ?? {}, req.params.size) ? text.chunks[req.params.size][Number(req.params.k)] : null;
  if (!chunk) return res.status(404).json({ error: 'Not found' });
  const [from, to] = chunk;
  const { size } = req.params;
  const stored = db.getChunkNotes(text.id, size, from, to);
  if (stored) return res.json({ notes: stored, cached: true });
  const key = `notes:${text.id}:${size}:${from}:${to}`;
  if (!inFlight.has(key)) {
    const chunkSentences = text.sentences.slice(from, to + 1).map(({ text: t, translation }) => ({ text: t, translation }));
    inFlight.set(key, providers.notes(text.id, size, from, to, chunkSentences, text.lang)
      .then((notes) => { db.saveChunkNotes(text.id, size, from, to, notes); return notes; })
      .finally(() => inFlight.delete(key)));
  }
  try {
    res.json({ notes: await inFlight.get(key), cached: false });
  } catch (e) {
    console.error(e);
    res.status(e instanceof TranslateError ? e.status : 500).json({ error: e.message });
  }
});

// POST /api/sentences/:id/audio -> { audio: url }  (TTS, generated once per sentence)
async function makeAudio(s) {
  const mp3 = await providers.tts(s, db.getNeighbours(s));
  const fileName = `${s.id}-${randomBytes(4).toString('hex')}.mp3`;
  writeFileSync(db.TTS_DIR + fileName, mp3);
  return fileName;
}
app.post('/api/sentences/:id/audio',
  cachedLookup('audio', 'audio', makeAudio, db.saveTtsPath, (fileName) => `/media/tts/${fileName}`));

// POST /api/texts/:id/audio: generate TTS for every sentence that has none, in the background,
// one at a time. Progress is reported as `audioJob` on GET /api/texts/:id.
// Stops at the first error (e.g. credits used up); whatever was generated is kept.
const audioJobs = new Map(); // textId -> { running, done, total, error }

app.post('/api/texts/:id/audio', (req, res) => {
  const id = Number(req.params.id);
  const text = db.getText(id);
  if (!text) return res.status(404).json({ error: 'Not found' });
  if (!LANGUAGES[text.lang].tts) return res.status(400).json({ error: `There is no AI voice for ${LANGUAGES[text.lang].name}` });
  if (audioJobs.get(id)?.running) return res.status(202).json({ audioJob: audioJobs.get(id) });
  const missing = text.sentences.filter((s) => !s.audio);
  const job = { running: true, done: 0, total: missing.length, error: null };
  audioJobs.set(id, job);
  (async () => {
    try {
      for (const { id: sid } of missing) {
        const s = db.getSentence(sid);
        if (s && !s.audio) await once('audio', s, makeAudio, db.saveTtsPath);
        job.done++;
      }
    } catch (e) {
      console.error(`whole-lesson audio failed for text ${id}:`, e.message);
      job.error = e.message;
    }
    job.running = false;
    if (!job.error) audioJobs.delete(id);
  })();
  res.status(202).json({ audioJob: job });
});

// Upload audio/video for a text: the raw file is the request body, its name in X-Filename.
app.post('/api/texts/:id/media', async (req, res) => {
  try {
    (await saveUpload(Number(req.params.id), req)) ? res.status(202).json({ ok: true }) : res.status(404).json({ error: 'Not found' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: `Upload failed: ${e.message}` });
  }
});

app.post('/api/texts/:id/media/align', (req, res) => {
  const row = db.getMediaRow(Number(req.params.id));
  if (!row?.media_path) return res.status(404).json({ error: 'No media for this text' });
  align(row.id);
  res.status(202).json({ ok: true });
});

