<script setup>
import Flag from './Flag.vue';
defineProps({ languages: { type: Array, required: true } });
const emit = defineEmits(['pick']);
</script>

<template>
  <h1>Pipelang</h1>
  <section>
    <h2>Choose a language</h2>
    <ul class="texts languages">
      <li v-for="l in languages" :key="l.code">
        <a href="#" @click.prevent="emit('pick', l.code)"><Flag :code="l.code" />{{ l.name }}</a>
        <span class="muted">{{ l.native }}</span>
        <span class="muted">{{ l.texts }} text{{ l.texts === 1 ? '' : 's' }}</span>
        <span class="muted" title="Words you've clicked (each form counts) · words you've marked known (by dictionary form)">
          {{ l.seen }} seen · {{ l.known }} known
        </span>
      </li>
    </ul>
  </section>
</template>
