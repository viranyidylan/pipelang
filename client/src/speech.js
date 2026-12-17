// "Listen" to a single word for free with the browser's own text-to-speech (Web Speech API).
// Quality depends on the browser: Edge has natural Microsoft voices for German and Hungarian,
// Chrome has Google voices for some languages, Firefox only uses the voices installed in the OS.
const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;

// Voices load asynchronously in Chrome and Edge.
let ready = null;
function voices() {
  if (!synth) return Promise.resolve([]);
  const now = synth.getVoices();
  if (now.length) return Promise.resolve(now);
  ready ??= new Promise((resolve) => {
    synth.addEventListener('voiceschanged', () => resolve(synth.getVoices()), { once: true });
    setTimeout(() => resolve(synth.getVoices()), 1500); // some browsers never fire it
  });
  return ready;
}

// The best voice for a language: natural/online voices first. Null if the browser has none.
export async function voiceFor(lang) {
  const matching = (await voices()).filter((v) => v.lang.toLowerCase().split(/[-_]/)[0] === lang);
  const score = (v) => (/natural/i.test(v.name) ? 3 : 0) + (/online|google/i.test(v.name) ? 2 : 0) + (v.localService ? 0 : 1);
  return matching.sort((a, b) => score(b) - score(a))[0] ?? null;
}

// Speaks `text` in `lang`. Resolves false if there's no voice for it.
export async function speak(text, lang, rate = 0.9) {
  const voice = await voiceFor(lang);
  if (!voice) return false;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.voice = voice;
  u.lang = voice.lang;
  u.rate = rate;
  synth.speak(u);
  return true;
}
