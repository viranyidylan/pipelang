// Uploaded audio/video: save it, get timed words (ElevenLabs Scribe, or the local Whisper sidecar),
// then either align them to the text you pasted, or — for an audio-only lesson — build the text from them.
import { createWriteStream, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { extname } from 'node:path';
import * as db from './db.js';
import { alignSentences } from './align.js';
import { splitHeard } from './segment.js';
import { scribeAvailable, transcriptText } from './stt.js';
import { providers } from './providers.js';
import { lemmatizeText } from './lemmas.js';

const VIDEO_EXT = new Set(['.mp4', '.mkv', '.webm', '.mov', '.m4v', '.avi']);

// Streams the request body (the raw file) to disk, so big videos never sit in memory.
// Returns { path, ext, kind } for a file in MEDIA_DIR not yet attached to any text.
export async function receiveUpload(req) {
  const name = decodeURIComponent(req.get('X-Filename') || 'upload.bin');
  const ext = extname(name).toLowerCase() || '.bin';
  const path = `${db.MEDIA_DIR}upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`;
  await pipeline(req, createWriteStream(path));
  const kind = VIDEO_EXT.has(ext) || (req.get('Content-Type') || '').startsWith('video/') ? 'video' : 'audio';
  return { path, ext, kind };
}

// Makes a received file the text's recording (replacing any old one) and aligns it in the background.
export function attachUpload(textId, { path, ext, kind }) {
  const row = db.getMediaRow(textId);
  if (!row) { rmSync(path, { force: true }); return null; }
  const fileName = `${textId}-${Date.now()}${ext}`;
  renameSync(path, db.MEDIA_DIR + fileName);
  if (row.media_path) {
    rmSync(db.MEDIA_DIR + row.media_path, { force: true });
    rmSync(db.wordsCachePath(row.media_path), { force: true });
  }
  db.clearAlignment(textId);
  db.setMedia(textId, { media_path: fileName, media_kind: kind, media_status: 'aligning', media_progress: 0, media_error: null });
  align(textId); // runs in the background; the client polls GET /api/texts/:id
  return true;
}

export async function saveUpload(textId, req) {
  if (!db.getMediaRow(textId)) return null;
  return attachUpload(textId, await receiveUpload(req));
}

const running = new Set();

export async function align(textId) {
  if (running.has(textId)) return;
  running.add(textId);
  try {
    const row = db.getMediaRow(textId);
    const cache = db.wordsCachePath(row.media_path);
    const cached = existsSync(cache);
    // Scribe gives no progress, so progress stays null (shown as just "Transcribing…").
    db.setMedia(textId, { media_status: 'aligning', media_progress: cached || scribeAvailable() ? null : 0, media_error: null });

    // Transcribed once per file, ever: retries, realigns and restarts reuse the saved words.
    let words;
    if (cached) words = JSON.parse(readFileSync(cache, 'utf8'));
    else {
      words = await providers.transcribe(row.media_path, row.lang, (p) => db.setMedia(textId, { media_progress: p }));
      writeFileSync(cache, JSON.stringify(words));
    }
    if (!words.length) throw new Error('No speech found in this file');

    // Audio-only lesson: the transcript becomes the text.
    if (!db.getText(textId).sentences.length) db.setBody(textId, transcriptText(words, row.lang));

    const text = db.getText(textId);
    db.saveAlignment(textId, text.sentences.map((s) => s.id), alignSentences(text.sentences, splitHeard(words, row.lang)));
    lemmatizeText(textId); // a transcript may have just become the text
  } catch (e) {
    console.error(`audio processing failed for text ${textId}:`, e.message);
    db.setMedia(textId, { media_status: 'error', media_error: e.message });
  } finally {
    running.delete(textId);
  }
}

// After a restart, pick up any alignment that was interrupted.
export function resumeAlignments() {
  return Promise.all(db.textsAligning().map(align));
}
