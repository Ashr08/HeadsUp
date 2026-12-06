"""
HeadsUp model: turns ~1 second of audio into sound probabilities + alerts.

How the backend uses it:
    from predict import load_audio_bytes, predict_window, AlertTracker, CLASSES, VERSION

    tracker = AlertTracker()                  # one per listening session / user
    audio = load_audio_bytes(wav_bytes)       # bytes from POST /predict
    probs = predict_window(audio)             # {"siren": 0.91, "background": 0.05, ...}
    alert = tracker.update(probs)             # None, or {"sound": "siren", "confidence": 0.88}

The app should send a 1-second chunk every ~0.5 s (overlapping), the same spacing
the model was trained with (YAMNet windows are 0.96 s long, 0.48 s apart).
"""
import io

import joblib
import librosa
import numpy as np
import tensorflow_hub as hub

#MODEL_PATH = "backend/models/headsup_model_v1.joblib"   # change if you put it elsewhere
SAMPLE_RATE = 16000

# Loaded once when the backend starts (YAMNet takes a few seconds to load).
_yamnet = hub.load("https://tfhub.dev/google/yamnet/1")
_bundle = joblib.load(MODEL_PATH)
_model = _bundle["model"]                                 # StandardScaler -> MLP(256)
CLASSES = [str(c) for c in _bundle["classes"]]            # read from the file, never hardcode
THRESHOLD = float(_bundle["threshold"])                   # default 0.7 (app slider can override)
VERSION = str(_bundle["version"])


def load_audio_bytes(wav_bytes):
    """WAV/any audio file bytes -> mono float32 numpy array at 16 kHz."""
    audio, _ = librosa.load(io.BytesIO(wav_bytes), sr=SAMPLE_RATE, mono=True)
    return audio.astype(np.float32)


def predict_window(audio):
    """
    audio: 1-D float32 numpy array, mono, 16 kHz, values between -1 and 1,
           about 1 second long (16,000 samples).
    returns: dict {class_name: probability} for every class (sums to ~1).
    """
    audio = np.asarray(audio, dtype=np.float32)
    if len(audio) < SAMPLE_RATE:                          # pad short chunks to 1 s
        audio = np.pad(audio, (0, SAMPLE_RATE - len(audio)))
    _, embeddings, _ = _yamnet(audio)                     # (windows, 1024) fingerprints
    probs = _model.predict_proba(embeddings.numpy())      # (windows, n_classes)
    probs = probs.mean(axis=0)                            # 1 s of audio = 1-2 windows
    return {c: round(float(p), 4) for c, p in zip(CLASSES, probs)}


class AlertTracker:
    """
    The "2 in a row" rule: only alert when the SAME sound is confident in two
    consecutive chunks. Cuts one-off flukes (validated: false alarms 50 -> 19).
    Keep one tracker per user/session.
    """

    def __init__(self, threshold=THRESHOLD, enabled=None):
        self.threshold = threshold
        self.enabled = set(enabled) if enabled else {c for c in CLASSES if c != "background"}
        self.prev = None

    def update(self, probs):
        alert = None
        if self.prev is not None:
            pair = {c: min(probs[c], self.prev[c]) for c in self.enabled}
            if pair:
                top = max(pair, key=pair.get)
                if pair[top] >= self.threshold:
                    alert = {"sound": top, "confidence": round(pair[top], 3)}
        self.prev = probs
        return alert


if __name__ == "__main__":
    # Quick self-test: python predict.py some_clip.wav
    import sys
    clip, _ = librosa.load(sys.argv[1], sr=SAMPLE_RATE, mono=True)
    tracker = AlertTracker()
    hop = SAMPLE_RATE // 2
    print("model", VERSION, "classes", CLASSES)
    for start in range(0, max(1, len(clip) - SAMPLE_RATE + 1), hop):
        p = predict_window(clip[start:start + SAMPLE_RATE])
        a = tracker.update(p)
        top = max(p, key=p.get)
        print(f"{start / SAMPLE_RATE:5.1f}s  top={top:16s} {p[top]:.2f}  alert={a}")
