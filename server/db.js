import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { splitSentences, tokenize } from './segment.js';
import { chunkSentences, SIZES } from './chunks.js';
import { LANGUAGES } from './languages.js';

// PIPELANG_DATA_DIR lets tests use a throwaway library instead of the real one.
const dataDir = process.env.PIPELANG_DATA_DIR
  ? pathToFileURL(process.env.PIPELANG_DATA_DIR.replace(/\/?$/, '/'))
  : new URL('./data/', import.meta.url);
mkdirSync(dataDir, { recursive: true });
const db = new DatabaseSync(new URL('pipelang.db', dataDir).pathname);

db.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS texts (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS sentences (
    id INTEGER PRIMARY KEY,
    text_id INTEGER NOT NULL REFERENCES texts(id) ON DELETE CASCADE,
    idx INTEGER NOT NULL,
    text TEXT NOT NULL,
    tokens_json TEXT NOT NULL,
    translation TEXT,
    words_json TEXT,
    translated_at TEXT
  );
  CREATE INDEX IF NOT EXISTS sentences_text ON sentences(text_id, idx);
`);

// Words you've clicked, across the whole library, per language. Keyed by wordKey().
// Databases from before languages keyed seen words by word alone: those were all Hungarian.
const seenTable = `CREATE TABLE IF NOT EXISTS seen_words (
    lang TEXT NOT NULL,
    word TEXT NOT NULL,
    seen_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (lang, word)
  );`;
const seenCols = db.prepare('PRAGMA table_info(seen_words)').all().map((c) => c.name);
if (seenCols.length && !seenCols.includes('lang')) {
  db.exec(`BEGIN;
    ALTER TABLE seen_words RENAME TO seen_words_old;
    ${seenTable}
    INSERT INTO seen_words (lang, word, seen_at) SELECT 'hu', word, seen_at FROM seen_words_old;
    DROP TABLE seen_words_old;
    COMMIT;`);
}
db.exec(seenTable);

// Loop mode's step-3 notes, one per chunk (chunks.js) and size, made once. The size is part of the key
// because each size's notes are pitched at its level (translate.js chunkNotes).
// Notes from before sizes had their own notes were made with one prompt (pitched at A2) for every size:
// they keep size '' and still serve easy, medium and hard (getChunkNotes), so they aren't paid for again.
const notesTable = `CREATE TABLE IF NOT EXISTS chunk_notes (
    text_id INTEGER NOT NULL REFERENCES texts(id) ON DELETE CASCADE,
    size TEXT NOT NULL,
    first_idx INTEGER NOT NULL,
    last_idx INTEGER NOT NULL,
    notes_json TEXT NOT NULL,
    PRIMARY KEY (text_id, size, first_idx, last_idx)
  );`;
const notesCols = db.prepare('PRAGMA table_info(chunk_notes)').all().map((c) => c.name);
if (notesCols.length && !notesCols.includes('size')) {
  db.exec(`BEGIN;
    ALTER TABLE chunk_notes RENAME TO chunk_notes_old;
    ${notesTable}
    INSERT INTO chunk_notes (text_id, size, first_idx, last_idx, notes_json)
      SELECT text_id, '', first_idx, last_idx, notes_json FROM chunk_notes_old;
    DROP TABLE chunk_notes_old;
    COMMIT;`);
}
db.exec(notesTable);

// Collections: an ordered list of lessons (texts). kind: 'playlist' (a YouTube playlist, one lesson
// per video), 'parts' (one long recording split into ~30-min parts) or 'own' (grouped by hand).
db.exec(`
  CREATE TABLE IF NOT EXISTS collections (
    id INTEGER PRIMARY KEY,
    lang TEXT NOT NULL,
    title TEXT NOT NULL,
    kind TEXT NOT NULL,
    source_url TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Add columns introduced after the first version, if this database predates them.
function addColumns(table, cols) {
  const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  for (const [name, type] of Object.entries(cols)) {
    if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }
}
addColumns('sentences', {
  tts_path: 'TEXT', audio_start: 'REAL', audio_end: 'REAL', word_times_json: 'TEXT',
  lemmas_json: 'TEXT', // one lemma per token (null for non-words), from the local lemmatizer (lemmas.js)
});

// Known-word counts. Counted by lemma (see lemmas.js for why). text_lemmas is each text's tally of
// lemma keys, rebuilt by rebuildTextLemmas, so stats are one SQL join. known_words is marked by hand only.
// text_forms from before ignored words had no lemma column (stats need it to leave ignored words out of
// "% seen"): it's dropped here, and lemmatizeAll rebuilds it at startup from stored lemmas (free, local).
const formCols = db.prepare('PRAGMA table_info(text_forms)').all().map((c) => c.name);
if (formCols.length && !formCols.includes('lemma')) db.exec('DROP TABLE text_forms');
db.exec(`
  CREATE TABLE IF NOT EXISTS text_lemmas (
    text_id INTEGER NOT NULL REFERENCES texts(id) ON DELETE CASCADE,
    lemma TEXT NOT NULL,
    n INTEGER NOT NULL,
    PRIMARY KEY (text_id, lemma)
  );
  -- Each text's tally of surface forms (wordKey), for "% seen": seen_words holds forms, not lemmas.
  -- With each form's lemma, so ignored words can be left out (a form with two lemmas has two rows).
  CREATE TABLE IF NOT EXISTS text_forms (
    text_id INTEGER NOT NULL REFERENCES texts(id) ON DELETE CASCADE,
    form TEXT NOT NULL,
    lemma TEXT NOT NULL,
    n INTEGER NOT NULL,
    PRIMARY KEY (text_id, form, lemma)
  );
  CREATE TABLE IF NOT EXISTS known_words (
    lang TEXT NOT NULL,
    lemma TEXT NOT NULL,
    known_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (lang, lemma)
  );
  -- The other marks you can give a lemma by hand in the pop-up. A lemma has at most one mark, known included
  -- (setMark). familiar: on the way to known, a highlight only, counted nowhere. ignored: names, numbers,
  -- loanwords: left out of every count (not a word to learn), and clicking it doesn't mark it seen.
  CREATE TABLE IF NOT EXISTS word_marks (
    lang TEXT NOT NULL,
    lemma TEXT NOT NULL,
    mark TEXT NOT NULL CHECK (mark IN ('familiar', 'ignored')),
    marked_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (lang, lemma)
  );
`);
addColumns('texts', {
  lang: "TEXT NOT NULL DEFAULT 'hu'", // a key of LANGUAGES (languages.js)
  media_path: 'TEXT', // file name in MEDIA_DIR
  media_kind: 'TEXT', // 'audio' | 'video'
  // 'remote' (not downloaded yet, has source_url) -> 'downloading' -> 'pending' (downloaded, not transcribed)
  // -> 'aligning' -> 'ready' | 'error'. Only lessons.js prepare() moves a lesson out of remote/pending.
  media_status: 'TEXT',
  media_error: 'TEXT',
  media_progress: 'REAL',
  collection_id: 'INTEGER', // null: a standalone text
  position: 'INTEGER', // order within its collection, from 1
  source_url: 'TEXT', // where a lesson's audio comes from (a YouTube URL)
  duration: 'REAL', // seconds, when known before downloading
  done_at: 'TEXT',
});

export const TTS_DIR = new URL('audio/tts/', dataDir).pathname;
export const MEDIA_DIR = new URL('media/', dataDir).pathname;
mkdirSync(TTS_DIR, { recursive: true });
mkdirSync(MEDIA_DIR, { recursive: true });

// Timed words from transcribing a media file, saved so the file is never transcribed (and paid for) twice.
export const wordsCachePath = (mediaPath) => `${MEDIA_DIR}${mediaPath}.words.json`;

function rowToSentence(r) {
  return {
    id: r.id,
    textId: r.text_id,
    lang: r.lang,
    idx: r.idx,
    text: r.text,
    tokens: JSON.parse(r.tokens_json),
    translation: r.translation,
    words: r.words_json ? JSON.parse(r.words_json) : null,
    lemmasRaw: r.lemmas_json ? JSON.parse(r.lemmas_json) : null,
    audio: r.tts_path ? `/media/tts/${r.tts_path}` : null,
    audioStart: r.audio_start,
    audioEnd: r.audio_end,
  };
}

function insertSentences(textId, lang, body) {
  const ins = db.prepare('INSERT INTO sentences (text_id, idx, text, tokens_json) VALUES (?, ?, ?, ?)');
  splitSentences(body, lang).forEach((s, i) => ins.run(textId, i, s, JSON.stringify(tokenize(s, lang))));
}

function transaction(fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// body may be '' for a text whose words will come from transcribing its audio (see setBody).
export function createText(lang, title, body) {
  return transaction(() => {
    const { lastInsertRowid: id } = db.prepare('INSERT INTO texts (lang, title, body) VALUES (?, ?, ?)').run(lang, title, body);
    insertSentences(Number(id), lang, body);
    return Number(id);
  });
}

// Replaces a text's body (e.g. with a transcript) and rebuilds its sentences.
export function setBody(textId, body) {
  transaction(() => {
    db.prepare('UPDATE texts SET body = ? WHERE id = ?').run(body, textId);
    db.prepare('DELETE FROM sentences WHERE text_id = ?').run(textId);
    insertSentences(textId, db.prepare('SELECT lang FROM texts WHERE id = ?').get(textId).lang, body);
  });
}

// The library for one language: standalone texts, and collections with their progress.
export function listTexts(lang) {
  const texts = db
    .prepare(`SELECT t.id, t.title, t.created_at, t.media_status, COUNT(s.id) AS sentence_count, ${TEXT_STATS}
              FROM texts t LEFT JOIN sentences s ON s.text_id = t.id
              WHERE t.lang = ? AND t.collection_id IS NULL GROUP BY t.id ORDER BY t.id DESC`)
    .all(lang);
  const collections = db
    .prepare(`SELECT c.id, c.title, c.kind, COUNT(t.id) AS count, COUNT(t.done_at) AS done, ${COLLECTION_STATS},
                (SELECT n.id FROM texts n WHERE n.collection_id = c.id AND n.done_at IS NULL ORDER BY n.position LIMIT 1) AS next_id,
                (SELECT n.title FROM texts n WHERE n.collection_id = c.id AND n.done_at IS NULL ORDER BY n.position LIMIT 1) AS next_title
              FROM collections c LEFT JOIN texts t ON t.collection_id = c.id
              WHERE c.lang = ? GROUP BY c.id ORDER BY c.id DESC`)
    .all(lang);
  return { texts, collections };
}

// --- Collections ---
export function createCollection(lang, title, kind, sourceUrl = null) {
  return Number(db.prepare('INSERT INTO collections (lang, title, kind, source_url) VALUES (?, ?, ?, ?)')
    .run(lang, title, kind, sourceUrl).lastInsertRowid);
}

// A lesson whose words will come from its audio: body '' until transcribed.
export function createLesson({ lang, title, collectionId = null, position = null, sourceUrl = null, status, duration = null }) {
  return Number(db.prepare(`INSERT INTO texts (lang, title, body, collection_id, position, source_url, media_status, duration)
                            VALUES (?, ?, '', ?, ?, ?, ?, ?)`)
    .run(lang, title, collectionId, position, sourceUrl, status, duration).lastInsertRowid);
}

export function getCollection(id) {
  const c = db.prepare('SELECT * FROM collections WHERE id = ?').get(id);
  if (!c) return null;
  const lessons = db
    .prepare(`SELECT t.id, t.title, t.position, t.media_status, t.media_error, t.media_progress, t.duration, t.done_at,
                COUNT(s.id) AS sentence_count, ${TEXT_STATS}
              FROM texts t LEFT JOIN sentences s ON s.text_id = t.id
              WHERE t.collection_id = ? GROUP BY t.id ORDER BY t.position, t.id`)
    .all(id);
  const stats = db.prepare(`SELECT ${COLLECTION_STATS} FROM collections c WHERE c.id = ?`).get(id);
  return { id: c.id, lang: c.lang, title: c.title, kind: c.kind, sourceUrl: c.source_url, lessons, stats };
}

// Moves a text into a collection (at the end), or out of it (collectionId null).
export function moveText(id, collectionId) {
  const pos = collectionId == null ? null
    : (db.prepare('SELECT MAX(position) AS p FROM texts WHERE collection_id = ?').get(collectionId).p ?? 0) + 1;
  db.prepare('UPDATE texts SET collection_id = ?, position = ? WHERE id = ?').run(collectionId, pos, id);
}

export function orderCollection(id, ids) {
  const upd = db.prepare('UPDATE texts SET position = ? WHERE id = ? AND collection_id = ?');
  transaction(() => ids.forEach((tid, k) => upd.run(k + 1, tid, id)));
}

export function deleteCollection(id) {
  for (const { id: tid } of db.prepare('SELECT id FROM texts WHERE collection_id = ?').all(id)) deleteText(tid);
  return db.prepare('DELETE FROM collections WHERE id = ?').run(id).changes > 0;
}

export function setDone(id) {
  db.prepare(`UPDATE texts SET done_at = COALESCE(done_at, datetime('now')) WHERE id = ?`).run(id);
}

// The lesson after this one in its collection, or null.
export function nextLesson(id) {
  const t = db.prepare('SELECT collection_id, position FROM texts WHERE id = ?').get(id);
  if (t?.collection_id == null) return null;
  return db.prepare('SELECT id FROM texts WHERE collection_id = ? AND position > ? ORDER BY position LIMIT 1')
    .get(t.collection_id, t.position)?.id ?? null;
}

export function getLessonRow(id) {
  return db.prepare('SELECT id, lang, source_url, media_path, media_status FROM texts WHERE id = ?').get(id);
}

// After a restart: a download that was cut off starts again from scratch (downloads are free).
export function resetDownloads() {
  db.prepare(`UPDATE texts SET media_status = 'remote', media_progress = NULL WHERE media_status = 'downloading'`).run();
}

// { [lang]: number of texts }, for the language picker.
export function textCounts() {
  return Object.fromEntries(db.prepare('SELECT lang, COUNT(*) AS n FROM texts GROUP BY lang').all().map((r) => [r.lang, r.n]));
}

export function getText(id) {
  const t = db.prepare('SELECT * FROM texts WHERE id = ?').get(id);
  if (!t) return null;
  const rows = db.prepare('SELECT * FROM sentences WHERE text_id = ? ORDER BY idx').all(id);
  const media = (t.media_path || t.media_status) && {
    url: t.media_path ? `/media/files/${t.media_path}` : null,
    kind: t.media_kind,
    status: t.media_status,
    error: t.media_error,
    progress: t.media_progress,
  };
  const sentences = rows.map(rowToSentence);
  markParagraphs(t.body, sentences);
  // Each word's lemma key: the lemmatizer's, else a Gemini gloss's, else the word itself.
  for (const s of sentences) {
    s.lemmas = lemmaKeys(s, t.lang);
    delete s.lemmasRaw;
  }
  const lemmaSet = [...new Set(sentences.flatMap((s) => s.lemmas.filter(Boolean)))];
  const known = db.prepare('SELECT lemma FROM known_words WHERE lang = ? AND lemma IN (SELECT value FROM json_each(?))')
    .all(t.lang, JSON.stringify(lemmaSet)).map((r) => r.lemma);
  const marked = db.prepare('SELECT lemma, mark FROM word_marks WHERE lang = ? AND lemma IN (SELECT value FROM json_each(?))')
    .all(t.lang, JSON.stringify(lemmaSet));
  const familiar = marked.filter((r) => r.mark === 'familiar').map((r) => r.lemma);
  const ignored = marked.filter((r) => r.mark === 'ignored').map((r) => r.lemma);
  const forms = [...new Set(sentences.flatMap((s) => s.tokens.filter((k) => k.w).map((k) => wordKey(k.t, t.lang))))];
  const seen = db.prepare('SELECT word FROM seen_words WHERE lang = ? AND word IN (SELECT value FROM json_each(?))')
    .all(t.lang, JSON.stringify(forms)).map((r) => r.word);
  let collection = null;
  if (t.collection_id != null) {
    const c = db.prepare('SELECT id, title FROM collections WHERE id = ?').get(t.collection_id);
    const ids = db.prepare('SELECT id FROM texts WHERE collection_id = ? ORDER BY position, id').all(t.collection_id).map((r) => r.id);
    const k = ids.indexOf(t.id);
    collection = { id: c.id, title: c.title, position: k + 1, count: ids.length, prevId: ids[k - 1] ?? null, nextId: ids[k + 1] ?? null };
  }
  return {
    id: t.id, lang: t.lang, title: t.title, created_at: t.created_at, media: media || null, seen, known, familiar, ignored, sentences,
    chunks: Object.fromEntries(Object.entries(SIZES).map(([k, n]) => [k, chunkSentences(sentences, n)])), collection, done: Boolean(t.done_at),
  };
}

// Sets s.para (0, 1, 2…) on each sentence: a new paragraph starts wherever the original text
// has a line break between two sentences. Whitespace-tolerant, since sentences are trimmed
// and abbreviation fixes may have joined pieces with a space.
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function markParagraphs(body, sentences) {
  let cursor = 0;
  let para = 0;
  sentences.forEach((s, i) => {
    const re = new RegExp(s.text.trim().split(/\s+/).map(escapeRe).join('\\s+'), 'g');
    re.lastIndex = cursor;
    const m = re.exec(body);
    if (m) {
      if (i > 0 && body.slice(cursor, m.index).includes('\n')) para++;
      cursor = m.index + m[0].length;
    }
    s.para = para;
  });
}

// Same rule as the client (client/src/words.js), so "Ház" and "ház" are one word.
export const wordKey = (w, lang) => w.normalize('NFC').toLocaleLowerCase(lang);

// --- Lemmas and known words ---
function lemmaKeys(s, lang) {
  return s.tokens.map((tok, i) => (tok.w ? wordKey(s.lemmasRaw?.[i] ?? s.words?.[i]?.lemma ?? tok.t, lang) : null));
}

export function sentencesForLemmas(textId) {
  const t = db.prepare('SELECT lang FROM texts WHERE id = ?').get(textId);
  const rows = db.prepare('SELECT id, tokens_json, lemmas_json FROM sentences WHERE text_id = ? ORDER BY idx').all(textId);
  return { lang: t?.lang, sentences: rows.map((r) => ({ id: r.id, tokens: JSON.parse(r.tokens_json), lemmas: r.lemmas_json && JSON.parse(r.lemmas_json) })) };
}

export function saveLemmas(list) {
  const upd = db.prepare('UPDATE sentences SET lemmas_json = ? WHERE id = ?');
  transaction(() => list.forEach(({ id, lemmas }) => upd.run(JSON.stringify(lemmas), id)));
}

// Recounts a text's lemmas from its sentences (lemmatizer, gloss or exact-form fallback).
export function rebuildTextLemmas(textId) {
  const t = db.prepare('SELECT lang FROM texts WHERE id = ?').get(textId);
  if (!t) return;
  const counts = new Map();
  const forms = new Map();
  const add = (m, k) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const r of db.prepare('SELECT * FROM sentences WHERE text_id = ?').all(textId)) {
    const s = rowToSentence(r);
    lemmaKeys(s, t.lang).forEach((k, i) => {
      if (!k) return;
      add(counts, k);
      add(forms, JSON.stringify([wordKey(s.tokens[i].t, t.lang), k]));
    });
  }
  transaction(() => {
    db.prepare('DELETE FROM text_lemmas WHERE text_id = ?').run(textId);
    db.prepare('DELETE FROM text_forms WHERE text_id = ?').run(textId);
    const ins = db.prepare('INSERT INTO text_lemmas (text_id, lemma, n) VALUES (?, ?, ?)');
    for (const [k, n] of counts) ins.run(textId, k, n);
    const insF = db.prepare('INSERT INTO text_forms (text_id, form, lemma, n) VALUES (?, ?, ?, ?)');
    for (const [k, n] of forms) insF.run(textId, ...JSON.parse(k), n);
  });
}

// Texts whose lemmas are missing: no tally yet, or sentences the lemmatizer hasn't seen (simplemma languages).
export function textsNeedingLemmas() {
  return db.prepare(`SELECT t.id FROM texts t WHERE EXISTS (SELECT 1 FROM sentences s WHERE s.text_id = t.id)
                       AND (NOT EXISTS (SELECT 1 FROM text_lemmas l WHERE l.text_id = t.id)
                            OR NOT EXISTS (SELECT 1 FROM text_forms f WHERE f.text_id = t.id)
                            OR (t.lang IN (SELECT value FROM json_each(?)) AND EXISTS (SELECT 1 FROM sentences s WHERE s.text_id = t.id AND s.lemmas_json IS NULL)))`)
    .all(JSON.stringify(Object.keys(LANGUAGES).filter((l) => LANGUAGES[l].simplemma))).map((r) => r.id);
}

export const MARKS = ['known', 'familiar', 'ignored'];

// Gives a lemma one mark (MARKS), replacing any other, or none (null). Known stays in its own table.
export function setMark(lang, lemma, mark) {
  const key = wordKey(lemma, lang);
  transaction(() => {
    db.prepare('DELETE FROM known_words WHERE lang = ? AND lemma = ?').run(lang, key);
    db.prepare('DELETE FROM word_marks WHERE lang = ? AND lemma = ?').run(lang, key);
    if (mark === 'known') db.prepare('INSERT INTO known_words (lang, lemma) VALUES (?, ?)').run(lang, key);
    else if (mark) db.prepare('INSERT INTO word_marks (lang, lemma, mark) VALUES (?, ?, ?)').run(lang, key, mark);
  });
}

export function seenCounts() {
  return Object.fromEntries(db.prepare('SELECT lang, COUNT(*) AS n FROM seen_words GROUP BY lang').all().map((r) => [r.lang, r.n]));
}

export function knownCounts() {
  return Object.fromEntries(db.prepare('SELECT lang, COUNT(*) AS n FROM known_words GROUP BY lang').all().map((r) => [r.lang, r.n]));
}

// Stats columns for a texts row `t`: distinct lemmas, known ones, running words, known running words,
// seen running words. Ignored lemmas are left out of all of them. (A lemma has one mark, so a known one
// is never ignored.)
const NOT_IGNORED = (lang) => `NOT EXISTS (SELECT 1 FROM word_marks m WHERE m.lang = ${lang} AND m.lemma = l.lemma AND m.mark = 'ignored')`;
const TEXT_STATS = `
  (SELECT COUNT(*) FROM text_lemmas l WHERE l.text_id = t.id AND ${NOT_IGNORED('t.lang')}) AS lemma_count,
  (SELECT COUNT(*) FROM text_lemmas l JOIN known_words k ON k.lang = t.lang AND k.lemma = l.lemma WHERE l.text_id = t.id) AS known_count,
  (SELECT COALESCE(SUM(n), 0) FROM text_lemmas l WHERE l.text_id = t.id AND ${NOT_IGNORED('t.lang')}) AS token_count,
  (SELECT COALESCE(SUM(l.n), 0) FROM text_lemmas l JOIN known_words k ON k.lang = t.lang AND k.lemma = l.lemma WHERE l.text_id = t.id) AS known_tokens,
  (SELECT COALESCE(SUM(l.n), 0) FROM text_forms l JOIN seen_words w ON w.lang = t.lang AND w.word = l.form
     WHERE l.text_id = t.id AND ${NOT_IGNORED('t.lang')}) AS seen_tokens`;
// The same over a whole collection `c` (a lemma in several lessons counts once).
const COLLECTION_STATS = `
  (SELECT COUNT(DISTINCT l.lemma) FROM text_lemmas l JOIN texts x ON x.id = l.text_id WHERE x.collection_id = c.id AND ${NOT_IGNORED('c.lang')}) AS lemma_count,
  (SELECT COUNT(DISTINCT l.lemma) FROM text_lemmas l JOIN texts x ON x.id = l.text_id
     JOIN known_words k ON k.lang = c.lang AND k.lemma = l.lemma WHERE x.collection_id = c.id) AS known_count,
  (SELECT COALESCE(SUM(l.n), 0) FROM text_lemmas l JOIN texts x ON x.id = l.text_id WHERE x.collection_id = c.id AND ${NOT_IGNORED('c.lang')}) AS token_count,
  (SELECT COALESCE(SUM(l.n), 0) FROM text_lemmas l JOIN texts x ON x.id = l.text_id
     JOIN known_words k ON k.lang = c.lang AND k.lemma = l.lemma WHERE x.collection_id = c.id) AS known_tokens,
  (SELECT COALESCE(SUM(l.n), 0) FROM text_forms l JOIN texts x ON x.id = l.text_id
     JOIN seen_words w ON w.lang = c.lang AND w.word = l.form WHERE x.collection_id = c.id AND ${NOT_IGNORED('c.lang')}) AS seen_tokens`;

export function setSeen(lang, word, seen) {
  const key = wordKey(word, lang);
  if (seen) db.prepare('INSERT OR IGNORE INTO seen_words (lang, word) VALUES (?, ?)').run(lang, key);
  else db.prepare('DELETE FROM seen_words WHERE lang = ? AND word = ?').run(lang, key);
}

export function deleteText(id) {
  const t = db.prepare('SELECT media_path FROM texts WHERE id = ?').get(id);
  if (t?.media_path) {
    rmSync(MEDIA_DIR + t.media_path, { force: true });
    rmSync(wordsCachePath(t.media_path), { force: true });
  }
  for (const { tts_path } of db.prepare('SELECT tts_path FROM sentences WHERE text_id = ? AND tts_path IS NOT NULL').all(id)) {
    rmSync(TTS_DIR + tts_path, { force: true });
  }
  return db.prepare('DELETE FROM texts WHERE id = ?').run(id).changes > 0;
}

export function getSentence(id) {
  const r = db.prepare('SELECT s.*, t.lang FROM sentences s JOIN texts t ON t.id = s.text_id WHERE s.id = ?').get(id);
  return r ? rowToSentence(r) : null;
}

export function saveTranslation(id, translation) {
  db.prepare(`UPDATE sentences SET translation = ?, translated_at = datetime('now') WHERE id = ?`).run(translation, id);
}

// Falls back to the pre-level notes (size '') for every size but beginner, whose notes are much more basic.
export function getChunkNotes(textId, size, from, to) {
  const r = db.prepare(`SELECT notes_json FROM chunk_notes WHERE text_id = ? AND first_idx = ? AND last_idx = ?
    AND (size = ? OR (size = '' AND ? != 'beginner')) ORDER BY size = '' LIMIT 1`).get(textId, from, to, size, size);
  const notes = r ? JSON.parse(r.notes_json) : null;
  // Notes from before the "points" format (a word list + patterns) count as missing, so that chunk's
  // notes are made again in the new format the next time step 3 is opened (one Gemini call).
  return notes?.points ? notes : null;
}

export function saveChunkNotes(textId, size, from, to, notes) {
  db.prepare('INSERT OR REPLACE INTO chunk_notes (text_id, size, first_idx, last_idx, notes_json) VALUES (?, ?, ?, ?, ?)')
    .run(textId, size, from, to, JSON.stringify(notes));
}

export function saveWords(id, words) {
  db.prepare('UPDATE sentences SET words_json = ? WHERE id = ?').run(JSON.stringify(words), id);
  // Languages without the local lemmatizer (Xhosa, Japanese) take their lemmas from glosses: recount.
  const t = db.prepare('SELECT t.id, t.lang FROM sentences s JOIN texts t ON t.id = s.text_id WHERE s.id = ?').get(id);
  if (t && !LANGUAGES[t.lang]?.simplemma) rebuildTextLemmas(t.id);
}

export function getNeighbours(s) {
  const q = db.prepare('SELECT text FROM sentences WHERE text_id = ? AND idx = ?');
  return { prev: q.get(s.textId, s.idx - 1)?.text, next: q.get(s.textId, s.idx + 1)?.text };
}

export function saveTtsPath(id, fileName) {
  db.prepare('UPDATE sentences SET tts_path = ? WHERE id = ?').run(fileName, id);
}

// --- Uploaded media + alignment ---
export function setMedia(id, fields) {
  const cols = Object.keys(fields);
  db.prepare(`UPDATE texts SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`)
    .run(...cols.map((c) => fields[c]), id);
}

export function getMediaRow(id) {
  return db.prepare('SELECT id, lang, media_path, media_kind, media_status FROM texts WHERE id = ?').get(id);
}

export function textsAligning() {
  return db.prepare(`SELECT id FROM texts WHERE media_status = 'aligning'`).all().map((r) => r.id);
}

export function saveAlignment(textId, sentenceIds, aligned) {
  const upd = db.prepare('UPDATE sentences SET audio_start = ?, audio_end = ?, word_times_json = ? WHERE id = ?');
  db.exec('BEGIN');
  try {
    aligned.forEach((a, k) => upd.run(a.start, a.end, JSON.stringify(a.words), sentenceIds[k]));
    db.prepare(`UPDATE texts SET media_status = 'ready', media_progress = 1, media_error = NULL WHERE id = ?`).run(textId);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function clearAlignment(textId) {
  db.prepare('UPDATE sentences SET audio_start = NULL, audio_end = NULL, word_times_json = NULL WHERE text_id = ?').run(textId);
}
