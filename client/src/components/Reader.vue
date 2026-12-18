<script setup>
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue';
import { api } from '../api.js';
import Sentence from './Sentence.vue';
import { playClip, setRate, stopClip } from '../player.js';
import { wordKey, coverageText } from '../words.js';
import { speak } from '../speech.js';

const props = defineProps({ textId: Number, language: { type: Object, required: true } });
const lang = props.language.code;
const emit = defineEmits(['close', 'open']); // close(collectionId?) goes back; open(textId) opens another lesson

const text = ref(null);
const pos = ref(0); // current sentence index; in page and loop mode, the page/chunk is the one containing it
// 'sentence' | 'page' | 'loop' (5-step loop over chunks). Loop mode is remembered per text.
const loopKey = `loop:${props.textId}`;
const savedStep = Number(localStorage.getItem(loopKey)) || 0;
const mode = ref(savedStep ? 'loop' : localStorage.getItem('mode') === 'page' ? 'page' : 'sentence');
const paged = computed(() => mode.value !== 'sentence'); // page and loop mode share the page machinery
const step = ref(savedStep || 1); // loop mode's step, 1–5
// Loop chunk size, for all texts: the server sends chunks for each (server/chunks.js SIZES).
// Step 3's notes are pitched at the size's level: beginner (one sentence) points out the very basics.
const LOOP_SIZES = [['beginner', '1 sentence'], ['easy', '~40 words'], ['medium', '~120 words'], ['hard', '~180 words']];
const loopSize = ref(LOOP_SIZES.some(([k]) => k === localStorage.getItem('loopSize')) ? localStorage.getItem('loopSize') : 'medium');
const showTranslation = ref(false);
const selected = ref(null); // pinned popup: { sid, i } (sentence id, token index)
// Each sentence has lookups 'translation' (DeepL), 'words' (Gemini) and 'audio' (TTS),
// keyed `${kind}:${sentenceId}`.
const loading = ref(new Set());
const errors = ref({});
const pending = new Map(); // key -> promise, so a second caller can wait for a lookup in flight

const posKey = `pos:${props.textId}`;
const sentences = computed(() => text.value?.sentences ?? []);
const current = computed(() => sentences.value[pos.value]);
const isLoadingFor = (s, kind) => Boolean(s) && loading.value.has(`${kind}:${s.id}`);
const errorOf = (s, kind) => s && errors.value[`${kind}:${s.id}`];

function ensure(s, kind) {
  const key = `${kind}:${s?.id}`;
  if (!s || s[kind] != null) return Promise.resolve();
  if (pending.has(key)) return pending.get(key);
  loading.value = new Set(loading.value).add(key);
  delete errors.value[key];
  const p = api[kind](s.id)
    .then((r) => { s[kind] = r[kind]; })
    .catch((e) => { errors.value[key] = e.message; })
    .finally(() => {
      pending.delete(key);
      const next = new Set(loading.value);
      next.delete(key);
      loading.value = next;
    });
  pending.set(key, p);
  return p;
}

// Glosses for several sentences (a page-view paragraph) in one request. Each sentence gets a
// `pending` entry, so ensure(s, 'words') waits for the batch instead of asking again.
function ensureWordsBatch(list) {
  const todo = list.filter((s) => s && s.words == null && !pending.has(`words:${s.id}`));
  if (todo.length) {
    const keys = todo.map((s) => `words:${s.id}`);
    loading.value = new Set([...loading.value, ...keys]);
    keys.forEach((k) => delete errors.value[k]);
    const p = api.wordsBatch(todo.map((s) => s.id))
      .then((r) => todo.forEach((s, k) => {
        if (r.words[s.id]) s.words = r.words[s.id];
        else errors.value[keys[k]] = r.error || 'Could not look up these words';
      }))
      .catch((e) => keys.forEach((k) => { errors.value[k] = e.message; }))
      .finally(() => {
        keys.forEach((k) => pending.delete(k));
        const next = new Set(loading.value);
        keys.forEach((k) => next.delete(k));
        loading.value = next;
      });
    keys.forEach((k) => pending.set(k, p));
  }
  return Promise.all(list.map((s) => s && pending.get(`words:${s.id}`)));
}
const glossPara = (para) => ensureWordsBatch(para.map((i) => sentences.value[i]));

function load(s) {
  ensure(s, 'translation');
  ensure(s, 'words');
}

// --- Pages: whole paragraphs, about PAGE_WORDS words each (long paragraphs split by sentence) ---
const PAGE_WORDS = 180;
const wordCount = (s) => s.tokens.filter((t) => t.w).length;

