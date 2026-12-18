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

// The field order is the order Gemini writes them in, and it matters: the lite model used to name a topic
// first (kind, title) and then attach whatever quote came to mind, so a point about possessive endings
// could quote words with none. Now it copies the words first, picks the word in them that carries the
// point, and breaks that word into its parts, before it may say what the point is.
const Notes = z.object({
  points: z.array(z.object({
    quote: z.string(),
    focus: z.string(),
    breakdown: z.string(),
    kind: z.enum(['grammar', 'idiom', 'word choice']),
    title: z.string(),
    explanation: z.string(),
    pattern: z.string(),
    example: z.string(),
    exampleTranslation: z.string(),
  })),
});
const notesSchema = z.toJSONSchema(Notes);

// What step 3 points out at each loop size (chunks.js SIZES): the smaller the chunk, the more basic the
// student and the points. `pick` says what to look for, `bar` what to avoid and how to write; `max` caps the points.
const NOTICE_LEVELS = {
  beginner: {
    student: 'an English speaker who is a complete beginner (around A0–A1) and knows only a handful of words',
    passage: 'sentence',
    max: 2,
    pick: `Pick the 1 or 2 most basic, most useful things in THIS sentence for someone just starting. Basics are exactly
right here: how a common verb changes for "I / you / he", what an article or ending tells you (gender, plural,
"the" vs "a"), basic word order (where the verb goes, how a question or "not" is made), a pronoun, a
question word, a greeting or a set everyday phrase.`,
    bar: `- Assume nothing: the student may not know what an article, an ending or a conjugation is. Show it, don't name it.
- Pick what they'll see in almost every sentence from now on. Skip anything rare, even if it's interesting.
- Keep it very short and concrete: one idea per point, no grammar terms unless you explain them in a few words.
- The example must be very short (3 to 6 words) and use only the most common words.`,
  },
  easy: {
    student: 'an English speaker who is a beginner (around A1–A2)',
    passage: 'passage',
    max: 2,
    pick: `Pick the 1 or 2 A1–A2 fundamentals in THIS passage most worth noticing: the core grammar every learner needs
first, such as present-tense verb endings, gender and articles, plurals, the case a common preposition takes,
basic word order (verb second, verb at the end), negation, possessives, the everyday past tense, or a very
common fixed phrase.`,
    bar: `- Basic words like articles and pronouns are fine IF they show a pattern (e.g. what "dem" tells you), never just as vocabulary.
- Choose patterns the student will meet constantly, not exceptions or rare forms. Skip cognates.
- Explain simply: name a grammar term only if it helps, and explain it in a few words.
- The example should be short and use common words.`,
  },
  medium: {
    student: 'an English speaker around A2–B1',
    passage: 'passage',
    max: 3,
    pick: `Pick the 1 to 3 things in THIS passage most worth noticing and acquiring. Still foundational and
high-frequency, but one step past the basics: subordinate-clause word order, past tenses and when each is used, separable
or reflexive verbs, modal verbs, case use, comparatives, connectors like "because / although / so that", or a
common collocation or idiom.`,
    bar: `- Choose what is genuinely useful and specific to this passage. Fewer, better points beat more.
- NEVER pick obvious words or basics the student already knows: "and", "the", "is", pronouns, articles on their own,
  present-tense endings, or cognates.`,
  },
  hard: {
    student: 'an intermediate English speaker around B1–B2',
    passage: 'passage',
    max: 3,
    pick: `Pick the 1 to 3 things in THIS passage most worth noticing and acquiring, leaning towards grammar. Still the
important, high-frequency structures, not trivia: e.g. the subjunctive or conditional, the passive, relative and
participle clauses, verb aspect, tense or mood choices English doesn't make, case or word-order subtleties,
nuanced connectors, register, or an idiom a fluent speaker would use.`,
    bar: `- Choose what is genuinely useful and specific to this passage. Fewer, better points beat more.
- NEVER pick beginner material: "and", "the", "is", pronouns, articles, basic verb endings, simple word order, or cognates.
- Prefer a structure the student can reuse over a one-off rare or literary form.`,
  },
};

