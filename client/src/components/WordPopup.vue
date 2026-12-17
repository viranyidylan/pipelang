<script setup>
defineProps({ info: Object, loading: Boolean, error: String, seen: Boolean, known: Boolean });
defineEmits(['retry', 'unsee', 'know', 'unknow', 'listen']);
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
      <template v-if="known">Known ✓ · <button class="link" @click="$emit('unknow')">not known</button></template>
      <button v-else class="link" @click="$emit('know')">mark as known</button>
      <template v-if="seen"> · seen · <button class="link" @click="$emit('unsee')">mark unseen</button></template>
    </span>
  </span>
</template>
