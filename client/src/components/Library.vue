<script setup>
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import { api } from '../api.js';
import Flag from './Flag.vue';
import { knownSummary } from '../words.js';

const props = defineProps({ language: { type: Object, required: true } });
const emit = defineEmits(['open', 'open-collection', 'languages']);
const texts = ref(null); // standalone texts; null while loading
const collections = ref([]);
const loadError = ref('');
const title = ref('');
const body = ref('');
const error = ref('');
const media = ref(null);
const busy = ref(false);
// With no AI voice for this language, a lesson needs a recording: alone, or with its text.
const canAdd = computed(() => (props.language.tts ? body.value.trim() || media.value : media.value) && !busy.value);

async function load() {
  loadError.value = '';
  try {
    ({ texts: texts.value, collections: collections.value } = await api.listTexts(props.language.code));
  } catch (e) {
    loadError.value = e.message;
  }
}

async function add() {
  error.value = '';
  busy.value = true;
  try {
    let id;
    if (body.value.trim()) {
      ({ id } = await api.createText(props.language.code, title.value, body.value));
      if (media.value) await api.uploadMedia(id, media.value);
    } else {
      // Audio only: the server transcribes it and the transcript becomes the text.
      // A long recording (over ~35 min) comes back as a collection of parts instead.
      const r = await api.createFromMedia(props.language.code, title.value || media.value.name.replace(/\.[^.]+$/, ''), media.value);
      if (r.collectionId) {
        title.value = '';
        media.value = null;
        return emit('open-collection', r.collectionId);
      }
      id = r.id;
    }
    title.value = '';
    body.value = '';
    media.value = null;
    emit('open', id);
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}

async function remove(t) {
  if (!confirm(`Delete "${t.title}"?`)) return;
  await api.deleteText(t.id);
  localStorage.removeItem(`pos:${t.id}`);
  load();
}

// --- YouTube: a video, a playlist (a collection) or a long video (split into parts) ---
const ytUrl = ref('');
const ytJob = ref(null);
const ytError = ref('');
let ytTimer = null;
const YT_STATUS = { starting: 'Starting import…', info: 'Reading the link…', downloading: 'Downloading', splitting: 'Splitting into parts…' };

async function importYoutube() {
  ytError.value = '';
  ytJob.value = { status: 'starting' };
  try {
    const { importId } = await api.importYoutube(props.language.code, ytUrl.value.trim());
    ytJob.value = { status: 'info' };
    pollImport(importId);
  } catch (e) {
    ytError.value = e.message;
    ytJob.value = null;
  }
}

async function pollImport(importId) {
  clearTimeout(ytTimer);
  try {
    const job = await api.importStatus(importId);
    ytJob.value = job;
    if (job.status === 'error') { ytError.value = job.error; ytJob.value = null; return; }
    if (job.status !== 'done') { ytTimer = setTimeout(() => pollImport(importId), 1000); return; }
    ytUrl.value = '';
    ytJob.value = null;
    if (job.collectionId) emit('open-collection', job.collectionId);
    else emit('open', job.textId);
  } catch (e) {
    ytError.value = e.message;
    ytJob.value = null;
  }
}

// --- Collections ---
async function newCollection() {
  const name = prompt('Name of the new collection:');
  if (!name?.trim()) return;
  try {
    await api.createCollection(props.language.code, name.trim());
    load();
  } catch (e) {
    loadError.value = e.message;
  }
}

async function moveTo(t, e) {
  const cid = Number(e.target.value);
  e.target.value = '';
  if (!cid) return;
  await api.moveText(t.id, cid);
  load();
}

onMounted(load);
onBeforeUnmount(() => clearTimeout(ytTimer));
</script>

<template>
  <header class="reader-head">
    <a href="#" @click.prevent="emit('languages')">← Languages</a>
  </header>
  <h1><Flag :code="language.code" />{{ language.name }}</h1>

  <section>
    <h2>Add a text</h2>
    <input v-model="title" placeholder="Title" />
    <textarea v-model="body" rows="8" :placeholder="`Paste ${language.name} text here… or leave this empty and attach audio/video to get its transcript`" />
    <label class="file muted">
      <template v-if="language.tts">
        Audio or video (optional with text, so you hear the real recording instead of an AI voice;
        on its own, it's transcribed into the text)
      </template>
      <template v-else>
        Audio or video (required: there's no AI voice for {{ language.name }} yet;
        with text, it's aligned to it, and on its own, it's transcribed into the text)
      </template>
      <input type="file" accept="audio/*,video/*" @change="media = $event.target.files[0] || null" />
    </label>
    <button :disabled="!canAdd" @click="add">
      {{ busy ? 'Uploading…' : body.trim() || !media ? 'Add and read' : 'Transcribe and read' }}
    </button>
    <p v-if="error" class="error">{{ error }}</p>
  </section>

  <section>
    <h2>From YouTube</h2>
    <form class="yt" @submit.prevent="importYoutube">
      <input v-model="ytUrl" placeholder="A YouTube video or playlist link" :disabled="Boolean(ytJob)" />
      <button :disabled="!ytUrl.trim() || Boolean(ytJob)">{{ ytJob ? 'Importing…' : 'Import' }}</button>
    </form>
    <p v-if="ytJob" class="muted" role="status" aria-live="polite">
      <template v-if="ytJob.status !== 'starting'">
        <strong>Import started — it’s running in the background.</strong><br />
      </template>
      {{ YT_STATUS[ytJob.status] ?? 'Importing…' }}
      <template v-if="ytJob.status === 'downloading' && ytJob.progress != null">{{ Math.round(ytJob.progress * 100) }}%</template>
      <template v-if="ytJob.status !== 'starting'"><br />This page will open your lesson when it’s ready.</template>
    </p>
    <p v-else-if="ytError" class="error">{{ ytError }}</p>
    <p v-else class="file muted">
      Uses the video's own {{ language.name }} subtitles as the transcript when it has them (free),
      otherwise transcribes it. A playlist becomes a collection; a video over ~35 minutes is split into parts.
      Lessons are downloaded and transcribed only when you open them.
    </p>
  </section>

  <p v-if="loadError" class="error">{{ loadError }} <button class="link" @click="load">retry</button></p>
  <p v-else-if="!texts" class="muted">Loading your texts…</p>
  <section v-if="texts">
    <h2>Collections <button class="link" @click="newCollection">+ new</button></h2>
    <ul v-if="collections.length" class="texts">
      <li v-for="c in collections" :key="c.id">
        <a href="#" @click.prevent="emit('open-collection', c.id)">{{ c.title }}</a>
        <span class="muted">{{ c.done }} / {{ c.count }} done</span>
        <span v-if="knownSummary(c)" class="muted" :title="knownSummary(c).title">{{ knownSummary(c).text }}</span>
        <a v-if="c.next_id" href="#" class="muted" @click.prevent="emit('open', c.next_id)">continue →</a>
      </li>
    </ul>
    <p v-else class="muted">None yet: import a playlist, or make your own with "+ new".</p>
  </section>
  <section v-if="texts?.length">
    <h2>Your texts</h2>
    <ul class="texts">
      <li v-for="t in texts" :key="t.id">
        <a href="#" @click.prevent="emit('open', t.id)">{{ t.title }}</a>
        <span v-if="!t.sentence_count && ['remote', 'downloading', 'pending'].includes(t.media_status)" class="muted">not opened yet</span>
        <span v-else-if="!t.sentence_count && t.media_status === 'aligning'" class="muted">transcribing…</span>
        <span v-else-if="!t.sentence_count && t.media_status === 'error'" class="error">transcription failed</span>
        <span v-else class="muted" :title="knownSummary(t)?.title">{{ knownSummary(t)?.text ?? `${t.sentence_count} sentences` }}</span>
        <select v-if="collections.length" class="move" @change="moveTo(t, $event)">
          <option value="">move to…</option>
          <option v-for="c in collections" :key="c.id" :value="c.id">{{ c.title }}</option>
        </select>
        <button class="link" @click="remove(t)">delete</button>
      </li>
    </ul>
  </section>
</template>
