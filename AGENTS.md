# Pipelang

Guidance for AI coding agents working in this project.

## Project overview

Pipelang is a personal, local prototype of a LingQ-style language reader for Hungarian, German, Xhosa, French, and Japanese. It turns pasted text, audio/video uploads, and YouTube videos or playlists into reading and listening lessons. The reader supports sentence view, page view, contextual word glosses, translations, text-to-speech (TTS), aligned recordings, seen/known-word tracking, ordered collections, and a five-step listening/reading loop.

The main product constraint is cost: the user is on free tiers. Provider results are generated lazily, cached permanently, and protected against duplicate calls. `BACKLOG.md` contains future ideas, not current functionality.

## Technology stack and configuration

There are three separate npm packages, each with its own manifest and lockfile; npm workspaces are not used.

- **Root (`package.json`)**: orchestration only. `concurrently` starts the server, client, and optional Whisper sidecar. The root `postinstall` installs both child packages.
- **Client (`client/package.json`)**: Vue 3 single-file components, Vite, `@vitejs/plugin-vue`, plain JavaScript, and global CSS. There is no router, state-management library, TypeScript, or UI framework.
- **Server (`server/package.json`)**: Express 5, ESM JavaScript, Zod response validation, and the official DeepL, Google GenAI, and ElevenLabs SDKs. SQLite uses Node's built-in `node:sqlite` `DatabaseSync`, not an npm SQLite package.
- **Python (`server/py/`)**: an optional FastAPI/faster-whisper transcription sidecar and a separate, lightweight simplemma environment for offline lemmatization.
- **Vite (`client/vite.config.js`)**: the development server proxies `/api` and `/media` to `http://localhost:3001`.
- **Environment (`.env.example`)**: `GEMINI_API_KEY`, `DEEPL_API_KEY`, and `ELEVENLABS_API_KEY`, plus optional Gemini and ElevenLabs model/voice overrides. Additional code-level settings include `PORT`, `PIPELANG_DATA_DIR`, `STT_ENGINE`, `ALIGNER_URL`, `TTS_ENGINE`, `ELEVENLABS_STT_MODEL`, `WHISPER_MODEL`, `WHISPER_DEVICE`, and `YTDLP_BIN`.

Use a Node.js version that provides `node:sqlite` and supports `--env-file-if-exists`; no `engines` version is declared. YouTube and long-media features also require `yt-dlp`, `ffmpeg`, and `ffprobe` on `PATH`. `YTDLP_BIN` can override the yt-dlp executable.

## Install, run, build, and test

Run these from the project root unless a command says otherwise.

```bash
# Install root, server, and client dependencies (postinstall handles the children).
npm install

# Start Express on :3001, Vite on :5173, and Whisper on :3002 if installed.
npm run dev

# Run the complete offline server test suite.
npm test

# Build the client into client/dist/.
npm --prefix client run build

# Preview the production client build.
npm --prefix client run preview

# Start the server without watch mode.
npm --prefix server start
```

The user normally runs `npm run dev` themselves. Do not start another development stack in the background without checking first: a second Vite instance refuses to start, and a stale process holding port 3001 can hide new server code. Server development uses Node watch mode and loads `../.env` when present.

Optional local Python setup:

```bash
# Offline lemmas for Hungarian, German, and French.
server/py/setup-lemmas.sh

# Optional faster-whisper sidecar; its model downloads on first transcription.
server/py/setup.sh
```

`npm run dev` always includes `server/py/run.sh`, but that script exits successfully when Whisper is not installed. It selects CUDA when a small test inference works and otherwise uses CPU. The default Whisper model is `large-v3-turbo`; the model download is about 1.6 GB.

There is no root build script, linter, formatter, type checker, client test runner, CI configuration, container setup, or automated deployment process. Production consists of the server start command and the static Vite build; hosting and production proxy configuration are not included. Remove generated `client/dist/` after build-only verification unless the artifact is needed.

## Runtime architecture

### Client

- `client/src/main.js` mounts `App.vue` and imports the global stylesheet.
- `App.vue` is the navigation state machine: language picker → library → optional collection → reader. It uses conditional components rather than routes and stores language/theme preferences in `localStorage`.
- `client/src/api.js` wraps all HTTP calls. GET requests retry briefly while the development server restarts; media uploads are raw request bodies with metadata in headers.
- `components/Languages.vue`, `Library.vue`, and `Collection.vue` handle language selection, text/YouTube creation, collection organization, progress, and coverage summaries.
- `components/Reader.vue` owns reading, lookup, playback, media polling, collection progress, and loop-mode state. `Sentence.vue` renders tokens and glosses; `WordPopup.vue` handles seen/known actions and browser speech for a word.
- `player.js` owns the single HTML audio element and plays `{ src, start, end }` clips. `speech.js` wraps the browser Web Speech API. `words.js` contains word normalization and coverage formatting.
- `style.css` defines the complete light/dark theme through CSS variables and all component styling.

