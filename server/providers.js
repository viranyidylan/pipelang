// Every call that costs money (or free-tier quota) goes through `providers`. Nothing else may
// import translate.js, tts.js or stt.js's network functions.
//
// Guardrails: each check throws INSTEAD of making the paid call.
//   G1  never pay again for a result that's already stored (translation, glosses, TTS, chunk notes)
//   G2  never transcribe a media file twice (its words are cached in a .words.json file)
//   G3  never send a language with no AI voice to TTS
//
// `raw` holds the real network functions; tests replace them with counting fakes,
// so the guardrails themselves are always exercised.
import { existsSync } from 'node:fs';
import * as db from './db.js';
import { LANGUAGES } from './languages.js';
import { translateSentence, glossWords, glossBatch, chunkNotes, TranslateError } from './translate.js';
import { synthesize } from './tts.js';
import { scribeAvailable, scribeWords, whisperWords } from './stt.js';

export const raw = {
  translate: (text, lang) => translateSentence(text, lang),
  gloss: (text, tokens, lang) => glossWords(text, tokens, lang),
  glossBatch: (sentences, lang) => glossBatch(sentences, lang),
  notes: (sentences, lang, size) => chunkNotes(sentences, lang, size),
  tts: (text, lang, neighbours) => synthesize(text, lang, neighbours),
  transcribe: (path, lang, onProgress) =>
    (scribeAvailable() ? scribeWords(path, LANGUAGES[lang].stt) : whisperWords(path, lang, onProgress)),
};

class GuardrailError extends TranslateError {
  constructor(message) {
    super(`Guardrail: ${message}`, 500);
  }
}

// G1: reads the sentence fresh from the database, not the caller's copy.
function notStored(s, field) {
  if (db.getSentence(s.id)?.[field] != null) {
    throw new GuardrailError(`sentence ${s.id} already has its ${field}; refusing to pay for it again`);
  }
}

export const providers = {
  translate(s) {
    notStored(s, 'translation');
    return raw.translate(s.text, s.lang);
  },
  gloss(s) {
    notStored(s, 'words');
    return raw.gloss(s.text, s.tokens, s.lang);
  },
  // All sentences must be in one language. Returns one words map per sentence, in order.
  glossBatch(sentences) {
    sentences.forEach((s) => notStored(s, 'words'));
    if (new Set(sentences.map((s) => s.lang)).size > 1) throw new GuardrailError('one gloss batch mixes languages');
    return raw.glossBatch(sentences.map((s) => ({ text: s.text, tokens: s.tokens })), sentences[0].lang);
  },
  // Loop-mode step-3 notes for sentences from..to of a text, pitched at a size's level.
  // sentences: [{ text, translation }] of the chunk, in order.
  notes(textId, size, from, to, sentences, lang) {
    if (db.getChunkNotes(textId, size, from, to)) {
      throw new GuardrailError(`text ${textId} ${size} chunk ${from}–${to} already has notes; refusing to pay for them again`);
    }
    return raw.notes(sentences, lang, size);
  },
  tts(s, neighbours) {
    const { tts, name } = LANGUAGES[s.lang];
    if (!tts) throw new TranslateError(`There is no AI voice for ${name}: add a recording instead`, 400); // G3
    notStored(s, 'audio');
    return raw.tts(s.text, s.lang, neighbours);
  },
  // mediaPath: the file name in MEDIA_DIR.
  transcribe(mediaPath, lang, onProgress) {
    if (existsSync(db.wordsCachePath(mediaPath))) {
      throw new GuardrailError(`${mediaPath} is already transcribed; use its .words.json`); // G2
    }
    return raw.transcribe(db.MEDIA_DIR + mediaPath, lang, onProgress);
  },
};
