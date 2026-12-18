<script setup>
// One sentence's words: seen/unseen underlines, optional interlinear glosses, hover/pinned popup.
// Used by both sentence mode and page mode; the parent supplies the wrapping element.
import { ref, computed } from 'vue';
import WordPopup from './WordPopup.vue';

const props = defineProps({
  s: { type: Object, required: true },
  glossed: Boolean,
  selected: { type: Number, default: null }, // token index pinned by click, or null
  wordsLoading: Boolean,
  wordsError: String,
  isSeen: { type: Function, required: true },
  isNoted: { type: Function, default: () => false }, // (s, tokenIndex): loop mode step 3, part of a note's quote
  markOf: { type: Function, default: () => null }, // (s, tokenIndex) -> 'familiar' | 'known' | 'ignored' | null (by lemma)
  lookups: { type: Boolean, default: true }, // false: no pop-ups or clicks (loop mode's listening steps)
});
const emit = defineEmits(['word-click', 'word-hover', 'retry-words', 'seen', 'mark', 'listen']);

const hovered = ref(null);
const active = computed(() => hovered.value ?? props.selected);

function enter(i) {
  if (!props.lookups) return;
  hovered.value = i;
  emit('word-hover');
}
</script>

<template>
  <template v-for="(tok, i) in s.tokens" :key="i">
    <span
      v-if="tok.w"
      class="word"
      :class="[markOf(s, i), { selected: selected === i, seen: isSeen(tok), unseen: !isSeen(tok), noted: isNoted(s, i), quiet: !lookups }]"
      @mouseenter="enter(i)"
      @mouseleave="hovered = null"
      @click="lookups && emit('word-click', tok, i)"
    ><span class="word-text">{{ tok.t }}</span><span
        v-if="glossed"
        class="word-gloss"
      >{{ s.words?.[i]?.gloss ?? ' ' }}</span><WordPopup
        v-if="lookups && active === i"
        :info="s.words?.[i]"
        :loading="wordsLoading"
        :error="wordsError"
        :seen="isSeen(tok)"
        :mark="markOf(s, i)"
        @retry="emit('retry-words')"
        @seen="(v) => emit('seen', tok, v)"
        @mark="(m) => emit('mark', i, m)"
        @listen="emit('listen', i)"
        @click.stop
      /></span>
    <template v-else>{{ tok.t }}</template>
  </template>
</template>
