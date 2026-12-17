# Reader state (Reader.vue)

- `pos` (sentence index) is the one shared position for both views. Page mode works out its page from `pos`, and `Z` toggles views without losing your place.
- `watch(pos)` resets state (translation hidden, audio stopped, popup unpinned) only in sentence mode, or when page mode moves to another page. In page mode, clicking a word or stopping playback changes `pos` *within* the page, and must not reset anything.
- **Playback:** `playRange` loops over sentences. Each stop increments `session`, so an old loop sees it's stale and quits. `stopAudio()` in page mode moves `pos` to the sentence that was playing. That's why `toggleMode` stops audio *before* switching modes.
- **Lookups:** `ensure(s, kind)` returns the in-flight promise when the same lookup is already running (`pending`), so it can be awaited safely. Before `pending`, a second caller returned straight away with nothing.
- **What triggers lookups:**
  - In page mode, hovering a sentence loads glosses for its whole paragraph in one batch (`ensureWordsBatch`).
  - Page translations load one sentence at a time, and only when you turn translation on.
  - Sentence mode prefetches the next sentence.
- **Loop mode** (`mode === 'loop'`, the 5-step loop) reuses the page machinery. `pages` are the server's chunks of the chosen `loopSize` (saved in localStorage for all texts), and `paged` is true for both page and loop mode. The `[mode, step, pageIdx]` watcher sets what each step shows. It's defined after the `pos`/`mode` watchers so that it runs last. A new chunk resets `step` to 1.
- **Pages:** about 180 words, built from whole paragraphs. A paragraph is split only when it's longer than a page on its own.
- **`Sentence.vue`** renders a single sentence for both views, and the parent provides the wrapping element.
