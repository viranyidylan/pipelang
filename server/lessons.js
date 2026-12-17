// Lessons that come from audio: YouTube videos, playlists and long recordings split into parts.
//
// prepare(id) is the ONLY way a lesson is downloaded or transcribed:
//   remote -> download audio (+ human-made subtitles, which become the transcript for free)
//   pending -> align() (subtitles from the cache, or Scribe)
// The prepare route runs it for the lesson you open and then the next one: never more than one ahead.
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, extname } from 'node:path';
import * as db from './db.js';
import { align } from './media.js';
import { yt, byPartNumber } from './youtube.js';
import { vttToWords, sliceWords } from './subs.js';
import { ff, planParts, snapCuts, LONG } from './split.js';

const preparing = new Map(); // textId -> promise

export function prepare(id) {
  if (!preparing.has(id)) preparing.set(id, doPrepare(id).finally(() => preparing.delete(id)));
  return preparing.get(id);
}

async function doPrepare(id) {
  let row = db.getLessonRow(id);
  if (!row) return;
  const needsDownload = row.source_url && !row.media_path && ['remote', 'error'].includes(row.media_status);
  if (needsDownload) {
    db.setMedia(id, { media_status: 'downloading', media_progress: 0, media_error: null });
    try {
      const base = `${db.MEDIA_DIR}${id}-${Date.now()}`;
      const file = await yt.downloadAudio(row.source_url, base, (p) => db.setMedia(id, { media_progress: p }));
      const words = await subtitleWords(row.source_url, row.lang, base);
      if (words) writeFileSync(db.wordsCachePath(basename(file)), JSON.stringify(words));
      db.setMedia(id, { media_path: basename(file), media_kind: 'audio', media_status: 'pending', media_progress: null });
    } catch (e) {
      console.error(`download failed for lesson ${id}:`, e.message);
      db.setMedia(id, { media_status: 'error', media_error: e.message });
      return;
    }
    row = db.getLessonRow(id);
  }
  if (row.media_path && ['pending', 'error'].includes(row.media_status)) await align(id);
}

// Human-made subtitles as timed words, or null. Never fails the import: no subtitles just means Scribe.
async function subtitleWords(url, lang, base) {
  try {
    const vtt = await yt.downloadSubs(url, lang, base);
    if (!vtt) return null;
    const words = vttToWords(readFileSync(vtt, 'utf8'));
    rmSync(vtt, { force: true });
    return words.length ? words : null;
  } catch (e) {
    console.error('subtitles skipped:', e.message);
    return null;
  }
}

// --- Imports: run in the background, progress in `imports` (GET /api/imports/:id) ---
export const imports = new Map(); // importId -> { status, progress, error, textId, collectionId }
let nextImport = 1;

export function importYoutube(url, lang) {
  const id = nextImport++;
  const job = { status: 'info', progress: null, error: null, textId: null, collectionId: null };
  imports.set(id, job);
  (async () => {
    try {
      const info = await yt.info(url);
      if (info.type === 'playlist') {
        if (!info.entries.length) throw new Error('This playlist has no available videos');
        const cid = db.createCollection(lang, info.title || 'Playlist', 'playlist', url);
        byPartNumber(info.entries).forEach((e, k) => db.createLesson({
          lang, title: e.title, collectionId: cid, position: k + 1, sourceUrl: e.url, status: 'remote', duration: e.duration,
        }));
        job.collectionId = cid;
      } else if (!(info.duration > LONG)) {
        // A short video: one lesson, prepared as soon as it's opened.
        job.textId = db.createLesson({ lang, title: info.title || 'Video', sourceUrl: url, status: 'remote', duration: info.duration });
      } else {
        job.status = 'downloading';
        const base = `${db.MEDIA_DIR}import-${id}-${Date.now()}`;
        const file = await yt.downloadAudio(url, base, (p) => { job.progress = p; });
        const words = await subtitleWords(url, lang, base);
        job.status = 'splitting';
        job.progress = null;
        job.collectionId = await splitIntoCollection(file, lang, info.title || 'Recording', 'parts', url, info.chapters, words);
      }
      job.status = 'done';
    } catch (e) {
      console.error('YouTube import failed:', e.message);
      Object.assign(job, { status: 'error', error: e.message });
    }
  })();
  return id;
}

// Splits a long recording into a collection of pending ~30-min parts (nothing is transcribed).
// words: the whole recording's subtitle words, or null. The full file is deleted afterwards.
export async function splitIntoCollection(file, lang, title, kind, sourceUrl, chapters, words = null) {
  try {
    const duration = await ff.duration(file);
    const parts = await snapCuts(planParts(duration, chapters ?? []), file, (chapters ?? []).map((c) => c.start));
    const cid = db.createCollection(lang, title, kind, sourceUrl);
    let k = 0;
    for (const p of parts) {
      k++;
      const tid = db.createLesson({ lang, title: p.title, collectionId: cid, position: k, status: 'pending', duration: p.end - p.start });
      const name = `${tid}-${Date.now()}${extname(file)}`;
      await ff.cut(file, p.start, p.end, db.MEDIA_DIR + name);
      if (words) writeFileSync(db.wordsCachePath(name), JSON.stringify(sliceWords(words, p.start, p.end)));
      db.setMedia(tid, { media_path: name, media_kind: 'audio' });
    }
    return cid;
  } finally {
    rmSync(file, { force: true });
  }
}

// A file uploaded as an audio-only lesson: if it's long, it becomes a collection of parts.
// Returns the collection id, or null if it's short enough to be one lesson.
export async function splitUploadIfLong(file, lang, title) {
  const duration = await ff.duration(file).catch(() => 0);
  if (!(duration > LONG)) return null;
  const chapters = await ff.chapters(file).catch(() => []);
  const tmp = `${file}.split${extname(file)}`;
  renameSync(file, tmp);
  return splitIntoCollection(tmp, lang, title, 'parts', null, chapters);
}