// pages[p] = list of paragraphs; each paragraph = list of sentence indices.
// In loop mode the pages are the server's chunks of the chosen size (server/chunks.js), split by paragraph.
const pages = computed(() => {
  const ss = sentences.value;
  if (mode.value === 'loop') {
    return (text.value?.chunks?.[loopSize.value] ?? []).map(([from, to]) => {
      const paras = [];
      for (let i = from; i <= to; i++) {
        if (i === from || ss[i].para !== ss[i - 1].para) paras.push([]);
        paras.at(-1).push(i);
      }
      return paras;
    });
  }
  const paras = [];
  ss.forEach((s, i) => {
    if (!paras.length || s.para !== ss[i - 1].para) paras.push([]);
    paras.at(-1).push(i);
  });
  const out = [];
  let page = [];
  let n = 0;
  const flush = () => { if (page.length) out.push(page); page = []; n = 0; };
  for (const para of paras) {
    const pw = para.reduce((a, i) => a + wordCount(ss[i]), 0);
    if (n && n + pw > PAGE_WORDS) flush();
    if (pw <= PAGE_WORDS) { page.push(para); n += pw; continue; }
    let chunk = [];
    for (const i of para) {
      if (chunk.length && n + wordCount(ss[i]) > PAGE_WORDS) { page.push(chunk); flush(); chunk = []; }
      chunk.push(i);
      n += wordCount(ss[i]);
    }
    page.push(chunk);
  }
  flush();
  return out;
});
const pageOf = computed(() => {
  const m = [];
  pages.value.forEach((pg, p) => pg.flat().forEach((i) => { m[i] = p; }));
  return m;
});
const pageIdx = computed(() => pageOf.value[pos.value] ?? 0);
const pageSentences = computed(() => pages.value[pageIdx.value]?.flat() ?? []);

// Fetch translations (one sentence at a time) and glosses (one batch per paragraph) for the page.
let pageLoadRun = 0;
async function loadPage() {
  const run = ++pageLoadRun;
  for (const para of pages.value[pageIdx.value] ?? []) {
    const glosses = glossPara(para);
    for (const i of para) {
      if (run !== pageLoadRun || !paged.value) return;
      await ensure(sentences.value[i], 'translation');
    }
    await glosses;
  }
}
const paraTranslation = (para) =>
  para.map((i) => sentences.value[i].translation ?? (isLoadingFor(sentences.value[i], 'translation') ? '…' : '')).join(' ');
const paraError = (para) => para.map((i) => errorOf(sentences.value[i], 'translation')).find(Boolean);

// --- Seen words (library-wide): unseen until you click them ---
const seen = ref(new Set());
const isSeen = (tok) => seen.value.has(wordKey(tok.t, lang));

function applySeen(key, value) {
  const next = new Set(seen.value);
  if (value) next.add(key); else next.delete(key);
  seen.value = next;
}

// Updates the screen straight away; undoes it if the server didn't save it.
function setSeen(tok, value) {
  const key = wordKey(tok.t, lang);
  if (seen.value.has(key) === value) return;
  applySeen(key, value);
  api.setSeen(lang, key, value).catch(() => applySeen(key, !value));
}

// --- Marks, set by hand in the pop-up, by lemma (s.lemmas[i], from the server): familiar → known, or ignored.
// One per lemma. Known counts towards "% known"; familiar is a highlight only; ignored words (names, numbers,
// loanwords) are left out of every count, and clicking one doesn't mark it seen.
const marks = ref(new Map()); // lemma -> 'known' | 'familiar' | 'ignored'
const marksFrom = (t) => new Map([...t.known.map((k) => [k, 'known']), ...t.familiar.map((k) => [k, 'familiar']),
  ...t.ignored.map((k) => [k, 'ignored'])]);
const markOf = (s, i) => marks.value.get(s.lemmas?.[i]) ?? null;
const isIgnored = (s, i) => markOf(s, i) === 'ignored';
function setMark(s, i, mark) {
  const lemma = s.lemmas?.[i];
  const before = marks.value.get(lemma) ?? null;
  if (!lemma || before === mark) return;
  const apply = (m) => { const next = new Map(marks.value); if (m) next.set(lemma, m); else next.delete(lemma); marks.value = next; };
  apply(mark);
  api.setMark(lang, lemma, mark).catch(() => apply(before));
}
// Distinct lemmas known, and coverage: the share of running words that are known (what research
// ties to comprehension: ~95% to follow a text with help, ~98% to read it comfortably).
const knownStats = computed(() => {
  const lemmas = new Set();
  const knownLemmas = new Set();
  let tokens = 0, seenTokens = 0, knownTokens = 0;
  for (const s of sentences.value) {
    s.tokens.forEach((tok, i) => {
      if (!tok.w || isIgnored(s, i)) return;
      tokens++;
      if (isSeen(tok)) seenTokens++;
      const k = s.lemmas?.[i];
      if (!k) return;
      lemmas.add(k);
      if (marks.value.get(k) === 'known') { knownTokens++; knownLemmas.add(k); }
    });
  }
  return coverageText({ seenTokens, knownTokens, tokens, knownLemmas: knownLemmas.size, lemmas: lemmas.size });
});