### Server

- `index.js` listens on port 3001 by default, resets interrupted downloads, resumes interrupted alignments, and backfills local lemmas at startup.
- `app.js` defines the JSON/upload API, serves `/media/tts` and `/media/files`, deduplicates concurrent lookups with `inFlight`, and batches paragraph glosses into groups of about 150 words.
- `db.js` opens and migrates SQLite, segments new texts, exposes all persistence/query functions, calculates seen/known statistics, and defines media/data directories.
- `languages.js` centralizes language-specific abbreviations, ordinal handling, TTS/STT capability, prompt conventions, Japanese spacing, French elision, and simplemma support. Add language behavior here rather than scattering language checks through the app.
- `segment.js` uses `Intl.Segmenter` for sentences and tokens. Tokens are `{ t, w }`, where `t` is exact text and `w` marks words; joining all `t` values reconstructs the sentence.
- `providers.js` is the mandatory gateway for translation, gloss, notes, TTS, and transcription calls. `translate.js`, `tts.js`, and `stt.js` implement DeepL, Gemini, ElevenLabs TTS/Scribe, and Whisper access.
- `media.js` streams uploads to disk, reuses cached timed words, creates transcripts for audio-only lessons, and aligns audio to text. `align.js` performs banded Needleman–Wunsch word alignment and fills unmatched sentence gaps.
- `lessons.js`, `youtube.js`, `split.js`, and `subs.js` implement lazy YouTube preparation, playlists, human-subtitle import, long-recording splitting, chapter/silence handling, and WebVTT conversion. External programs are launched with argument arrays, never through a shell.
- `lemmas.js` and `py/lemmas.py` provide offline simplemma lemmas where supported. Xhosa and Japanese use Gemini gloss lemmas when available, then exact forms as a fallback.
- `chunks.js` computes canonical loop chunks: easy ≈40, medium ≈120, and hard ≈180 words, with inclusive sentence ranges.

### Data and media

The default database is `server/data/pipelang.db`; importing `db.js` opens it immediately. Set `PIPELANG_DATA_DIR` **before dynamically importing `db.js`** in tests or ad hoc scripts that must not touch the real library.

Important tables are `texts`, `sentences`, `collections`, `seen_words`, `known_words`, `text_lemmas`, `text_forms`, and `chunk_notes`. Sentence tokens, glosses, lemmas, and alignment data are stored as JSON. Paragraph numbers are derived from line breaks in `texts.body` by `getText()` rather than stored.

Generated TTS files live under `server/data/audio/tts/`. Uploaded/downloaded media and `<media-file>.words.json` transcript caches live under `server/data/media/`. Deleting a text also deletes its media, transcript cache, and generated TTS files.

A lesson's media state follows `remote` → `downloading` → `pending` → `aligning` → `ready`, with `error` available on failure. Only `lessons.js` `prepare()` moves lessons out of `remote`/`pending`. Opening a collection lesson prepares it and then the next lesson, never more than one ahead. Restarting resets interrupted downloads and resumes only interrupted alignments. Recordings longer than 35 minutes become collections of roughly 30-minute parts.

## Provider cost and caching rules

These rules are functional requirements, and `guardrails.test.js` verifies them with counting fakes:

1. Route every paid or free-tier-quota call through `server/providers.js`. Do not bypass it by calling network functions in `translate.js`, `tts.js`, or `stt.js` directly.
2. Make a translation, gloss, TTS, chunk-note, or transcription request at most once for the same stored result. Concurrent requests must share an in-flight promise.
3. Preserve SQLite and file caches. Never bulk-generate or regenerate provider content without an explicit user request. Prefetch only one item ahead.
4. The deliberate bulk operations are user-initiated page translation/gloss loading and whole-lesson TTS. Paragraph glosses must remain batched, normally one Gemini request per approximately 150 words.
5. Reuse `<media-file>.words.json` on retries, realignment, and restarts. Human-made YouTube subtitles are used as transcripts; automatic captions are not downloaded, and subtitle-backed lessons must not call Scribe.
6. Xhosa has `tts: false`; do not send it to ElevenLabs TTS. Its listening lessons require recordings.
7. `db.setBody()` deletes and recreates a text's sentences, discarding their paid translations, glosses, TTS, and alignment. Use it only where sentence replacement is intended, principally the initial transcript of an audio-only lesson.
8. Chunk notes are keyed by sentence range. Changing `chunks.js` targets or boundaries orphans existing cached notes.

