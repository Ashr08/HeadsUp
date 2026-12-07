# HeadsUp

**Hear what matters, even with your headphones on.**

HeadsUp listens through your microphone while you listen to music. When it hears an important sound, like an alarm, a knock at the door or a siren, it pauses your music and shows an alert.

> This version is a **website demo**. The plan is to turn it into a real phone app (Expo / React Native) next, so it can run in the background while you use any music app.

Built for the ADC ML Bootcamp Hackathon.

---

## What it detects

The model (v2) recognizes 5 alert sounds plus background noise:

| Class | What it means |
|---|---|
| `clock_alarm` | Alarm clocks and beeping alarms |
| `door_wood_knock` | Someone knocking on a door |
| `car_horn` | Car horns |
| `doorbell` | A doorbell ringing |
| `siren` | Police, ambulance or fire truck sirens |
| `background` | Everything else (no alert) |

## How the model works

1. **YAMNet** (Google's pretrained audio model, kept frozen) turns each ~1 second of audio into a 1,024-number "fingerprint" (embedding).
2. **Our classifier** (StandardScaler + an MLP with 256 hidden units, trained in scikit-learn) reads that fingerprint and gives a probability for each of the 6 classes.
3. **The 2-in-a-row rule:** an alert only fires when the same sound is confident in two chunks in a row. This cuts down on one-off false alarms.
4. **Threshold:** model v2 alerts at a confidence of **0.9** (v1 used 0.7).

**Data:** ESC-50 for the original 4 alert sounds. FSD50K added doorbell and phone ring. Phone ring was dropped because it was the weakest class, and dropping it raised macro F1 from 0.80 to 0.83 with fewer false alarms.

**v1 validation results:** macro F1 0.834, 13 false alarms on 246 background clips.

The training notebook is in `ml/notebooks/HeadsUp_Model.ipynb`. Model details are in `docs/MODEL_HANDOFF.md`.

## Features

- **Live listening:** sends 1-second audio chunks from the mic to the backend every ~0.5 s and shows live confidence bars for each sound.
- **Music pause on alert:** a demo music player is built in. When a sound is detected, the music pauses and a pop-up appears.
  - **X / Keep music paused:** closes the pop-up and the music stays paused.
  - **Resume:** closes the pop-up and the music starts again (pressing play anywhere also closes it).
- **Pause music setting:** On means pause + pop-up. Off means notification only, and the music keeps playing.
- **Per-sound controls:** turn each sound on or off and adjust its sensitivity.
- **Settings:** alert tone, show confidence, microphone choice, light/dark theme, backend URL.
- **Use your own song:** "Use a song from this computer" plays any audio file in the demo player.

**Planned (not built yet):** Teach a sound (custom sounds), sign-up/accounts, Spotify and Apple Music linking, and the phone app.

## Project structure

```
backend/
  app/main.py          FastAPI server (the API)
  app/predict.py       Loads YAMNet + our model; predict_window, AlertTracker
  models/              headsup_model_v2.joblib (current), headsup_model_v1.joblib
frontend/
  index.html, app.js, styles.css   Web demo (no build step)
  assets/demo-track.mp3            Demo song for the music player
ml/notebooks/          Model training notebook
docs/MODEL_HANDOFF.md  Model handoff notes for the backend
mobile/                Phone app (coming later)
```

## Run it locally

You need **Python 3.9+**. Run everything from the repo's top folder.

### 1. Backend

```bash
python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install fastapi uvicorn python-multipart tensorflow tensorflow-hub librosa joblib scikit-learn==1.6.1
python -m uvicorn main:app --reload --app-dir backend/app
```

- scikit-learn **must be 1.6.1** (the version the model was saved with).
- Use `python -m uvicorn`, not plain `uvicorn`, so it uses the `.venv` Python.
- Check it works: open http://localhost:8000/health. You should see `{"status": "ok", "model": "v2"}`.
- If port 8000 is busy: `lsof -ti:8000 | xargs kill -9`, then start it again.

### 2. Frontend

In a second terminal:

```bash
cd frontend
python3 -m http.server 5500
```

Open http://localhost:5500, press play on the demo song, then start listening.

**Tip:** use your laptop's built-in mic. AirPods and other headset mics filter out background sounds, which makes detection worse.

## API

| Method | Route | What it does |
|---|---|---|
| GET | `/health` | Server status and model version |
| GET | `/sounds` | List of sound classes the model knows |
| POST | `/predict` | Send a 1-second 16 kHz mono WAV in the form field `audio`. Optional `session_id` query parameter. |

Example `/predict` response:

```json
{
  "top": "siren",
  "confidence": 0.95,
  "all": {"background": 0.01, "car_horn": 0.01, "clock_alarm": 0.02, "door_wood_knock": 0.0, "doorbell": 0.01, "siren": 0.95},
  "alert": {"sound": "siren", "confidence": 0.93},
  "custom_match": null,
  "model": "v2"
}
```

`alert` is `null` unless the 2-in-a-row rule fires. `custom_match` is reserved for Teach a sound.

## Team

Abhin, Pranav, Deepak and Ashrith.