// Listen to one word with the browser's own voice (free; Edge has the best ones). Not cut from the
// recording: word timings are a fraction off, which sounds wrong on short words.
async function listenWord(s, i) {
  if (!(await speak(s.tokens[i].t, lang))) {
    audioError.value = `This browser has no ${props.language.name} voice for single words. Edge has the most voices.`;
  }
}

const selectedIn = (s) => (selected.value?.sid === s.id ? selected.value.i : null);

function clickWord(s, tok, i) {
  if (!isIgnored(s, i)) setSeen(tok, true);
  selected.value = selectedIn(s) === i ? null : { sid: s.id, i };
  ensure(s, 'words');
  // In page mode, the clicked sentence becomes the place to zoom into / play from.
  if (paged.value && !playing.value) pos.value = s.idx;
}

// --- Audio ---
// TTS: one clip per sentence, played back to back. Uploaded media: one continuous clip.
const SPEEDS = [0.6, 0.75, 0.9, 1];
const rate = ref(Number(localStorage.getItem('rate')) || 1);
const playing = ref(false);
const playingIdx = ref(null); // sentence being spoken
const audioError = ref('');
let listened = false; // once you've used Listen, the next sentence's audio is prefetched
let session = 0; // bumps on every stop, so an old playback loop knows to quit
watch(rate, (r) => { localStorage.setItem('rate', String(r)); setRate(r); });

// Languages with no AI voice (Xhosa) can only play an aligned recording.
const canListen = computed(() => props.language.tts || mediaReady.value);
const generating = computed(() => playing.value && isLoadingFor(sentences.value[playingIdx.value], 'audio'));

function stopAudio() {
  session++;
  stopClip();
  // Stopping mid-page leaves you on the sentence you were hearing (zoom in / resume from there).
  if (paged.value && playingIdx.value != null) pos.value = playingIdx.value;
  playing.value = false;
  playingIdx.value = null;
}

async function playRange(from, to) {
  const my = ++session;
  const live = () => my === session;
  const ss = sentences.value;
  listened = true;
  playing.value = true;
  audioError.value = '';
  try {
    if (mediaReady.value && ss[from].audioStart != null) {
      playingIdx.value = from;
      await playClip(
        { src: text.value.media.url, start: ss[from].audioStart, end: ss[to].audioEnd },
        {
          rate: rate.value,
          onTime: (t) => {
            let k = playingIdx.value;
            while (k < to && ss[k + 1].audioStart != null && t >= ss[k + 1].audioStart) k++;
            playingIdx.value = k;
          },
        },
      );
    } else if (!props.language.tts) {
      audioError.value = `There's no AI voice for ${props.language.name}: add a recording to listen`;
    } else {
      for (let i = from; i <= to && live(); i++) {
        playingIdx.value = i;
        ensure(ss[i + 1], 'audio'); // prefetch the next clip while this one plays
        await ensure(ss[i], 'audio');
        if (!live()) return;
        if (!ss[i].audio) { audioError.value = errorOf(ss[i], 'audio') || 'Could not generate audio'; break; }
        await playClip({ src: ss[i].audio }, { rate: rate.value });
      }
    }
  } catch (e) {
    if (live()) audioError.value = e.message;
  }
  if (live()) { playing.value = false; playingIdx.value = null; }
}

function togglePlay() {
  if (playing.value) return stopAudio();
  if (!current.value || !canListen.value) return;
  if (mode.value === 'sentence') playRange(pos.value, pos.value);
  else if (mode.value === 'loop') playRange(pageSentences.value[0], pageSentences.value.at(-1)); // always the whole chunk
  else playRange(pos.value, pageSentences.value.at(-1));
}

