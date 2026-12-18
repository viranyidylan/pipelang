# Pipelang

Study languages by reading and listening to content you choose.

Paste in a text, or add a recording or a YouTube video, and Pipelang turns it into a lesson. Click any word to see what it means, and turn on a translation when you're stuck. As you go, it keeps track of the words you've seen and the ones you know.

There's also a 5-step loop for really learning a bit of text: listen, understand it, notice how it works, listen again, then listen with the text hidden.

Works for Hungarian, German, French, Japanese and Xhosa.

A small personal project, built for my own learning.

## Running it

```
npm install
npm run dev
```

Then open http://localhost:5173. Translations, word lookups and audio use DeepL, Gemini and ElevenLabs, so they need API keys: copy `.env.example` to `.env` and fill them in.
