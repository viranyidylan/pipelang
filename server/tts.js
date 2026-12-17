// Text-to-speech. One MP3 per sentence, generated on demand and cached on disk.
// Engine is chosen by TTS_ENGINE (only "elevenlabs" for now; "local" comes later).
import { ElevenLabsClient, ElevenLabsError } from '@elevenlabs/elevenlabs-js';
import { TranslateError } from './translate.js';

const ENGINE = process.env.TTS_ENGINE || 'elevenlabs';
// Defaults: a premade multilingual voice ("George") and ElevenLabs' best multilingual model.
const VOICE_ID = process.env.ELEVENLABS_VOICE_ID || 'JBFqnCBsd6RMkjVDRZzb';
// eleven_v3 with a languageCode sounds native even from the premade voices.
const MODEL_ID = process.env.ELEVENLABS_MODEL || 'eleven_v3';

let client;

// Returns an MP3 Buffer. prev/next are the neighbouring sentences, so intonation flows naturally.
export async function synthesize(text, lang, { prev, next } = {}) {
  if (ENGINE !== 'elevenlabs') throw new TranslateError(`TTS engine "${ENGINE}" is not set up yet`, 500);
  if (!process.env.ELEVENLABS_API_KEY) throw new TranslateError('ELEVENLABS_API_KEY is not set (see .env.example)', 500);
  client ??= new ElevenLabsClient({ apiKey: process.env.ELEVENLABS_API_KEY });

  try {
    const stream = await client.textToSpeech.convert(VOICE_ID, {
      text,
      modelId: MODEL_ID,
      languageCode: lang,
      outputFormat: 'mp3_44100_128',
      // v3 rejects neighbouring-sentence hints; the older models use them for smoother intonation.
      ...(MODEL_ID.startsWith('eleven_v3') ? {} : { previousText: prev || undefined, nextText: next || undefined }),
    });
    return Buffer.from(await new Response(stream).arrayBuffer());
  } catch (e) {
    if (e instanceof ElevenLabsError) {
      const detail = e.body?.detail?.message || e.body?.detail?.status || e.message;
      if (e.statusCode === 401) throw new TranslateError(`ElevenLabs rejected the request: ${detail}`, 500);
      if (e.statusCode === 429) throw new TranslateError('ElevenLabs rate limit hit, wait a moment and try again', 429);
      if (e.body?.detail?.code === 'paid_plan_required') throw new TranslateError(`ElevenLabs: ${detail} (or set ELEVENLABS_VOICE_ID to a default voice)`, 402);
      if (/quota/i.test(detail)) throw new TranslateError('ElevenLabs credits used up for this month', 429);
      throw new TranslateError(`ElevenLabs error: ${detail}`);
    }
    throw new TranslateError(`ElevenLabs error: ${e.message}`);
  }
}