// --- Whole-lesson TTS: generate every missing sentence up front, in the background ---
const missingAudio = computed(() => sentences.value.filter((s) => !s.audio));
const missingChars = computed(() => missingAudio.value.reduce((n, s) => n + s.text.length, 0));
const audioJob = computed(() => text.value?.audioJob ?? null);
let audioJobTimer = null;

async function generateAll() {
  const n = missingAudio.value.length;
  const ok = confirm(`Generate the AI voice for ${n} sentence${n === 1 ? '' : 's'} now?\n\n`
    + `This uses about ${missingChars.value.toLocaleString()} characters of your ElevenLabs credits.`);
  if (!ok) return;
  try {
    text.value.audioJob = (await api.audioAll(props.textId)).audioJob;
    pollAudioJob();
  } catch (e) {
    audioError.value = e.message;
  }
}

// Picks up newly generated clips as the job goes, until it finishes.
async function pollAudioJob() {
  clearTimeout(audioJobTimer);
  const fresh = await api.getText(props.textId);
  fresh.sentences.forEach((f, k) => { if (f.audio && sentences.value[k] && !sentences.value[k].audio) sentences.value[k].audio = f.audio; });
  text.value.audioJob = fresh.audioJob;
  if (fresh.audioJob?.running) audioJobTimer = setTimeout(pollAudioJob, 2000);
}

// --- Uploaded audio/video ---
const mediaReady = computed(() => text.value?.media?.status === 'ready');
// Statuses on the way to a readable lesson (lessons.js prepare): remote -> downloading -> pending -> aligning.
const PREPARING = ['remote', 'downloading', 'pending', 'aligning'];
const transcribing = computed(() => !sentences.value.length && PREPARING.includes(text.value?.media?.status));
const uploading = ref(false);
const fileInput = ref(null);
let pollTimer = null;

async function refreshMedia() {
  const fresh = await api.getText(props.textId);
  if (fresh.sentences.length !== sentences.value.length) {
    // An audio-only lesson just got its transcript: take the whole new text.
    text.value = fresh;
    seen.value = new Set(fresh.seen);
    marks.value = marksFrom(fresh);
    pos.value = 0;
    if (mode.value === 'sentence') { load(current.value); load(sentences.value[1]); }
  } else text.value.media = fresh.media;
  if (fresh.media?.status === 'ready') {
    fresh.sentences.forEach((f, k) => {
      Object.assign(sentences.value[k], { audioStart: f.audioStart, audioEnd: f.audioEnd });
    });
  }
  clearTimeout(pollTimer);
  if (PREPARING.includes(fresh.media?.status)) pollTimer = setTimeout(refreshMedia, 2000);
}

async function onFile(e) {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  stopAudio();
  uploading.value = true;
  audioError.value = '';
  try {
    await api.uploadMedia(props.textId, file);
    await refreshMedia();
  } catch (err) {
    audioError.value = err.message;
  } finally {
    uploading.value = false;
  }
}

async function realign() {
  // A lesson with no text yet may have failed to download (no file to realign): prepare retries either step.
  await (sentences.value.length ? api.realign(props.textId) : api.prepare(props.textId));
  await refreshMedia();
}

// --- Navigation ---
function go(delta) {
  if (mode.value === 'sentence') {
    const n = pos.value + delta;
    if (n >= 0 && n < sentences.value.length) pos.value = n;
  } else {
    const p = pageIdx.value + delta;
    if (p < 0 || p >= pages.value.length) return;
    stopAudio();
    pos.value = pages.value[p][0][0];
    window.scrollTo({ top: 0 });
  }
}

const atStart = computed(() => (mode.value === 'sentence' ? pos.value === 0 : pageIdx.value === 0));
const atEnd = computed(() => (mode.value === 'sentence'
  ? pos.value >= sentences.value.length - 1
  : pageIdx.value >= pages.value.length - 1));

function toggleMode() {
  if (mode.value === 'loop') return;
  stopAudio(); // before switching, so a stopped page lands you on the sentence you were hearing
  mode.value = mode.value === 'sentence' ? 'page' : 'sentence';
}

watch(mode, (m) => {
  if (m !== 'loop') localStorage.setItem('mode', m);
  selected.value = null;
  showTranslation.value = false;
  audioError.value = '';
  if (m === 'sentence') { load(current.value); load(sentences.value[pos.value + 1]); }
});

