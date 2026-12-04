# HeadsUp model handoff (v1) — for the backend

## Files
- `backend/models/headsup_model_v1.joblib` — the trained model (~2 MB). Contains: `model`, `classes`, `threshold` (0.7), `version` ("v1").
- `backend/app/predict.py` — loads YAMNet + the model, and gives you:
  - `load_audio_bytes(wav_bytes)` → mono 16 kHz float array
  - `predict_window(audio)` → `{"siren": 0.91, "background": 0.05, ...}`
  - `AlertTracker().update(probs)` → `None` or `{"sound": "siren", "confidence": 0.88}` (2-in-a-row rule)
  - `CLASSES`, `THRESHOLD`, `VERSION`

## Classes (v1)
background, car_horn, clock_alarm, door_wood_knock, doorbell, siren
(Read them from `CLASSES`, don't hardcode — fire alarm will be added in v2.)

## How /predict should use it
```python
from predict import load_audio_bytes, predict_window, AlertTracker, VERSION

trackers = {}  # one per session id

@app.post("/predict")
async def predict(audio: UploadFile, session_id: str = "default"):
    probs = predict_window(load_audio_bytes(await audio.read()))
    tracker = trackers.setdefault(session_id, AlertTracker())
    alert = tracker.update(probs)
    top = max(probs, key=probs.get)
    return {"top": top, "confidence": probs[top], "all": probs, "alert": alert,
            "custom_match": None, "model": VERSION}
```
- App sends **1 second of audio every ~0.5 s** (overlapping chunks) — matches how the model was trained.
- The alert decision is `alert`, not `top` (it already applies the 2-in-a-row rule + threshold).
- Sensitivity slider → `AlertTracker(threshold=...)`; per-sound toggles → `AlertTracker(enabled=[...])`.

## Install
```
pip install tensorflow tensorflow-hub librosa joblib scikit-learn==1.6.1
```
⚠️ scikit-learn must match the version the model was saved with (see below), or joblib may fail to load it.
Colab scikit-learn version: `1.6.1`

## Test it
```
python backend/app/predict.py some_siren.wav
```
Prints the top sound every 0.5 s and when an alert fires.

## Swapping models later
Retrained models (v2, v3) keep the exact same format. Replace the .joblib file (or change `MODEL_PATH`) — no code changes.

## Model facts (for slides / Q&A)
YAMNet (pretrained, frozen) → 1024-number embedding per 0.96 s window → our MLP (256 hidden) trained on the windows that contain the sound → 2-in-a-row rule at threshold 0.7. Validation: macro F1 0.834, 13 false alarms on 246 background clips (6 classes).
