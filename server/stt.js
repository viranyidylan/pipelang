// Speech-to-text with ElevenLabs Scribe: timed words for an audio/video file.
import { LANGUAGES } from './languages.js';
import { ElevenLabsClient, ElevenLabsError } from '@elevenlabs/elevenlabs-js';

const MODEL_ID = process.env.ELEVENLABS_STT_MODEL || 'scribe_v3';
const SIDECAR = process.env.ALIGNER_URL || 'http://127.0.0.1:3002';
let client;

export const scribeAvailable = () => Boolean(process.env.ELEVENLABS_API_KEY) && process.env.STT_ENGINE !== 'whisper';

// Returns [{ word, start, end, speaker }] in order (spoken words only; spacing and sound events dropped).
// lang is a Scribe language code (LANGUAGES[lang].stt).
export async function scribeWords(path, lang) {
  client ??= new ElevenLabsClient({ apiKey: process.env.ELEVENLABS_API_KEY });
  let res;
  try {
    res = await client.speechToText.convert(
      { file: { path }, modelId: MODEL_ID, languageCode: lang, timestampsGranularity: 'word', diarize: true, tagAudioEvents: false },
      { timeoutInSeconds: 3600, maxRetries: 1 },
    );
  } catch (e) {
    if (e instanceof ElevenLabsError) {
      const detail = e.body?.detail?.message || e.body?.detail?.status || e.message;
      if (e.body?.detail?.status === 'missing_permissions') {
        throw new Error('Your ElevenLabs API key doesn\'t allow Speech to Text: enable it for the key on elevenlabs.io (Developers → API keys), then retry');
      }
      if (e.statusCode === 401) throw new Error(`ElevenLabs rejected the request: ${detail}`);
      if (e.statusCode === 429) throw new Error('ElevenLabs rate limit hit, try again in a moment');
      throw new Error(`ElevenLabs transcription failed: ${detail}`);
    }
    throw e;
  }
  return res.words
    .filter((w) => w.type === 'word' && w.start != null)
    .map((w) => ({ word: w.text.trim(), start: w.start, end: w.end, speaker: w.speakerId }));
}

const PARA_PAUSE = 1.5; // seconds of silence after a sentence end that starts a new paragraph
const endsSentence = (w) => /[.!?…。！？]["”»)」』]*$/.test(w);

// Builds readable text from timed words: a new paragraph at a sentence end where
// the speaker changes or a long pause follows.
export function transcriptText(words, lang) {
  const gap = LANGUAGES[lang]?.spaces === false ? '' : ' ';
  let out = '';
  words.forEach((w, i) => {
    const prev = words[i - 1];
    if (prev) {
      const speakerChange = w.speaker && prev.speaker && w.speaker !== prev.speaker;
      const pause = w.start - prev.end >= PARA_PAUSE;
      // Only break at a sentence end, so a diarization slip can't cut a sentence in half.
      out += (speakerChange || pause) && endsSentence(prev.word) ? '\n\n' : gap;
    }
    out += w.word;
  });
  return out;
}

// Local fallback (STT_ENGINE=whisper, or no ElevenLabs key): the faster-whisper sidecar in server/py.
export async function whisperWords(path, language, onProgress) {
  let res = await fetch(`${SIDECAR}/transcribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, language }),
  }).catch(() => null);
  if (!res?.ok) throw new Error('The Whisper sidecar is not running (run server/py/setup.sh, then restart npm run dev)');
  const { job } = await res.json();
  for (;;) {
    await new Promise((r) => setTimeout(r, 2000));
    res = await fetch(`${SIDECAR}/jobs/${job}`).catch(() => null);
    if (!res?.ok) throw new Error('Lost contact with the Whisper sidecar');
    const status = await res.json();
    if (status.status === 'running') { onProgress(status.progress); continue; }
    if (status.status === 'error') throw new Error(`Transcription failed: ${status.error}`);
    return status.words;
  }
}