watch(pos, (p, old) => {
  localStorage.setItem(posKey, String(p));
  if (mode.value === 'sentence') {
    showTranslation.value = false;
    stopAudio();
    audioError.value = '';
    selected.value = null;
    load(sentences.value[p]);
    load(sentences.value[p + 1]); // prefetch
    if (listened && !mediaReady.value && props.language.tts) ensure(sentences.value[p + 1], 'audio');
  } else if (pageOf.value[p] !== pageOf.value[old]) {
    showTranslation.value = false;
    selected.value = null;
    audioError.value = '';
    if (mode.value === 'loop') step.value = 1; // a new chunk starts the loop again
  }
});

watch(showTranslation, (on) => { if (on && paged.value) loadPage(); });

// --- Collections: reaching the end marks the lesson done, and offers the next one ---
const collection = computed(() => text.value?.collection ?? null);
watch(() => sentences.value.length && atEnd.value, (end) => {
  if (!end || !collection.value || text.value.done) return;
  text.value.done = true;
  api.done(props.textId).catch(() => { text.value.done = false; });
});

// --- 5-step loop (inspired by bimodal input + the noticing hypothesis) ---
// 1 listen-read for the gist · 2 decode with the translation · 3 notice the glue (Gemini notes)
// · 4 re-listen while reading · 5 blind listen. Guided, not enforced: any step can be jumped to.
const STEPS = [
  { name: 'Gist', help: 'Play the chunk and read along to the end. Don\'t stop, look anything up or check the translation.' },
  { name: 'Decode', help: 'No audio. Read slowly with the translation and word glosses until you understand every sentence.' },
  { name: 'Notice', help: 'For each sentence, take a few seconds to see how the idea is expressed. Pay attention to the highlighted words and the pattern below.' },
  { name: 'Re-listen', help: 'Play the chunk again while reading, without the translation. Match the sounds to the meanings you just unlocked.' },
  { name: 'Blind', help: 'The text is hidden. Just listen, now or tomorrow.' },
];
const blindShowText = ref(false);
const lookupsOn = computed(() => mode.value !== 'loop' || step.value === 2 || step.value === 3);
const textHidden = computed(() => mode.value === 'loop' && step.value === 5 && !blindShowText.value);

function setStep(n) {
  if (n < 1 || n > 5) return;
  stopAudio();
  step.value = n;
}
function nextStep() {
  if (step.value < 5) setStep(step.value + 1);
  else if (!atEnd.value) go(1); // the next chunk starts at step 1
}

function enterLoop() {
  if (!canListen.value) return;
  stopAudio();
  step.value = 1;
  mode.value = 'loop';
}
function exitLoop() {
  stopAudio();
  localStorage.removeItem(loopKey);
  mode.value = 'page';
}
// Keeps your place: the new chunk is the one containing the current sentence, from step 1.
function setLoopSize(size) {
  if (size === loopSize.value) return;
  stopAudio();
  localStorage.setItem('loopSize', size);
  loopSize.value = size;
  step.value = 1;
}

// Step 3 notes: one Gemini call per chunk, made the first time you reach step 3, cached on the server.
const notes = ref({}); // `${size}:${chunk index}` -> { points }
const notesKey = computed(() => `${loopSize.value}:${pageIdx.value}`);
const notesLoading = ref(false);
const notesError = ref('');
async function loadNotes() {
  const k = notesKey.value;
  const [size, idx] = [loopSize.value, pageIdx.value];
  if (notes.value[k] || notesLoading.value) return;
  notesLoading.value = true;
  notesError.value = '';
  try {
    notes.value = { ...notes.value, [k]: (await api.chunkNotes(props.textId, size, idx)).notes };
  } catch (e) {
    notesError.value = e.message;
  } finally {
    notesLoading.value = false;
  }
}
const chunkNotes = computed(() => notes.value[notesKey.value] ?? null);
// Step 3 highlights each point's quote where it appears in the chunk: `${sentenceId}:${tokenIndex}`.
const notedSpans = computed(() => {
  const out = new Set();
  const words = (str) => str.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((w) => wordKey(w, lang));
  for (const pt of chunkNotes.value?.points ?? []) {
    const q = words(pt.quote);
    if (!q.length) continue;
    for (const i of pageSentences.value) {
      const s = sentences.value[i];
      const ws = s.tokens.map((t, k) => [t, k]).filter(([t]) => t.w);
      for (let a = 0; a + q.length <= ws.length; a++) {
        if (q.every((w, j) => wordKey(ws[a + j][0].t, lang) === w)) q.forEach((_, j) => out.add(`${s.id}:${ws[a + j][1]}`));
      }
    }
  }
  return out;
});
const isNoted = (s, i) => mode.value === 'loop' && step.value === 3 && notedSpans.value.has(`${s.id}:${i}`);

