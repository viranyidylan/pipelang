// The only file that knows about translation providers:
//   translateSentence -> DeepL (whole-sentence translation, fast)
//   glossWords        -> Gemini (lemma + contextual meaning for each word)
import * as deepl from 'deepl-node';
import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { LANGUAGES } from './languages.js';

const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
let deeplClient, ai; // created lazily so the server starts without keys

export class TranslateError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

export async function translateSentence(sentence, lang) {
  if (!process.env.DEEPL_API_KEY) throw new TranslateError('DEEPL_API_KEY is not set (see .env.example)', 500);
  deeplClient ??= new deepl.DeepLClient(process.env.DEEPL_API_KEY);
  try {
    const result = await deeplClient.translateText(sentence, lang, 'en-US');
    return result.text;
  } catch (e) {
    if (e instanceof deepl.QuotaExceededError) throw new TranslateError('DeepL monthly free quota used up', 429);
    if (e instanceof deepl.TooManyRequestsError) throw new TranslateError('DeepL rate limit hit, wait a moment and try again', 429);
    if (e instanceof deepl.AuthorizationError) throw new TranslateError('DeepL rejected the API key', 500);
    throw new TranslateError(`DeepL error: ${e.message}`);
  }
}

// One Gemini call with a JSON schema. Returns the response text.
async function generate(prompt, schema) {
  if (!process.env.GEMINI_API_KEY) throw new TranslateError('GEMINI_API_KEY is not set (see .env.example)', 500);
  ai ??= new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  try {
    const response = await ai.models.generateContent({
      model: MODEL,
      contents: prompt,
      config: { responseMimeType: 'application/json', responseJsonSchema: schema },
    });
    return response.text;
  } catch (e) {
    if (e?.status === 429) throw new TranslateError('Gemini rate limit hit, wait a moment and try again', 429);
    if (e?.status === 503) throw new TranslateError('Gemini is overloaded right now, try again shortly', 503);
    throw new TranslateError(`Gemini error: ${e.message}`);
  }
}

const Words = z.object({
  words: z.array(
    z.object({
      s: z.number().int(),
      i: z.number().int(),
      lemma: z.string(),
      gloss: z.string(),
      hint: z.string().optional(), // friendly: word parts, endings in plain English
      note: z.string().optional(), // formal grammar (case, verb form, ...)
    }),
  ),
});
const wordsSchema = z.toJSONSchema(Words);

// One sentence: tokens are [{ t, w }] from segment.js. Returns { [tokenIndex]: { lemma, gloss, note } }.
export async function glossWords(sentence, tokens, lang) {
  return (await glossBatch([{ text: sentence, tokens }], lang))[0];
}

// Several sentences in ONE Gemini call (free-tier limits count requests, not tokens).
// sentences: [{ text, tokens }]. Returns one { [tokenIndex]: { lemma, gloss, note } } per sentence, in order.
export async function glossBatch(sentences, lang) {
  const sentenceList = sentences.map((x, s) => `[${s}] ${x.text}`).join('\n');
  const wordList = sentences
    .flatMap((x, s) => x.tokens.map((tok, i) => (tok.w ? `${s}.${i}: ${tok.t}` : null)))
    .filter(Boolean)
    .join('\n');

  const { name, lemma, glossExample, hintExamples, glossExtra } = LANGUAGES[lang];
  const prompt = `You are helping an English speaker learn ${name} by reading.

Sentences:
${sentenceList}

Words (sentence.index: word):
${wordList}

Return "words": one entry for EVERY word listed above, with
- "s": the sentence number
- "i": the index
- "lemma": ${lemma}
- "gloss": a short English meaning of this word as used in its sentence (include what prefixes, suffixes or endings add, e.g. "${glossExample}")
- "hint": optional, a friendly note on how the word is built, in plain English with no grammar terms:
  split a long or compound word into its parts with their meanings, or say what a prefix or ending adds
  (e.g. ${hintExamples}). Leave it out for short or obvious words.
- "note": optional, only if useful: a very short grammar hint (case, gender, noun class, verb form, etc.)${glossExtra ? `\n${glossExtra}` : ''}`;

  const text = await generate(prompt, wordsSchema);
  let parsed;
  try {
    parsed = Words.parse(JSON.parse(text));
  } catch {
    throw new TranslateError('Gemini returned an unexpected response');
  }

  const out = sentences.map(() => ({}));
  for (const { s, i, ...rest } of parsed.words) {
    if (sentences[s]?.tokens[i]?.w) out[s][i] = rest;
  }
  return out;
}

const Notes = z.object({
  points: z.array(z.object({
    kind: z.enum(['grammar', 'idiom', 'word choice']),
    title: z.string(),
    quote: z.string(),
    explanation: z.string(),
    pattern: z.string(),
    example: z.string(),
    exampleTranslation: z.string(),
  })),
});
const notesSchema = z.toJSONSchema(Notes);

// Loop mode step 3 ("notice"): the 1–3 things in a ~100-word passage most worth acquiring: a grammar
// structure, an idiomatic phrasing, or a telling word choice. Not a vocabulary list.
// Returns { points: [{ kind, title, quote, explanation, pattern, example, exampleTranslation }] }.
export async function chunkNotes(passage, lang) {
  const { name } = LANGUAGES[lang];
  const prompt = `You are an excellent ${name} teacher. Your student is an English speaker around A2 level who has
just read and listened to this passage with a translation, and understands what it says.

Passage:
${passage}

Pick the 1 to 3 things in THIS passage most worth noticing and acquiring. Each one must be one of:
- "grammar": a structure a learner will meet again and again (word order, a case after a preposition,
  a verb construction, a tense, a clause type, an ending that changes the meaning)
- "idiom": a phrasing ${name} speakers use that English would say differently
- "word choice": a word or collocation used in a telling way (e.g. a verb that's natural here where English uses another)

Quality bar:
- Choose what is genuinely useful and specific to this passage. Fewer, better points beat more.
- NEVER pick obvious words or basics: "and", "the", "is", pronouns, articles on their own, or cognates.
- Write like a sharp, friendly teacher, not a textbook: say what English does, what ${name} does instead,
  and why it matters. Plain words; name a grammar term only if it helps, and explain it.

For each point return:
- "kind": "grammar", "idiom" or "word choice"
- "title": a short, specific name (e.g. "wenn sends the verb to the end", not "Word order")
- "quote": the exact words from the passage that show it, copied character for character (a few words to one clause)
- "explanation": 1–2 sentences contrasting with English
- "pattern": a reusable template the student can apply elsewhere (e.g. "Wenn + subject + … + verb, verb + subject …")
- "example": a short new sentence in ${name}, different from the passage, using the same point
- "exampleTranslation": its English translation`;

  const text = await generate(prompt, notesSchema);
  let notes;
  try {
    notes = Notes.parse(JSON.parse(text));
  } catch {
    throw new TranslateError('Gemini returned an unexpected response');
  }
  return { points: notes.points.slice(0, 3) };
}
