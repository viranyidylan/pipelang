// One audio player for every clip: { src, start, end }.
//   TTS:            a per-sentence file, start 0, no end
//   uploaded media: one file per text, played from start to end (one sentence, or a whole page)
//
// playClip resolves when the clip is over: true if it played to the end,
// false if it was stopped (stopClip) or replaced by another clip.
const audio = new Audio();
audio.preload = 'auto';
let raf = null;
let settle = null; // settles the current clip's promise

function finish(ended) {
  cancelAnimationFrame(raf);
  raf = null;
  const s = settle;
  settle = null;
  s?.(ended);
}

audio.addEventListener('ended', () => finish(true));

function loaded() {
  if (audio.readyState >= 1) return Promise.resolve();
  return new Promise((resolve, reject) => {
    audio.addEventListener('loadedmetadata', resolve, { once: true });
    audio.addEventListener('error', () => reject(new Error('Could not load audio')), { once: true });
  });
}

// onTime(seconds) is called every frame while playing, e.g. to highlight the sentence being spoken.
export async function playClip({ src, start = 0, end = null }, { rate = 1, onTime } = {}) {
  stopClip();
  const done = new Promise((resolve) => { settle = resolve; });
  const mine = settle;
  const url = new URL(src, location.href).href;
  if (audio.src !== url) audio.src = url;
  await loaded();
  if (settle !== mine) return false; // stopped while loading
  audio.currentTime = start;
  audio.playbackRate = rate;
  await audio.play();
  const tick = () => {
    onTime?.(audio.currentTime);
    if (end != null && audio.currentTime >= end) { audio.pause(); finish(true); }
    else raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return done;
}

export function setRate(rate) {
  audio.playbackRate = rate;
}

export function stopClip() {
  if (!audio.paused) audio.pause();
  finish(false);
}
