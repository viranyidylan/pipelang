# Feature backlog

Ideas to build later, roughly in order of interest.

## Script study: learn a language's alphabet before reading

For languages whose script you have to learn first: Japanese (hiragana, katakana), Russian (Cyrillic), later
Greek, Korean (Hangul) and others. Chinese is a separate, bigger case (see below).

- **Alphabet trainer:** a per-language set of characters with their sounds, studied as cards with spaced
  repetition, browser TTS for each sound (free), and mnemonics.
  - Japanese: hiragana, then katakana, including the combinations (きゃ) and voiced marks (が, ぱ).
  - Russian: Cyrillic, grouped as "looks and sounds like Latin" (а, к, м, о, т), "false friends" (в, н, р, с, у, х)
    and new letters (ж, ш, щ, ы, ю, я).
  - Reading drills with real words from your own lessons, written only in letters you've learned so far.
- **Readiness gate (soft):** a language can show "learn the alphabet first", linking to the trainer, while you can
  still open lessons.

## Pronunciation help on sentences (optional, toggled per language)

What learners and teachers generally suggest: learn the script properly and don't lean on romanization, which
slows down learning to read. Instead, show the specific help the script itself doesn't give:

- **Japanese: furigana** (hiragana readings) above kanji, switchable on and off. This is the standard approach for
  learners. Kana needs no help once learned. No romaji.
- **Russian: stress marks** (е́, о́), as learner materials do. Stress is unpredictable and changes vowel sounds
  (unstressed о sounds like а), and it's what the written word doesn't tell you. No transliteration.
- **Chinese: pinyin** with tone marks above characters, switchable. Essential, because the characters don't show
  their sound. Probably a word-by-word reading lookup, like furigana.
- **IPA:** only as an optional detail in the word pop-up, if at all. Most learners don't read IPA, and the audio
  (TTS or recording, plus browser voices for single words) teaches pronunciation better.

Notes:
- Readings and stress can come from the gloss call (Gemini already adds kana readings to Japanese glosses), or
  from free offline libraries (e.g. a kanji-reading dictionary for furigana), cached per sentence like everything
  else. Check the cost rule in CLAUDE.md before adding any call.
- Japanese currently shows readings only in the word pop-up's note (`glossExtra` in `server/languages.js`).
