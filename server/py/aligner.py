"""Pipelang sidecar: transcribes audio/video with faster-whisper and returns timed words.

POST /transcribe {"path": "/abs/file.mp3"} -> {"job": "<id>"}
GET  /jobs/<id> -> {"status": "running"|"done"|"error", "progress": 0..1, "words": [...], "error": "..."}
"""
import os
import threading
import uuid

from fastapi import FastAPI, HTTPException
from faster_whisper import WhisperModel
from pydantic import BaseModel

MODEL_NAME = os.environ.get("WHISPER_MODEL", "large-v3-turbo")
DEVICE = os.environ.get("WHISPER_DEVICE", "cuda")  # run.sh sets "cpu" if the GPU check fails

app = FastAPI()
jobs: dict[str, dict] = {}
_model = None
_model_lock = threading.Lock()  # one transcription at a time (the GPU only has 4 GB)


def get_model():
    global _model
    if _model is None:
        compute = "float16" if DEVICE == "cuda" else "int8"
        print(f"loading whisper {MODEL_NAME} on {DEVICE} ({compute})…", flush=True)
        _model = WhisperModel(MODEL_NAME, device=DEVICE, compute_type=compute)
    return _model


def run_job(job_id: str, path: str, language: str):
    job = jobs[job_id]
    try:
        with _model_lock:
            segments, info = get_model().transcribe(
                path, language=language, word_timestamps=True, vad_filter=True
            )
            words = []
            for seg in segments:  # a generator: transcription happens as we iterate
                for w in seg.words or []:
                    words.append({"word": w.word.strip(), "start": round(w.start, 3), "end": round(w.end, 3)})
                if info.duration:
                    job["progress"] = min(seg.end / info.duration, 1.0)
        job.update(status="done", progress=1.0, words=words, duration=info.duration)
    except Exception as e:  # noqa: BLE001 - report any failure back to the Node server
        job.update(status="error", error=str(e))


class TranscribeRequest(BaseModel):
    path: str
    language: str = "hu"


@app.get("/health")
def health():
    return {"ok": True, "model": MODEL_NAME, "device": DEVICE}


@app.post("/transcribe")
def transcribe(req: TranscribeRequest):
    if not os.path.isfile(req.path):
        raise HTTPException(404, "file not found")
    job_id = uuid.uuid4().hex
    jobs[job_id] = {"status": "running", "progress": 0.0}
    threading.Thread(target=run_job, args=(job_id, req.path, req.language), daemon=True).start()
    return {"job": job_id}


@app.get("/jobs/{job_id}")
def job_status(job_id: str):
    job = jobs.get(job_id)
    if job is None:
        raise HTTPException(404, "unknown job")
    if job["status"] != "running":
        jobs.pop(job_id)  # results are collected once
    return job
