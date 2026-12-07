"""Tiny local speech-to-text server, OpenAI-compatible, for Fluely.

Exposes POST /v1/audio/transcriptions (multipart: file, optional language) and returns
{"text": ...}, matching the shape src/main/providers/transcription.ts sends. Runs fully
on-device via faster-whisper (CTranslate2) — no cloud, no API key.

Run (downloads deps + model on first use):
    uv run --python 3.12 \
      --with faster-whisper --with fastapi --with "uvicorn[standard]" --with python-multipart --with numpy \
      server.py

Config via env: WHISPER_MODEL (default small.en), WHISPER_PORT (8000), WHISPER_COMPUTE (int8),
WHISPER_DEVICE (auto | cpu), WHISPER_GPU_MAX_SEC (12).
The `model` field Fluely sends is ignored here — the model is chosen by WHISPER_MODEL.

On Apple Silicon the model is loaded twice: on the CPU and on the GPU (CTranslate2's Metal
backend). Measured on an Apple Silicon Mac during a video call, the GPU is about twice as fast on short clips
(a question: ~1 s instead of ~2.5 s) but slower on long ones, so clips up to WHISPER_GPU_MAX_SEC
go to the GPU and longer ones to the CPU. The Metal backend is experimental: if it fails to
load, or fails on a clip, the CPU does the work. WHISPER_DEVICE=cpu turns the GPU off.

WAV is decoded in-process (stdlib `wave` + numpy) rather than via PyAV, to avoid
faster-whisper/PyAV version skew. Fluely always sends 16 kHz mono PCM16; other rates are
linearly resampled to 16 kHz here as a fallback.
"""
import io
import os
import platform
import time
import wave

import numpy as np
import uvicorn
from faster_whisper import WhisperModel
from fastapi import FastAPI, Form, UploadFile

MODEL_NAME = os.environ.get("WHISPER_MODEL", "small.en")  # good accuracy/speed for live use
PORT = int(os.environ.get("WHISPER_PORT", "8000"))
COMPUTE = os.environ.get("WHISPER_COMPUTE", "int8")
DEVICE = os.environ.get("WHISPER_DEVICE", "auto")
GPU_MAX_SEC = float(os.environ.get("WHISPER_GPU_MAX_SEC", "12"))


def _run(model: WhisperModel, audio: np.ndarray, language: str | None) -> str:
    segments, _info = model.transcribe(audio, language=language, vad_filter=False)
    return "".join(seg.text for seg in segments).strip()


print(f"[whisper] loading model '{MODEL_NAME}' (compute={COMPUTE})… first run downloads it")
_cpu = WhisperModel(MODEL_NAME, device="cpu", compute_type=COMPUTE)
_gpu: WhisperModel | None = None
if DEVICE != "cpu" and platform.system() == "Darwin" and platform.machine() == "arm64":
    try:
        _gpu = WhisperModel(MODEL_NAME, device="mps", compute_type="float32")
        _run(_gpu, np.zeros(16000, dtype=np.float32), "en")  # first GPU call is slow; pay it now
        print(f"[whisper] GPU on for clips up to {GPU_MAX_SEC:g} s")
    except Exception as err:  # experimental backend: any failure means CPU only
        _gpu = None
        print(f"[whisper] GPU not available ({err}); using the CPU only")
print(f"[whisper] ready on http://127.0.0.1:{PORT}/v1/audio/transcriptions")

app = FastAPI()


@app.get("/health")
def health() -> dict:
    return {"ok": True, "model": MODEL_NAME, "gpu": _gpu is not None}


def _wav_to_float32_16k(data: bytes) -> np.ndarray:
    with wave.open(io.BytesIO(data), "rb") as w:
        channels = w.getnchannels()
        sample_width = w.getsampwidth()
        rate = w.getframerate()
        raw = w.readframes(w.getnframes())
    if sample_width != 2:
        raise ValueError(f"expected 16-bit PCM WAV, got sample width {sample_width}")
    audio = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if channels > 1:
        audio = audio.reshape(-1, channels).mean(axis=1)
    if rate != 16000 and audio.size:
        target_len = int(round(audio.size * 16000 / rate))
        audio = np.interp(
            np.linspace(0.0, audio.size - 1, target_len, dtype=np.float32),
            np.arange(audio.size, dtype=np.float32),
            audio,
        ).astype(np.float32)
    return np.ascontiguousarray(audio, dtype=np.float32)


# A plain `def`: FastAPI runs it on a worker thread, so a long clip on the CPU doesn't hold up
# a short one on the GPU.
@app.post("/v1/audio/transcriptions")
def transcriptions(
    file: UploadFile,
    model: str = Form(default=""),  # accepted but ignored; see WHISPER_MODEL
    language: str = Form(default=""),
    response_format: str = Form(default="json"),
) -> dict:
    audio = _wav_to_float32_16k(file.file.read())
    if audio.size == 0:
        return {"text": ""}
    seconds = audio.size / 16000
    started = time.perf_counter()
    used, text = "cpu", None
    if _gpu is not None and seconds <= GPU_MAX_SEC:
        try:
            used, text = "gpu", _run(_gpu, audio, language or None)
        except Exception as err:
            print(f"[whisper] GPU failed on a clip ({err}); retrying on the CPU", flush=True)
            used = "cpu"
    if text is None:
        text = _run(_cpu, audio, language or None)
    took = time.perf_counter() - started
    print(f"[heard {seconds:.1f}s clip in {took:.1f}s on {used}] {text!r}" if text else f"[heard {seconds:.1f}s clip in {took:.1f}s on {used}] (silence)", flush=True)
    return {"text": text}


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")
