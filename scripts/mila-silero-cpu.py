
"""Loopback-only optional Mila TTS on CPU. The model file is installed separately."""
import argparse, hashlib, io, json, os, re, threading, time, wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import numpy as np
import torch

MODEL_CHECKSUM = "ba41b18f6a707ad93605a162998865e7c087153d2e010a26dd02229dab0e672a"
RATE = 24000

def load_model(file):
    with open(file, "rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != MODEL_CHECKSUM:
            raise RuntimeError("Unexpected Silero artifact")
    torch.set_num_threads(2)
    torch.set_num_interop_threads(1)
    model = torch.package.PackageImporter(str(file)).load_pickle("tts_models","model")
    model.to(torch.device("cpu"))
    return model

def synth(model, text, voice):
    clean = re.sub(r"[<>]", "", text).strip()
    if not clean or len(clean)>360:
        raise ValueError("Invalid text")
    if not voice.startswith("ru_") or voice not in model.speakers:
        raise ValueError("Unknown Russian voice")
    with torch.inference_mode():
        audio = model.apply_tts(text=clean,speaker=voice,sample_rate=RATE)
    samples = (np.clip(audio.detach().cpu().numpy(),-1,1)*32767).astype("<i2")
    output = io.BytesIO()
    with wave.open(output,"wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(samples.tobytes())
    return output.getvalue()

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", default=str(Path(os.environ["LOCALAPPDATA"])/"Komorebi"/"mila-silero-cpu"/"v5_cis_base.pt"))
    parser.add_argument("--voice",default="ru_vika")
    parser.add_argument("--samples")
    args = parser.parse_args()
    start=time.monotonic()
    model=load_model(Path(args.model))
    print("SILERO_READY",round(time.monotonic()-start,2),list(s for s in model.speakers if s.startswith("ru_")),flush=True)
    if args.samples:
        dst=Path(args.samples)
        dst.mkdir(parents=True,exist_ok=True)
        for voice in ["ru_vika","ru_karina","ru_ekaterina"]:
            if voice not in model.speakers:
                continue
            start=time.monotonic()
            data=synth(model,"вот это поворот! Слева кто-то шевелится. Чат, вы тоже это видели?",voice)
            (dst/(voice+".wav")).write_bytes(data)
            print("VOICE",voice,round(time.monotonic()-start,2),len(data),flush=True)
        return
    if args.voice not in model.speakers:
        raise RuntimeError("Configured voice not present")
    lock=threading.Lock()
    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*_):
            pass
        def local(self):
            return self.headers.get("Host") in {"127.0.0.1:20744","localhost:20744"} and not self.headers.get("Origin")
        def respond(self,status,data,mime):
            self.send_response(status)
            self.send_header("Content-Type",mime)
            self.send_header("Content-Length",str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        def do_GET(self):
            if not self.local():
                return self.send_error(403)
            if self.path!="/health":
                return self.send_error(404)
            return self.respond(200,json.dumps({"ready":True,"model":"v5_cis_base","voice":args.voice,"device":"cpu"}).encode(),"application/json")
        def do_POST(self):
            if not self.local():
                return self.send_error(403)
            if self.path!="/tts":
                return self.send_error(404)
            try:
                n=int(self.headers.get("Content-Length",0))
                if not 2<=n<=4096:
                    return self.send_error(400)
                item=json.loads(self.rfile.read(n))
                text=item.get("text")
                if not isinstance(text,str) or not text.strip() or len(text)>360:
                    return self.send_error(400)
            except Exception:
                return self.send_error(400)
            if not lock.acquire(False):
                return self.send_error(503)
            try:
                data=synth(model,text,args.voice)
                self.respond(200,data,"audio/wav")
            except Exception:
                self.send_error(502)
            finally:
                lock.release()
    ThreadingHTTPServer(("127.0.0.1",20744),Handler).serve_forever()

if __name__=="__main__":
    main()
