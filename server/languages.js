// The languages you can study. Everything language-specific lives here.
//   abbrev:   abbreviations the sentence segmenter wrongly treats as sentence ends (lowercase, no dot)
//   ordinals: "am 3. Oktober": a 1–2 digit number with a dot doesn't end a sentence
//   tts:      whether ElevenLabs can voice it (Xhosa can't, so its lessons need a recording)
//   stt:      language code for ElevenLabs Scribe and Whisper
//   lemma:    the dictionary-form convention, with an example, for the Gemini gloss prompt
//   hintExamples: what a gloss's friendly note looks like (word parts, endings in plain English)
//   glossExtra: optional extra instruction for the gloss prompt
//   simplemma: the free local lemmatizer knows it (lemmas.js); otherwise lemmas come from glosses
//   spaces:   false if words aren't separated by spaces (Japanese): transcripts are joined without them
//   elision:  French "l'homme" is two words, l' + homme (segment.js)
export const LANGUAGES = {
  hu: {
    name: 'Hungarian',
    native: 'Magyar',
    tts: true,
    stt: 'hu',
    simplemma: true,
    abbrev: ['dr', 'prof', 'stb', 'pl', 'ill', 'kb', 'ld', 'vö', 'ifj', 'id', 'özv', 'u', 'ún', 'sz', 'kft', 'zrt', 'bp', 'hrsz', 'tel', 'jan', 'febr', 'márc', 'ápr', 'jún', 'júl', 'aug', 'szept', 'okt', 'nov', 'dec'],
    lemma: 'the dictionary form (e.g. "házainkban" -> "ház")',
    glossExample: 'in our houses',
    hintExamples: '"házainkban": "ház + aink + ban = house + our + in"; "láttam": "-tam = I did it, in the past"',
  },
  de: {
    name: 'German',
    native: 'Deutsch',
    tts: true,
    stt: 'de',
    simplemma: true,
    ordinals: true,
    abbrev: ['dr', 'prof', 'nr', 'str', 'st', 'ca', 'vgl', 'bzw', 'usw', 'etc', 'ggf', 'evtl', 'inkl', 'bspw', 'sog', 'jh', 'hr', 'fr', 'z', 'b', 'd', 'h', 'u', 'a', 's', // z. B., d. h., u. a., s. o.
      'mo', 'di', 'mi', 'do', 'sa', 'jan', 'feb', 'febr', 'aug', 'sept', 'okt', 'nov', 'dez'],
    lemma: 'the dictionary form: infinitive for verbs, nominative singular with its article for nouns (e.g. "ging" -> "gehen", "Häusern" -> "das Haus")',
    glossExample: 'to the houses',
    hintExamples: '"Drachenreiter": "Drachen + Reiter = dragon + rider"; "verschwunden": "from verschwinden = to disappear"',
  },
  xh: {
    name: 'Xhosa',
    native: 'isiXhosa',
    tts: false,
    stt: 'xho',
    abbrev: [],
    lemma: 'the dictionary form: the infinitive for verbs, the singular with its class prefix for nouns (e.g. "ndithetha" -> "ukuthetha", "abantwana" -> "umntwana")',
    glossExample: 'I speak',
    hintExamples: '"ndithetha": "ndi + thetha = I + speak"; "abantwana": "aba- = plural for people, -ntwana = child"',
  },
  fr: {
    name: 'French',
    native: 'Français',
    tts: true,
    stt: 'fr',
    simplemma: true,
    elision: true,
    abbrev: ['m', 'mm', 'mme', 'mmes', 'mlle', 'dr', 'pr', 'me', 'st', 'ste', 'etc', 'cf', 'ex', 'env', 'av', 'bd', 'p', 'pp', 'vol', 'chap', 'éd', 'n', 'no', 'tél',
      'janv', 'févr', 'avr', 'juil', 'sept', 'oct', 'nov', 'déc'],
    lemma: 'the dictionary form: infinitive for verbs, masculine singular for adjectives, singular with its article for nouns (e.g. "allions" -> "aller", "maisons" -> "la maison"); for an elided word like "l\'" or "qu\'" give the full word ("le"/"la", "que")',
    glossExample: 'we were going',
    hintExamples: '"aujourd\'hui": "au + jour + d\'hui = on the day of today, i.e. today"; "finirons": "finir + -ons in the future = we will finish"',
  },
  ja: {
    name: 'Japanese',
    native: '日本語',
    tts: true,
    stt: 'ja',
    spaces: false,
    abbrev: [],
    lemma: 'the dictionary form, in the usual kanji/kana spelling, without a reading (e.g. "買いました" -> "買う", "面白かった" -> "面白い")',
    glossExample: 'bought (polite past)',
    hintExamples: '"買いました": "買い + ました = buy + did (polite)"; "食べたい": "食べ + たい = eat + want to"',
    glossExtra: 'For EVERY word written with kanji, start "note" with its reading in hiragana in brackets, e.g. "【かいました】", then any grammar hint.',
  },
};

export const isLang = (code) => Object.hasOwn(LANGUAGES, code);

// What the client needs to know.
export const languageList = () =>
  Object.entries(LANGUAGES).map(([code, l]) => ({ code, name: l.name, native: l.native, tts: l.tts }));
