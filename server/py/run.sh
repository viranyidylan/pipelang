#!/usr/bin/env bash
# Starts the Whisper sidecar on :3002. Uses the GPU if it works, otherwise the CPU.
cd "$(dirname "$0")"
if [ ! -x .venv/bin/python ]; then
  echo "Whisper sidecar not installed yet: run server/py/setup.sh (audio upload is disabled until then)."
  exit 0
fi

# Make pip-installed CUDA libraries (cuBLAS, cuDNN) visible to CTranslate2.
NV=$(.venv/bin/python -c "import nvidia, os; print(os.path.dirname(nvidia.__path__[0]))" 2>/dev/null)/nvidia
export LD_LIBRARY_PATH="$NV/cublas/lib:$NV/cudnn/lib:${LD_LIBRARY_PATH:-}"

if [ -z "${WHISPER_DEVICE:-}" ]; then
  # A real (tiny) GPU computation: missing CUDA libraries only show up at inference time.
  if .venv/bin/python - <<'PY' >/dev/null 2>&1
import numpy as np
from faster_whisper import WhisperModel
m = WhisperModel("tiny", device="cuda", compute_type="float16")
list(m.transcribe(np.zeros(16000, dtype=np.float32))[0])
PY
  then export WHISPER_DEVICE=cuda; else export WHISPER_DEVICE=cpu; fi
fi
echo "Whisper sidecar using $WHISPER_DEVICE"
exec .venv/bin/uvicorn aligner:app --host 127.0.0.1 --port 3002 --log-level warning
