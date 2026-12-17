<script setup>
import { ref, computed, watchEffect, onMounted } from 'vue';
import { api } from './api.js';
import Languages from './components/Languages.vue';
import Library from './components/Library.vue';
import Reader from './components/Reader.vue';
import Collection from './components/Collection.vue';

const languages = ref(null); // [{ code, name, native, tts, texts }], null while loading
const loadError = ref('');
const langCode = ref(localStorage.getItem('lang'));
const openTextId = ref(null);
const openCollectionId = ref(null); // Library -> Collection -> Reader; closing the Reader goes back one level

// Light or dark (soft indigo). Applied to <html> so the CSS variables switch everywhere.
const theme = ref(localStorage.getItem('theme') === 'dark' ? 'dark' : 'light');
watchEffect(() => {
  document.documentElement.dataset.theme = theme.value;
  localStorage.setItem('theme', theme.value);
});
const language = computed(() => languages.value?.find((l) => l.code === langCode.value) ?? null);

async function loadLanguages() {
  loadError.value = '';
  try {
    languages.value = await api.languages();
  } catch (e) {
    loadError.value = e.message;
  }
}

function pick(code) {
  langCode.value = code;
  openCollectionId.value = null;
  if (code) localStorage.setItem('lang', code);
  else { localStorage.removeItem('lang'); loadLanguages(); } // refresh the text counts
}

onMounted(loadLanguages);
</script>

<template>
  <button class="link theme-toggle" @click="theme = theme === 'dark' ? 'light' : 'dark'">
    {{ theme === 'dark' ? '☀ Light' : '☾ Dark' }}
  </button>
  <main>
    <p v-if="loadError" class="error">{{ loadError }} <button class="link" @click="loadLanguages">retry</button></p>
    <template v-else-if="languages">
      <Reader v-if="language && openTextId" :key="openTextId" :text-id="openTextId" :language="language"
        @close="(cid) => { openTextId = null; if (cid) openCollectionId = cid; }" @open="openTextId = $event" />
      <Collection v-else-if="language && openCollectionId" :collection-id="openCollectionId"
        @open="openTextId = $event" @close="openCollectionId = null" />
      <Library v-else-if="language" :language="language" @open="openTextId = $event"
        @open-collection="openCollectionId = $event" @languages="pick(null)" />
      <Languages v-else :languages="languages" @pick="pick" />
    </template>
  </main>
</template>
