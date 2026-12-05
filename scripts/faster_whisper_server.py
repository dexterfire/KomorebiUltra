"""Minimal OpenAI-compatible Faster-Whisper server for Komorebi STT.

Exposes exactly what `crates/voice/src/faster_whisper.rs` needs:
  GET  /v1/models                    -> health/validation probe
  POST /v1/audio/transcriptions      -> multipart: file, model, [language]

Run (uses the Open WebUI venv, which already has faster-whisper + CUDA):
  E:\\MyApps\\openwebui-venv\\Scripts\\python.exe scripts\\faster_whisper_server.py
Env overrides: FW_MODEL (default Systran/faster-whisper-large-v3),
FW_DEVICE (cuda|cpu), FW_COMPUTE (float16|int8), FW_PORT (8000).
"""
import glob
import io
import os
import sys
import time

# pip wheels `nvidia-cublas-cu12` / `nvidia-cudnn-cu12` ship their DLLs under
# site-packages/nvidia/*/bin — CTranslate2 needs them on the DLL search path.
for _d in glob.glob(os.path.join(sys.prefix, "Lib", "site-packages", "nvidia", "*", "bin")):
    os.add_dll_directory(_d)
    os.environ["PATH"] = _d + os.pathsep + os.environ.get("PATH", "")

import uvicorn
from fastapi import FastAPI, File, Form, UploadFile
from faster_whisper import WhisperModel

MODEL_ID = os.environ.get("FW_MODEL", "Systran/faster-whisper-large-v3")
DEVICE = os.environ.get("FW_DEVICE", "cuda")
COMPUTE = os.environ.get("FW_COMPUTE", "float16" if DEVICE == "cuda" else "int8")
PORT = int(os.environ.get("FW_PORT", "8000"))

print(f"[fw] loading {MODEL_ID} on {DEVICE}/{COMPUTE} ...", flush=True)
t0 = time.time()
model = WhisperModel(MODEL_ID, device=DEVICE, compute_type=COMPUTE)
try:  # warm-up: surfaces missing CUDA DLLs now instead of on the first request
    import numpy as np

    list(model.transcribe(np.zeros(16000, dtype=np.float32))[0])
except RuntimeError as e:
    print(f"[fw] GPU failed ({e}); falling back to CPU int8", flush=True)
    DEVICE, COMPUTE = "cpu", "int8"
    model = WhisperModel(MODEL_ID, device=DEVICE, compute_type=COMPUTE)
print(f"[fw] ready in {time.time() - t0:.1f}s on http://127.0.0.1:{PORT}", flush=True)

app = FastAPI(title="komorebi-faster-whisper")


@app.get("/v1/models")
@app.get("/health")
def models():
    return {"object": "list", "data": [{"id": MODEL_ID, "object": "model"}]}


@app.post("/v1/audio/transcriptions")
async def transcribe(
    file: UploadFile = File(...),
    model_name: str = Form(None, alias="model"),
    language: str = Form(None),
):
    audio = io.BytesIO(await file.read())
    lang = None if not language or language == "auto" else language
    t = time.time()
    segments, info = model.transcribe(audio, language=lang, beam_size=1, vad_filter=True)
    text = "".join(s.text for s in segments).strip()
    print(f"[fw] {info.language} {time.time() - t:.2f}s: {text[:80]}", flush=True)
    return {"text": text, "language": info.language}


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")
