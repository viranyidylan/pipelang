<script setup>
import { computed } from 'vue';

// seen: this exact form has been clicked. mark: the lemma's hand-set mark, 'familiar' | 'known' | 'ignored' or null.
// Emits 'mark' with the new mark (null clears it) and 'seen' with true/false.
const props = defineProps({ info: Object, loading: Boolean, error: String, seen: Boolean, mark: String });
const emit = defineEmits(['retry', 'seen', 'mark', 'listen']);

// The progression a word moves along, left to right. Each step's bar is the underline it gives the word.
// A word you haven't clicked (only hovered) is on none of them yet.
const LEVELS = [
  { key: 'seen', title: 'Seen: clicked (this exact form)' },
  { key: 'familiar', title: 'Familiar: getting to know it (every form; a highlight only)' },
  { key: 'known', title: 'Known: counts towards % known (every form)' },
];
const ignored = computed(() => props.mark === 'ignored');
const level = computed(() => (ignored.value ? -1 : props.mark === 'known' ? 2 : props.mark === 'familiar' ? 1 : props.seen ? 0 : -1));

// Choosing a step also takes the word off the ignore list. Going back to seen clears the mark.
function setLevel(key) {
  if (key !== 'seen') return emit('mark', key);
  emit('mark', null);
  if (!props.seen) emit('seen', true);
}
</script>

<template>
  <span class="popup" role="tooltip">
    <button class="link popup-listen" title="Listen to this word" @click="$emit('listen')">🔊</button>
    <template v-if="info">
      <strong class="popup-lemma">{{ info.lemma }}</strong>
      <span class="popup-gloss">{{ info.gloss }}</span>
      <span v-if="info.hint" class="popup-hint">{{ info.hint }}</span>
      <span v-if="info.note" class="popup-note">{{ info.note }}</span>
    </template>
    <span v-else-if="loading" class="popup-note">Looking up words…</span>
    <span v-else-if="error" class="popup-note">{{ error }}
      <button class="link" @click="$emit('retry')">retry</button></span>
    <span v-else class="popup-note">No details for this word.</span>
    <span class="popup-status">
      <span class="levels" :class="{ off: ignored }">
        <button v-for="(lv, k) in LEVELS" :key="lv.key" class="level" :class="[lv.key, { current: k === level, reached: k <= level }]"
          :title="lv.title" @click="setLevel(lv.key)">{{ lv.key }}</button>
      </span>
      <button class="level-ignore" :class="{ on: ignored }"
        :title="ignored ? 'Ignored: left out of every count. Click to stop ignoring' : 'Ignore: names, numbers, loanwords. Left out of every count'"
        @click="$emit('mark', ignored ? null : 'ignored')">⊘</button>
    </span>
  </span>
</template>