// Defined after the pos/mode watchers so it runs after them in the same tick.
watch([mode, step, pageIdx, loopSize], () => {
  if (mode.value !== 'loop') return;
  localStorage.setItem(loopKey, String(step.value));
  selected.value = null;
  blindShowText.value = false;
  showTranslation.value = step.value === 2 || step.value === 3;
  if (step.value === 3) loadNotes();
});

// Clicking anywhere that isn't a word (or its popup) unpins the popup.
function onDocClick(e) {
  if (!e.target.closest('.word')) selected.value = null;
}

function onKey(e) {
  if (e.target.closest('input, textarea, select')) return;
  if (mode.value === 'loop') {
    if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); nextStep(); }
    else if (e.key === 'ArrowLeft') setStep(step.value - 1);
    else if (e.key === 'p' || e.key === 'P') togglePlay();
    else if (e.key === 't' || e.key === 'T') showTranslation.value = !showTranslation.value;
    else if (e.key === 'l' || e.key === 'L') exitLoop();
    else if (e.key >= '1' && e.key <= '5') setStep(Number(e.key));
    else if (e.key === 'Escape') selected.value = null;
    return;
  }
  if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); go(1); }
  else if (e.key === 'ArrowLeft') go(-1);
  else if (e.key === 't' || e.key === 'T') showTranslation.value = !showTranslation.value;
  else if (e.key === 'p' || e.key === 'P') togglePlay();
  else if (e.key === 'z' || e.key === 'Z') toggleMode();
  else if (e.key === 'l' || e.key === 'L') enterLoop();
  else if (e.key === 'Escape') selected.value = null;
}

onMounted(async () => {
  text.value = await api.getText(props.textId);
  seen.value = new Set(text.value.seen);
  marks.value = marksFrom(text.value);
  const saved = Number(localStorage.getItem(posKey) ?? 0);
  pos.value = Math.min(saved, Math.max(sentences.value.length - 1, 0));
  if (savedStep) { await nextTick(); step.value = savedStep; } // the pos watcher has just reset it to 1
  if (mode.value === 'sentence') { load(current.value); load(sentences.value[pos.value + 1]); }
  window.addEventListener('keydown', onKey);
  document.addEventListener('click', onDocClick);
  // Opening a lesson downloads/transcribes it if needed, and gets the next one in its collection ready.
  if (collection.value || PREPARING.includes(text.value.media?.status)) {
    api.prepare(props.textId).catch((e) => { audioError.value = e.message; });
  }
  if (PREPARING.includes(text.value.media?.status)) refreshMedia();
  if (text.value.audioJob?.running) pollAudioJob();
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  document.removeEventListener('click', onDocClick);
  clearTimeout(pollTimer);
  clearTimeout(audioJobTimer);
  stopAudio();
});
</script>

