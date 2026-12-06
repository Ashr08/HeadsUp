from fastapi import FastAPI, UploadFile, File
from fastapi.middleware.cors import CORSMiddleware
from predict import load_audio_bytes, predict_window, AlertTracker, VERSION, CLASSES

app = FastAPI()
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
trackers = {}

@app.get("/health")
def health():
    return {"status": "ok", "model": VERSION}

@app.get("/sounds")
def sounds():
    return {"sounds": CLASSES, "custom": []}

@app.post("/predict")
async def predict(audio: UploadFile = File(...), session_id: str = "default"):
    probs = predict_window(load_audio_bytes(await audio.read()))
    alert = trackers.setdefault(session_id, AlertTracker()).update(probs)
    top = max(probs, key=probs.get)
    return {"top": top, "confidence": probs[top], "all": probs, "alert": alert,
            "custom_match": None, "model": VERSION} 
