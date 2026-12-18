# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

# Pipelang

A LingQ-style reader for Hungarian, German, Xhosa, French and Japanese, planned to grow into a "scuba diving" app where any text, audio or video becomes a reading and listening lesson. It's a personal prototype, run with `npm run dev`: Vite on :5173, Express on :3001, and an optional Whisper sidecar on :3002. Ideas for later are in `BACKLOG.md`.

## Working here
- The user runs `npm run dev` themselves. Don't start it in the background without checking first: a second Vite refuses to start, and a stale server holding :3001 hides new code.
- It's a git repo, pushed to GitHub (`viranyidylan/pipelang`, pinned on the user's profile), working on `main`. Commit and push only when asked. Secrets live in `.env`, which is gitignored along with `server/data/` (the library and media). Check whether a key is set with `grep -q '^KEY=.\+' .env`, and never print the values.
- There's no browser here. Verify UI changes with `npx vite build` (in `client/`, then delete `dist/`), and say they're untested in the browser. The server can be tested with small `node --env-file=../.env` scripts in `server/`. `npm test` runs the alignment and guardrail tests (no network calls). Importing `db.js` from a script opens the real library (`server/data/pipelang.db`).
- Node's default happy-eyeballs timeout is too short on this WSL network: npm and fetch time out while curl works. That's why the server scripts carry `--network-family-autoselection-attempt-timeout=3000`. Use the same flag (or `NODE_OPTIONS`) for ad-hoc Node and npm.

## Cost rule: the user is on free tiers
Every external call is lazy, cached per sentence in SQLite (or as a file), and made at most once. Prefetch only one item ahead. Never bulk-generate or regenerate without being asked. The only bulk fetches are ones the user starts: page-view translation (DeepL and Gemini for the whole page) and "generate whole lesson" TTS. Page-view glosses are batched: one Gemini request per paragraph (`POST /api/words-batch`).
- Every paid call goes through `server/providers.js`, whose guardrails throw instead of paying twice. `guardrails.test.js` swaps its `raw` functions for counting fakes. Run `npm test` after touching anything that calls a provider.
- Transcripts are cached as `data/media/<file>.words.json`, so retry, realign and restarts don't call Scribe again. A YouTube video's human-made subtitles (never auto-captions) are written there too, so those lessons never reach Scribe.
- `setBody()` recreates a text's sentences, dropping their paid translations, glosses and TTS. Only use it on a text with no sentences.

| Purpose | Engine | Notes |
|---|---|---|
| Sentence translation | DeepL Free (`deepl-node`) | about 1 s per sentence |
| Word glosses and lemmas | Gemini `gemini-3.5-flash-lite` | Other models returned 404 or 503, or took about a minute. Free-tier rate limits are low. |
| TTS | ElevenLabs `eleven_v3`, voice George, `languageCode` per language | No Xhosa: ElevenLabs reads it with an English accent and the free local models (Simba-TTS-xho) weren't good enough, so Xhosa lessons need a recording. v3 rejects `previous_text`/`next_text`. The free plan can't use Voice Library voices through the API (`paid_plan_required`). |
| Speech-to-text and alignment | ElevenLabs Scribe `scribe_v3` | The user's key has restricted permissions (TTS and STT on; `user_read` and `voices_read` off). The local Whisper sidecar (`server/py/`) is an optional fallback and isn't set up. Whisper can't do Xhosa. |

## Data model essentials (`server/db.js`)
- Everything language-specific (segmenter abbreviations, TTS support, STT code, gloss-prompt conventions) is in `server/languages.js`. Each text has a `lang`.
- Sentences and tokens are made once, when a text is created (`segment.js`: `Intl.Segmenter` plus an abbreviation-merge fix). `tokens[i]` indices key everything: glosses, word times, seen state.
- `para` (paragraph number) isn't stored. `getText` works it out each time from line breaks in `texts.body`.
- An audio-only lesson is a text whose `body` starts as `''`. `media.js align()` transcribes it, fills the body with `setBody`, then aligns. That same function also aligns an upload to a pasted text. `media_status` goes `aligning`, then `ready` or `error`, and the client polls for it.
- Seen words are tracked per language in `seen_words` (`lang`, `word`), keyed by `wordKey(w, lang)` (NFC + locale-aware lowercase). The server and client have their own copies of `wordKey()`, and the two must stay identical.
- Loop mode works on chunks from `chunks.js` in four sizes (`SIZES`: beginner = one sentence, easy ~40, medium ~120, hard ~180 words; `getText` returns `chunks[size]`). They're computed on the server so step-3 notes (one Gemini call per chunk) can be cached in `chunk_notes`, keyed by size and sentence range: each size's notice prompt is pitched at its level (`translate.js` `NOTICE_LEVELS`). Notes made before levels existed have size `''` and still serve easy, medium and hard, but not beginner. Changing the chunking rule orphans existing notes.
- Japanese has no spaces and French splits elisions (`l'` + `homme`), so `segment.js` `splitHeard()` re-splits transcript words the same way before alignment.
- **Collections** (`collections` table; `texts.collection_id`, `position`) are ordered lessons: a YouTube playlist, a recording over 35 min split into ~30-min parts (`split.js`), or the user's own. A lesson's `media_status` goes `remote` → `downloading` → `pending` → `aligning` → `ready`. Only `lessons.js` `prepare()` moves a lesson out of `remote`/`pending`, and `POST /api/texts/:id/prepare` runs it for the opened lesson, then the next one: never further ahead. Restarts resume only `aligning`. yt-dlp and ffmpeg are in `~/.local/bin`; `youtube.js` (`yt`) and `split.js` (`ff`) are mutable objects so tests can fake them.
- **Seen vs known:** `seen_words` holds surface forms you clicked. `known_words` holds lemmas you marked known by hand in the pop-up, and nothing else adds to it. `word_marks` holds the other hand-set lemma marks: `familiar` (a highlight only, counted nowhere) and `ignored` (names, numbers, loanwords: left out of every count, and clicking one doesn't mark it seen). A lemma has at most one mark, known included (`db.setMark`, `PUT /api/marks/:lang/:lemma/:mark`). Known stats count lemmas (`text_lemmas` per text); `text_forms` carries each form's lemma so "% seen" can skip ignored ones. The lemmas come from simplemma (`server/py/setup-lemmas.sh`, offline; languages with `simplemma: true`); Xhosa and Japanese use Gemini gloss lemmas, else the exact form. `lemmas.js` (`lem`) can be faked in tests.
- Every playable thing is a clip `{src, start, end}`: a per-sentence TTS file, or a slice of the uploaded file.