<template>
  <div v-if="text" class="reader">
    <header class="reader-head">
      <a href="#" @click.prevent="emit('close', collection?.id)">← {{ collection ? collection.title : 'Library' }}</a>
      <span class="muted">
        <template v-if="collection">Lesson {{ collection.position }} / {{ collection.count }} · </template>{{ text.title }}
      </span>
      <span v-if="knownStats" class="muted" :title="knownStats.title">{{ knownStats.text }}</span>
      <span class="muted">
        <template v-if="mode === 'sentence'">{{ pos + 1 }} / {{ sentences.length }}</template>
        <template v-else-if="mode === 'loop'">{{ loopSize === 'beginner' ? 'Sentence' : 'Chunk' }} {{ pageIdx + 1 }} / {{ pages.length }}</template>
        <template v-else>Page {{ pageIdx + 1 }} / {{ pages.length }}</template>
      </span>
    </header>
    <div class="progress">
      <div :style="{ width: (mode === 'sentence' ? (pos + 1) / sentences.length : (pageIdx + 1) / pages.length) * 100 + '%' }" />
    </div>

    <div class="view-switch">
      <template v-if="mode === 'loop'">
        <span class="loop-size">
          <button v-for="[k, words] in LOOP_SIZES" :key="k" class="link" :class="{ current: loopSize === k }"
            :title="`${words} per cycle`" @click="setLoopSize(k)">{{ k }}</button>
        </span>
        · <button class="link" @click="exitLoop">Exit loop (L)</button>
      </template>
      <template v-else>
        <button class="link" @click="toggleMode">
          {{ mode === 'sentence' ? 'Page view' : 'Sentence view' }} (Z)
        </button>
        ·
        <button class="link" :disabled="!canListen" @click="enterLoop"
          :title="canListen ? 'Listen, decode, notice, re-listen, blind-listen, a chunk at a time'
            : `Needs a recording: there's no AI voice for ${language.name}`">5-step loop (L)</button>
      </template>
    </div>

    <div v-if="mode === 'loop'" class="loop">
      <ol class="loop-steps">
        <li v-for="(st, k) in STEPS" :key="k" :class="{ current: step === k + 1, done: step > k + 1 }">
          <button class="link" :title="`Key ${k + 1}`" @click="setStep(k + 1)">{{ k + 1 }} {{ st.name }}</button>
        </li>
      </ol>
      <p class="loop-help muted">{{ STEPS[step - 1].help }}</p>
    </div>

    <p v-if="transcribing" class="empty muted">
      <template v-if="['remote', 'downloading'].includes(text.media.status)">
        Downloading from YouTube…
        <template v-if="text.media.progress != null">{{ Math.round(text.media.progress * 100) }}%</template>
      </template>
      <template v-else>
        Transcribing… long recordings can take a few minutes.
        You can leave this page; it carries on in the background.
      </template>
    </p>
    <p v-else-if="!sentences.length && text.media?.status === 'error'" class="empty error">
      Couldn't transcribe this: {{ text.media.error }} <button class="link" @click="realign">retry</button>
    </p>

    <!-- Sentence mode: one sentence, large -->
    <template v-if="mode === 'sentence'">
      <p v-if="current" class="sentence" :class="{ glossed: showTranslation }">
        <Sentence
          :key="current.id"
          :s="current"
          :glossed="showTranslation"
          :selected="selectedIn(current)"
          :words-loading="isLoadingFor(current, 'words')"
          :words-error="errorOf(current, 'words')"
          :is-seen="isSeen"
          :mark-of="markOf"
          @mark="(i, m) => setMark(current, i, m)"
          @listen="(i) => listenWord(current, i)"
          @word-click="(tok, i) => clickWord(current, tok, i)"
          @retry-words="ensure(current, 'words')"
          @seen="(tok, v) => setSeen(tok, v)"
        />
      </p>
    </template>

    <!-- Page and loop mode: whole paragraphs; the sentence being spoken is highlighted -->
    <p v-else-if="textHidden" class="blind muted">
      Text hidden. Just listen. <button class="link" @click="blindShowText = true">Show text</button>
    </p>
    <div v-else class="page" :class="{ glossed: showTranslation }">
      <div v-for="(para, k) in pages[pageIdx]" :key="k" class="para-block">
        <p class="para">
          <template v-for="i in para" :key="sentences[i].id">
            <span class="sent" :class="{ speaking: playingIdx === i }"><Sentence
                :s="sentences[i]"
                :glossed="showTranslation"
                :selected="selectedIn(sentences[i])"
                :words-loading="isLoadingFor(sentences[i], 'words')"
                :words-error="errorOf(sentences[i], 'words')"
                :is-seen="isSeen"
                :is-noted="isNoted"
                :mark-of="markOf"
                @mark="(j, m) => setMark(sentences[i], j, m)"
                @listen="(j) => listenWord(sentences[i], j)"
                :lookups="lookupsOn"
                @word-hover="glossPara(para)"
                @word-click="(tok, j) => clickWord(sentences[i], tok, j)"
                @retry-words="ensure(sentences[i], 'words')"
                @seen="(tok, v) => setSeen(tok, v)"
              /></span>{{ ' ' }}
          </template>
        </p>
        <p v-if="showTranslation" class="para-translation">
          {{ paraTranslation(para) }}
          <span v-if="paraError(para)" class="error">{{ paraError(para) }}
            <button class="link" @click="loadPage">retry</button></span>
        </p>
      </div>
    </div>

    <div v-if="mode === 'loop' && step === 3" class="notes">
      <p v-if="notesLoading" class="muted">Finding what's worth noticing…</p>
      <p v-else-if="notesError" class="error">{{ notesError }} <button class="link" @click="loadNotes">retry</button></p>
      <template v-else-if="chunkNotes">
        <h2>Notice</h2>
        <div v-for="pt in chunkNotes.points" :key="pt.title" class="notes-point">
          <p class="notes-title"><span class="notes-kind">{{ pt.kind }}</span> <strong>{{ pt.title }}</strong></p>
          <p class="notes-quote">“{{ pt.quote }}”</p>
          <p v-if="pt.breakdown" class="notes-pattern"><span class="muted">{{ pt.focus }}</span> {{ pt.breakdown }}</p>
          <p>{{ pt.explanation }}</p>
          <p class="notes-pattern"><span class="muted">Pattern</span> {{ pt.pattern }}</p>
          <p class="notes-example"><span class="muted">Try</span> {{ pt.example }}
            <span class="muted">· {{ pt.exampleTranslation }}</span></p>
        </div>
        <p v-if="!chunkNotes.points.length" class="muted">Nothing stands out in this {{ loopSize === 'beginner' ? 'sentence' : 'chunk' }}.</p>
      </template>
    </div>

    <div class="audio">
      <button v-if="canListen" :class="{ big: mode === 'loop' }" @click="togglePlay">
        {{ playing ? (generating ? '… Generating' : '■ Stop')
          : mode === 'loop' ? (loopSize === 'beginner' ? '▶ Play sentence' : '▶ Play chunk') : mode === 'page' ? '▶ Listen to page' : '▶ Listen' }} (P)
      </button>
      <label v-if="canListen" class="muted">Speed
        <select v-model.number="rate">
          <option v-for="sp in SPEEDS" :key="sp" :value="sp">{{ sp }}×</option>
        </select>
      </label>
      <span class="media">
        <span v-if="uploading" class="muted">Uploading…</span>
        <span v-else-if="['downloading', 'pending'].includes(text.media?.status)" class="muted">Downloading…</span>
        <span v-else-if="text.media?.status === 'aligning'" class="muted">
          {{ sentences.length ? 'Aligning audio…' : 'Transcribing…' }}
          <template v-if="text.media.progress != null">{{ Math.round(text.media.progress * 100) }}%</template>
        </span>
        <span v-else-if="text.media?.status === 'error'" class="error">
          {{ text.media.error }} <button class="link" @click="realign">retry</button>
        </span>
        <span v-else-if="mediaReady" class="muted">Your {{ text.media.kind }}</span>
        <span v-else-if="language.tts" class="muted">AI voice</span>
        <span v-else class="muted">No AI voice for {{ language.name }}</span>
        <template v-if="!mediaReady && sentences.length && language.tts">
          <span v-if="audioJob?.running" class="muted">· generating {{ audioJob.done }} / {{ audioJob.total }}…</span>
          <span v-else-if="audioJob?.error" class="error">· stopped: {{ audioJob.error }}
            <button class="link" @click="generateAll">retry</button></span>
          <button v-else-if="missingAudio.length" class="link" @click="generateAll"
            :title="`About ${missingChars.toLocaleString()} characters of ElevenLabs credits`">
            generate whole lesson
          </button>
          <span v-else class="muted">· all audio ready</span>
        </template>
        <button v-if="!uploading && !PREPARING.includes(text.media?.status)" class="link" @click="fileInput.click()">
          {{ text.media?.url ? 'replace' : 'add audio/video' }}
        </button>
        <input ref="fileInput" type="file" accept="audio/*,video/*" hidden @change="onFile" />
      </span>
      <span v-if="audioError || errorOf(current, 'audio')" class="error">{{ audioError || errorOf(current, 'audio') }}</span>
    </div>

    <div class="translation-area">
      <button class="link" @click="showTranslation = !showTranslation">
        {{ showTranslation ? 'Hide' : 'Show' }} translation (T)
      </button>
      <p v-if="showTranslation && mode === 'sentence'" class="translation">
        <template v-if="current.translation">{{ current.translation }}</template>
        <span v-else-if="isLoadingFor(current, 'translation')" class="muted">Translating…</span>
        <span v-else class="error">{{ errorOf(current, 'translation') }}
          <button class="link" @click="ensure(current, 'translation')">retry</button></span>
      </p>
    </div>

    <nav v-if="mode === 'loop'" class="nav">
      <button :disabled="step === 1" @click="setStep(step - 1)">← Back</button>
      <button v-if="step === 5 && atEnd && collection?.nextId" @click="emit('open', collection.nextId)">Next lesson →</button>
      <button v-else :disabled="step === 5 && atEnd" @click="nextStep">{{ step < 5 ? 'Next step' : loopSize === 'beginner' ? 'Next sentence' : 'Next chunk' }} →</button>
    </nav>
    <nav v-else class="nav">
      <button :disabled="atStart" @click="go(-1)">← {{ mode === 'page' ? 'Prev page' : 'Prev' }}</button>
      <button v-if="atEnd && collection?.nextId" @click="emit('open', collection.nextId)">Next lesson →</button>
      <button v-else :disabled="atEnd" @click="go(1)">{{ mode === 'page' ? 'Next page' : 'Next' }} →</button>
    </nav>
  </div>
</template>