// Letters and digits only, lowercased: what "this text contains that text" is checked on, so spacing,
// punctuation and capitals don't matter (and Japanese, with no spaces, works the same way).
const bare = (s, lang) => s.normalize('NFC').toLocaleLowerCase(lang).replace(/[^\p{L}\p{N}]+/gu, '');

// Drops points that aren't anchored in the text: the quote must be in it, and the focus in the quote.
// It can't catch an explanation that doesn't fit its quote, which is what the field order is for.
export function groundedPoints(points, text, lang) {
  const all = bare(text, lang);
  return points.filter((p) => {
    const q = bare(p.quote, lang);
    const f = bare(p.focus, lang);
    return q && f && all.includes(q) && q.includes(f);
  });
}

// Loop mode step 3 ("notice"): the 1–3 things in a chunk most worth acquiring at the chunk size's level
// (NOTICE_LEVELS): a grammar structure, an idiomatic phrasing, or a telling word choice. Not a vocabulary list.
// sentences: [{ text, translation }], translation null if it hasn't been fetched (none is fetched for this).
// Returns { points: [{ quote, focus, breakdown, kind, title, explanation, pattern, example, exampleTranslation }] }.
export async function chunkNotes(sentences, lang, size = 'medium') {
  const { name, hintExamples } = LANGUAGES[lang];
  const lv = NOTICE_LEVELS[size] ?? NOTICE_LEVELS.medium;
  const passage = sentences.map((s) => s.text).join(' ');
  // The translations the student saw in step 2 are already stored, so they're free to include, and they keep
  // the lite model from misreading what a phrase means.
  const lines = sentences.map((s) => (s.translation ? `${s.text}\n  (English: ${s.translation})` : s.text)).join('\n');
  const prompt = `You are an excellent ${name} teacher. Your student is ${lv.student}. They have just read and listened
to this ${lv.passage} with a translation, and understand what it says.

${lv.passage === 'sentence' ? 'Sentence' : 'Passage'}:
${lines}

${lv.pick}

Each point must be one of:
- "grammar": a structure (word order, an ending, a case, a verb form, a tense, a clause type)
- "idiom": a phrasing ${name} speakers use that English would say differently
- "word choice": a word or collocation used in a telling way (e.g. a verb that's natural here where English uses another)

Quality bar:
${lv.bar}
- Write like a sharp, friendly teacher, not a textbook: say what English does, what ${name} does instead,
  and why it matters. Plain words.

Work from the words, not from a topic. Every point must be visibly true of the quoted words: if you can't
point at the exact word or ending in the ${lv.passage} that shows it, leave the point out. Don't explain with
a phrase that isn't in the ${lv.passage}; the only made-up sentence is "example".

For each point return, in this order:
- "quote": the exact words from the ${lv.passage} that show it, copied character for character (a few words to one clause)
- "focus": the one word or short phrase inside "quote" that carries the point, copied exactly
- "breakdown": "focus" taken apart into its pieces with what each piece means, as here: ${hintExamples}
- "kind": "grammar", "idiom" or "word choice"
- "title": a short, specific name for what "focus" shows (e.g. "wenn sends the verb to the end", not "Word order")
- "explanation": 1–2 sentences contrasting with English, about "focus" as it's used in this ${lv.passage}
- "pattern": a reusable template the student can apply elsewhere (e.g. "Wenn + subject + … + verb, verb + subject …")
- "example": a short new sentence in ${name}, different from the ${lv.passage}, using the same point
- "exampleTranslation": its English translation`;

  const text = await generate(prompt, notesSchema);
  let notes;
  try {
    notes = Notes.parse(JSON.parse(text));
  } catch {
    throw new TranslateError('Gemini returned an unexpected response');
  }
  return { points: groundedPoints(notes.points, passage, lang).slice(0, lv.max) };
}