DeepL handles sentence translation, Gemini defaults to `gemini-3.5-flash-lite` for glosses and notes, ElevenLabs defaults to `eleven_v3` for TTS and `scribe_v3` for transcription, and Whisper is the local transcription fallback. ElevenLabs v3 must not receive neighbouring-sentence hints; older models use them for intonation.

## Code style and invariants

- Use ESM imports/exports, plain JavaScript, Vue `<script setup>`, the Composition API, two-space indentation, semicolons, and predominantly single quotes, matching the surrounding files.
- Keep the existing small-module structure and mutable test seams: `raw` in `providers.js`, `yt` in `youtube.js`, `ff` in `split.js`, and `lem` in `lemmas.js` are intentionally replaceable by tests.
- Comments generally document data shapes, state transitions, performance choices, and non-obvious invariants. Update them when behavior changes.
- Keep `wordKey()` identical in `server/db.js` and `client/src/words.js`: NFC normalization followed by locale-aware lowercase. Seen words are surface forms per language; known words are lemmas and are changed only explicitly by the user.
- Token array indices key glosses, lemmas, and word timings. Preserve tokenization/alignment compatibility, including French elisions and Japanese resegmentation.
- Sentences are created once for normal texts. `getText()` derives paragraphs and all loop chunk sizes on each read.
- In `Reader.vue`, `pos` is the shared sentence index across sentence, page, and loop views. Page/loop views derive their current page from it. Do not reset translation, popup, or playback state merely because `pos` changes within one page.
- Playback loops use the `session` counter to invalidate stale asynchronous loops. Stop audio before changing view so the current sentence is retained correctly. `ensure()` and `ensureWordsBatch()` share pending promises; preserve this deduplication.
- Page view uses whole paragraphs of about 180 words, splitting only oversized paragraphs. Loop view reuses this machinery with server-provided chunks. Watcher order in `Reader.vue` is significant, especially the `[mode, step, pageIdx, loopSize]` watcher after the `pos`/`mode` watchers.

## Testing instructions

`npm test` runs three plain Node assertion scripts in sequence; it does not use `node --test` or a third-party framework:

```bash
node server/align.test.js       # segmentation, alignment, transcript handling, and chunks
node server/split.test.js       # part planning, subtitles, and playlist ordering
node server/guardrails.test.js  # API behavior, caching, batching, and lazy media preparation
```

All tests are offline and require no API keys. `guardrails.test.js` sets a temporary `PIPELANG_DATA_DIR` before imports, replaces provider/tool functions with fakes, starts Express on an ephemeral port, and removes its temporary library afterward. Run the full suite after changing any provider path, caching behavior, segmentation, alignment, collection preparation, or database behavior. Extend the existing script-style tests rather than introducing a new test framework without a project decision.

For client changes, run `npm --prefix client run build`. There are no automated client tests. This environment has no browser-based verification workflow, so report UI behavior that still needs browser testing. Small ad hoc server scripts can use Node's environment-file support, but must isolate the database when appropriate.

On the user's WSL network, Node's default happy-eyeballs timeout has caused npm/fetch timeouts while curl works. The server scripts therefore include `--network-family-autoselection-attempt-timeout=3000`; use the same flag or `NODE_OPTIONS` for relevant ad hoc Node/npm commands if that problem appears.

## Security and local-data safety

- `.env` contains real API keys and is gitignored. Never print, copy, or transmit its values. Check only whether a required key is present when diagnosing configuration.
- Treat `server/data/pipelang.db` and its media/TTS files as the user's real library. Do not delete, reset, or use them as test fixtures. Use a temporary `PIPELANG_DATA_DIR` and fake external services.
- Do not make real provider calls merely to verify a change; the established test suite is deliberately offline.
- Uploads are streamed to disk rather than loaded into memory. Preserve raw-body handling and filename decoding when changing media routes.
- Preserve the YouTube URL validation and shell-free subprocess invocation.
- This is a personal local application with no authentication layer or production deployment configuration in the project.
