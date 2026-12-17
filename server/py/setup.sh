#!/usr/bin/env bash
# One-time setup for the Python sidecar (Whisper alignment). Run from anywhere.
set -euo pipefail
cd "$(dirname "$0")"
python3 -m venv .venv
.venv/bin/pip install --upgrade pip
.venv/bin/pip install --timeout 120 --retries 10 -r requirements.txt
echo "Done. The Whisper model (~1.6 GB) downloads the first time audio is aligned."
