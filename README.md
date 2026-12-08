# HeadsUp 🎧

**Hear what matters, even with headphones on.**

HeadsUp listens through your laptop mic while you wear headphones. When it hears a **knock, doorbell, alarm, siren, or car horn**, it pauses your music and shows you what it heard.

Built for the **ADC ML Bootcamp Demo Day** by Abhin, Ashrith, Pranav, and Deepak.

---

## Why

Noise-cancelling headphones are great for focus, but they also block the sounds you can't afford to miss: someone at your door, an alarm going off, a car horn while you're walking. HeadsUp is for **students who study with headphones on**, and could also help **Deaf and hard-of-hearing** people.

---

## How it works

```
Mic (browser)  ──►  FastAPI backend  ──►  YAMNet  ──►  Our MLP  ──►  2-in-a-row rule  ──►  Alert
1 s of audio        POST /predict         1,024-number   5 sounds +    same sound in 2       pause music
every 0.5 s         mono, 16 kHz          fingerprint    background    chunks in a row       + pop-up
```

1. **Listen:** the website records 1 second of audio every half second and sends it to the backend.
2. **Fingerprint:** [YAMNet](https://tfhub.dev/google/yamnet/1), a sound model Google pretrained on ~2 million YouTube clips, turns each ~1-second window into 1,024 numbers that describe the sound. YAMNet stays frozen; we don't retrain it.
3. **Decide:** our own neural network (an MLP with 256 hidden units) reads that fingerprint and outputs a probability for each class: `background`, `car_horn`, `clock_alarm`, `door_wood_knock`, `doorbell`, `siren`.
4. **Confirm:** the app only alerts when the **same sound** is above the confidence threshold in **two chunks in a row**. Real alarms last longer than a single window, while random flukes usually don't, so this rule cuts false alarms by more than half.
5. **Alert:** the music pauses and a pop-up shows what it heard.

This is **transfer learning**: YAMNet already knows how to "hear," so we only had to train the small decision layer on top with a few thousand clips.

---

## Results

All numbers are on a **held-out test set of 850 clips** that was locked away during development and run **once**, after every setting was chosen on the validation set.

| Model | Macro F1 | Accuracy | False alarms (of 576 background clips) |
|---|---|---|---|
| Always guess "background" | 0.135 | 0.678 | 0 (0.0%) |
| YAMNet as-is, no training (zero-shot) | 0.607 | 0.821 | 23 (4.0%) |
| YAMNet clip average + logistic regression | 0.767 | 0.846 | 66 (11.5%) |
| HeadsUp v1 | 0.744 | 0.854 | 23 (4.0%) |
| **HeadsUp v2 (final)** | **0.810** | **0.874** | **11 (1.9%)** |

**Per class (v2, threshold 0.9):**

| Class | Precision | Recall | F1 | Test clips |
|---|---|---|---|---|
| background | 0.86 | 0.98 | 0.91 | 576 |
| car_horn | 0.96 | 0.70 | 0.81 | 69 |
| clock_alarm | 0.89 | 1.00 | 0.94 | 8 |
| door_wood_knock | 0.87 | 0.63 | 0.73 | 65 |
| doorbell | 0.92 | 0.57 | 0.71 | 21 |
| siren | 0.97 | 0.62 | 0.76 | 111 |

**Why macro F1 instead of accuracy?** About two-thirds of the test clips are background, so a model that always says "background" scores 68% accuracy while catching zero alerts. Macro F1 averages every class equally, so missing doorbells is penalized as much as missing background.

**How to read this:** when HeadsUp alerts, it's right about 91% of the time (macro precision). Its main weakness is recall: at the reported threshold it misses about 1 in 4 alert clips, almost always by calling them background. We tuned it to be careful so it doesn't interrupt you constantly. The app defaults to a slightly lower threshold (0.8) so it catches more.

---

## Data

We combined four public datasets (~6,500 clips total):

| Dataset | What we used |
|---|---|
| [ESC-50](https://github.com/karolpiczak/ESC-50) | door knock, clock alarm, car horn, siren + 12 everyday sounds as background |
| [FSD50K](https://zenodo.org/record/4060432) (eval + dev) | doorbell, knock, siren, car horn + 2,500 background clips |
| [UrbanSound8K](https://urbansounddataset.weebly.com/urbansound8k.html) | car horn, siren + 1,050 background clips (AC, kids, dogs, drilling, engines, jackhammer, street music) |

**Background** is everything that should *not* trigger an alert, deliberately including hard look-alikes (footsteps vs. knocks, clock ticking vs. alarms).

### Train / validation / test split (no data leakage)

- **ESC-50:** official folds. Folds 1–3 train, 4 validation, 5 test. These folds keep clips cut from the same recording together.
- **UrbanSound8K:** official folds. Folds 1–8 train, 9 validation, 10 test.
- **FSD50K:** stratified 70 / 15 / 15 split by clip (`random_state=42`).
- Every split is done **by clip before cutting clips into 1-second windows**, so windows from one recording never appear on both sides.
- The feature scaler is fit on training data only (inside an sklearn `Pipeline`).
- Thresholds and model choices were made on validation. The test set was used **once**.

*Known limitation:* the FSD50K split is by clip, not by uploader, so similar recordings from the same Freesound user could appear in both train and test.

---

## Key design decisions

- **Train on the moment, not the clip.** A 20-second doorbell clip might contain only 1 second of doorbell, and averaging the whole clip drowns it out. For each alert clip, we use YAMNet's own scores to find the 3 windows where the sound actually happens, and train on those. Each background clip contributes 5 random windows. This also matches how the app listens (1-second chunks).
- **2-in-a-row rule.** Requiring the same sound in two consecutive windows cut validation false alarms from 36 to 16.
- **Dropped phone ring.** Ringtones sound like music, so they triggered on background audio. Your own phone already rings in your headphones anyway. A specific ringtone is a better fit for a future "teach a sound" feature.
- **More data, and more examples of "nothing."** Going from ~1,300 to ~4,100 training clips made the model more general but also more trigger-happy. Giving it 5 background windows per clip instead of 3 fixed that. Test F1 went from 0.74 to 0.81, and false alarms fell from 4.0% to 1.9%.
- **Things we tried that didn't help** (all measured on validation): mean + max pooling of windows, 24 MLP hyperparameter combinations, and lowering the siren/horn cap from 400 to 200.

---

## Limitations and next steps

| Limit today | Next step |
|---|---|
| Misses about 1 in 4 alerts on the test set | More varied training data; adjustable sensitivity |
| Only knows 5 sounds | "Teach a sound": record your own, matched by YAMNet fingerprint |
| Can't hear your name (YAMNet recognizes kinds of sound, not words) | A wake-word model trained on your name |
| Weaker at a distance and with loud noise near the mic | Train with added noise, echo, and lower volume |
| Tested on laptop mics only | Test across phones and earbuds |
| Website that sends audio to a local server | Phone app running the model on-device |

---

## Repository structure

```
HeadsUp/
├── backend/
│   ├── app/
│   │   ├── main.py          # FastAPI server: POST /predict
│   │   └── predict.py       # loads YAMNet + our model, predict_window(), AlertTracker (2-in-a-row)
│   └── models/
│       ├── headsup_model_v2.joblib   # final model (scaler + MLP, class names, threshold)
│       └── headsup_model_v1.joblib   # earlier model, kept as a backup
├── frontend/
│   ├── index.html           # the website
│   ├── app.js               # mic capture, sends audio to the backend, alerts + music pause
│   └── styles.css
├── ml/
│   └── notebooks/
│       └── HeadsUp_Model.ipynb   # full ML pipeline: data, baselines, YAMNet, experiments, final test
└── docs/
    └── MODEL_HANDOFF.md     # how the backend uses the model
```

---

## Setup

**Requirements:** Python 3.11+, Chrome (or another modern browser), and a microphone.

```bash
git clone https://github.com/Ashr08/HeadsUp.git
cd HeadsUp
python -m venv venv
source venv/bin/activate          # Windows: venv\Scripts\activate
pip install fastapi uvicorn python-multipart tensorflow tensorflow-hub librosa soundfile joblib numpy scikit-learn==1.6.1
```

> ⚠️ `scikit-learn` must be **1.6.1**, the version the model was saved with. Other versions may fail to load the `.joblib` file.

YAMNet is downloaded automatically from TensorFlow Hub the first time the backend starts (needs internet once).

---

## Running the app

**1. Start the backend** (from the repo root):

```bash
uvicorn backend.app.main:app --reload --port 8000
```

Check it's running: open <http://localhost:8000/docs>.

**2. Start the frontend** (in a second terminal):

```bash
cd frontend
python -m http.server 5500
```

Then open <http://localhost:5500> in Chrome, allow microphone access, and press start.

**3. Try it:** play some music, then knock on the desk near the laptop. The music should pause and a pop-up should say "Door knock."

> Everything runs locally on one laptop, so no internet is needed after setup.

---

## Testing the model on an audio file

```bash
python backend/app/predict.py path/to/some_clip.wav
```

This prints the top sound every 0.5 seconds and shows when an alert would fire.

---

## Reproducing the model

Open `ml/notebooks/HeadsUp_Model.ipynb` in Google Colab. The notebook walks through the full pipeline in order:

1. Load ESC-50, build the class list, split by official folds
2. Baselines: majority class, MFCC + logistic regression
3. YAMNet embeddings + logistic regression vs. MLP
4. Adding FSD50K and UrbanSound8K
5. Experiments: mean+max pooling, hyperparameter tuning, window-level training, 2-in-a-row rule, dropping phone ring, v2 data fixes
6. Final test set evaluation (run once)

The FSD50K and UrbanSound8K downloads are large (~25 GB total), so the notebook saves the selected clips and YAMNet windows to Google Drive.

---

## Team

| | Role |
|---|---|
| **Abhin** | ML: data pipeline, baselines, YAMNet + MLP, experiments, evaluation |
| **Ashrith** | Backend: FastAPI server, model integration, connecting the model to the website |
| **Pranav & Deepak** | Frontend: the website, listening, alerts, music, and settings |

---

## Acknowledgements

- **YAMNet:** Google, via TensorFlow Hub (Apache 2.0)
- **ESC-50:** K. J. Piczak, "ESC: Dataset for Environmental Sound Classification," 2015 (CC BY-NC)
- **FSD50K:** E. Fonseca et al., "FSD50K: An Open Dataset of Human-Labeled Sound Events," 2022 (Creative Commons licenses per clip)
- **UrbanSound8K:** J. Salamon, C. Jacoby, J. P. Bello, "A Dataset and Taxonomy for Urban Sound Research," 2014 (CC BY-NC 3.0)

Datasets are not included in this repository. See the links above to download them.
