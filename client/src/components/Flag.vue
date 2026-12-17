<script setup>
// Inline SVG flags: emoji flags don't render on Windows (they show as letters).
// Xhosa gets the South African flag.
defineProps({ code: { type: String, required: true } });
</script>

<template>
  <svg v-if="code === 'hu'" class="flag" viewBox="0 0 6 4" aria-hidden="true">
    <rect width="6" height="4" fill="#477050" />
    <rect width="6" height="2.667" fill="#fff" />
    <rect width="6" height="1.333" fill="#ce2939" />
  </svg>
  <svg v-else-if="code === 'de'" class="flag" viewBox="0 0 5 3" aria-hidden="true">
    <rect width="5" height="3" fill="#ffce00" />
    <rect width="5" height="2" fill="#dd0000" />
    <rect width="5" height="1" fill="#000" />
  </svg>
  <svg v-else-if="code === 'fr'" class="flag" viewBox="0 0 3 2" aria-hidden="true">
    <rect width="3" height="2" fill="#ef4135" />
    <rect width="2" height="2" fill="#fff" />
    <rect width="1" height="2" fill="#0055a4" />
  </svg>
  <svg v-else-if="code === 'ja'" class="flag" viewBox="0 0 3 2" aria-hidden="true">
    <rect width="3" height="2" fill="#fff" />
    <circle cx="1.5" cy="1" r="0.6" fill="#bc002d" />
  </svg>
  <svg v-else-if="code === 'xh'" class="flag" viewBox="0 0 9 6" aria-hidden="true">
    <defs><clipPath id="flag-za-triangle"><path d="M0,0 4.5,3 0,6z" /></clipPath></defs>
    <path fill="#e03c31" d="M0,0H9V3H4.5z" />
    <path fill="#001489" d="M0,6H9V3H4.5z" />
    <path fill="none" stroke="#fff" stroke-width="2" d="M0,0 4.5,3 0,6M4.5,3H9" />
    <path fill="#000" d="M0,0 4.5,3 0,6z" />
    <path fill="none" stroke="#ffb81c" stroke-width="2" clip-path="url(#flag-za-triangle)" d="M0,0 4.5,3 0,6" />
    <path fill="none" stroke="#007749" stroke-width="1.2" d="M0,0 4.5,3 0,6M4.5,3H9" />
  </svg>
</template>
