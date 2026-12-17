#!/usr/bin/env bash
# One-time setup for the lemmatizer (simplemma, ~20 MB, offline). Used for known-word counts.
set -euo pipefail
cd "$(dirname "$0")"
python3 -m venv .venv-lemmas
.venv-lemmas/bin/pip install --upgrade pip -q
.venv-lemmas/bin/pip install --timeout 120 -q 'simplemma>=2,<3'
echo "Done: lemmas for German and Hungarian are on."
