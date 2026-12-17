// Lemmas (dictionary forms) for every word of a text, for known-word counts.
// Why lemmas: for learners, second-language research favours the lemma as the counting unit over word
// families, and Hungarian/German endings would turn one known word into hundreds of "unknown" exact forms.
//
// German, Hungarian and French: simplemma, a free offline Python library (server/py/setup-lemmas.sh), run once
// per text. Languages it doesn't know (Xhosa, Japanese): the lemma from a Gemini gloss if the word has been looked
// up, else the exact form (db.rebuildTextLemmas does that fallback).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as db from './db.js';
import { LANGUAGES } from './languages.js';

const PY = new URL('./py/.venv-lemmas/bin/python', import.meta.url).pathname;
const SCRIPT = new URL('./py/lemmas.py', import.meta.url).pathname;

// Mutable so tests can fake it. Returns one lemma per word, or null if the lemmatizer isn't set up.
export const lem = {
  async run(lang, words) {
    if (!LANGUAGES[lang]?.simplemma || !existsSync(PY)) return null;
    return new Promise((resolve, reject) => {
      const p = spawn(PY, ['-I', SCRIPT]);
      let out = '';
      let err = '';
      p.stdout.on('data', (d) => { out += d; });
      p.stderr.on('data', (d) => { err += d; });
      p.on('error', reject);
      p.on('close', (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`lemmatizer failed: ${err.trim().split('\n').at(-1)}`))));
      p.stdin.end(JSON.stringify({ lang, words }));
    });
  },
};

const running = new Map(); // textId -> promise

// Fills in lemmas for a text's sentences that have none, then rebuilds its lemma counts. Free and local.
export function lemmatizeText(textId) {
  if (!running.has(textId)) running.set(textId, doLemmatize(textId).finally(() => running.delete(textId)));
  return running.get(textId);
}

async function doLemmatize(textId) {
  try {
    const { lang, sentences } = db.sentencesForLemmas(textId);
    const todo = sentences.filter((s) => !s.lemmas);
    if (todo.length) {
      const words = todo.flatMap((s) => s.tokens.filter((t) => t.w).map((t) => t.t));
      const lemmas = await lem.run(lang, words);
      if (lemmas) {
        let k = 0;
        db.saveLemmas(todo.map((s) => ({ id: s.id, lemmas: s.tokens.map((t) => (t.w ? lemmas[k++] : null)) })));
      }
    }
  } catch (e) {
    console.error(`lemmas for text ${textId}:`, e.message);
  }
  db.rebuildTextLemmas(textId);
}

// At startup: texts made before lemmas existed (or while the lemmatizer was missing). One at a time.
export async function lemmatizeAll() {
  for (const id of db.textsNeedingLemmas()) await lemmatizeText(id);
}
