#!/bin/bash
# Start Fluely's local speech-to-text server (on-device, OpenAI-compatible, no key).
# First run downloads the Python deps + the Whisper model (small.en, ~0.5 GB) into the uv/HF caches.
#   WHISPER_MODEL   small.en (default) | base.en | medium.en | large-v3 | base | small …
#   WHISPER_PORT    8000 (default; matches Fluely's default STT base URL)
#   WHISPER_DEVICE  auto (default: Apple GPU for short clips, CPU for long ones) | cpu
cd "$(dirname "$0")" || exit 1
exec uv run --python 3.12 \
  --with faster-whisper --with fastapi --with "uvicorn[standard]" --with python-multipart --with numpy \
  server.py
