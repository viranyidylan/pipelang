"""Lemmatize words with simplemma (free, offline). Used by server/lemmas.js.

stdin:  {"lang": "de", "words": ["Häusern", "ging", ...]}
stdout: ["Haus", "gehen", ...]   (same length; a word simplemma doesn't know comes back unchanged)
"""
import json
import sys

import simplemma

req = json.load(sys.stdin)
lang = req["lang"]
out = [simplemma.lemmatize(w, lang=lang) for w in req["words"]]
json.dump(out, sys.stdout, ensure_ascii=False)
