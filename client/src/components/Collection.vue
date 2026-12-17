<script setup>
// One collection: its lessons in order, with status and progress. Lessons are downloaded and
// transcribed only when opened (the Reader calls prepare), so most show "not downloaded" at first.
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import { api } from '../api.js';
import { knownSummary } from '../words.js';

const props = defineProps({ collectionId: { type: Number, required: true } });
const emit = defineEmits(['open', 'close']);

const c = ref(null);
const error = ref('');
let timer = null;

const BUSY = ['downloading', 'aligning'];
async function load() {
  clearTimeout(timer);
  try {
    c.value = await api.collection(props.collectionId);
    error.value = '';
  } catch (e) {
    error.value = e.message;
  }
  // Keep the statuses fresh while something is downloading or transcribing (e.g. the next lesson).
  if (c.value?.lessons.some((l) => BUSY.includes(l.media_status))) timer = setTimeout(load, 2000);
}

const done = computed(() => c.value?.lessons.filter((l) => l.done_at).length ?? 0);
const next = computed(() => c.value?.lessons.find((l) => !l.done_at) ?? null);
const KIND = { playlist: 'YouTube playlist', parts: 'Split into parts', own: 'Your collection' };

function status(l) {
  if (l.done_at) return { text: 'done', cls: 'seen-text' };
  switch (l.media_status) {
    case 'remote': return { text: 'not downloaded', cls: 'muted' };
    case 'downloading': return { text: `downloading${l.media_progress != null ? ` ${Math.round(l.media_progress * 100)}%` : '…'}`, cls: 'muted' };
    case 'pending': return { text: 'not transcribed', cls: 'muted' };
    case 'aligning': return { text: 'transcribing…', cls: 'muted' };
    case 'error': return { text: 'failed', cls: 'error' };
    default: return { text: knownSummary(l)?.text ?? `${l.sentence_count} sentences`, cls: 'muted' };
  }
}
const mins = (s) => (s ? `${Math.round(s / 60)} min` : '');

async function move(k, delta) {
  const ids = c.value.lessons.map((l) => l.id);
  const j = k + delta;
  if (j < 0 || j >= ids.length) return;
  [ids[k], ids[j]] = [ids[j], ids[k]];
  await api.orderCollection(c.value.id, ids);
  load();
}

async function removeFromCollection(l) {
  await api.moveText(l.id, null);
  load();
}

async function remove() {
  const n = c.value.lessons.length;
  if (!confirm(`Delete "${c.value.title}" and its ${n} lesson${n === 1 ? '' : 's'}?`)) return;
  await api.deleteCollection(c.value.id);
  emit('close');
}

onMounted(load);
onBeforeUnmount(() => clearTimeout(timer));
</script>

<template>
  <header class="reader-head">
    <a href="#" @click.prevent="emit('close')">← Library</a>
  </header>
  <p v-if="error" class="error">{{ error }} <button class="link" @click="load">retry</button></p>
  <template v-else-if="c">
    <h1>{{ c.title }}</h1>
    <p class="muted">
      {{ KIND[c.kind] }} · {{ done }} / {{ c.lessons.length }} done
      <template v-if="knownSummary(c.stats)"> · <span :title="knownSummary(c.stats).title">{{ knownSummary(c.stats).text }}</span></template>
      <template v-if="next"> · <a href="#" @click.prevent="emit('open', next.id)">continue: {{ next.title }}</a></template>
    </p>
    <ol class="texts lessons">
      <li v-for="(l, k) in c.lessons" :key="l.id" :class="{ done: l.done_at }">
        <span class="lesson-n muted">{{ k + 1 }}</span>
        <a href="#" @click.prevent="emit('open', l.id)">{{ l.title }}</a>
        <span class="muted">{{ mins(l.duration) }}</span>
        <span :class="status(l).cls" :title="l.media_error || ''">{{ status(l).text }}</span>
        <span class="lesson-tools">
          <button class="link" :disabled="k === 0" title="Move up" @click="move(k, -1)">↑</button>
          <button class="link" :disabled="k === c.lessons.length - 1" title="Move down" @click="move(k, 1)">↓</button>
          <button v-if="c.kind === 'own'" class="link" title="Take out of this collection" @click="removeFromCollection(l)">×</button>
        </span>
      </li>
    </ol>
    <p v-if="!c.lessons.length" class="muted">
      No lessons yet. In the library, use "move to…" on a text to add it here.
    </p>
    <p><button class="link" @click="remove">delete collection</button></p>
  </template>
</template>
