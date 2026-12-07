/* HeadsUp frontend prototype. The API routes below follow the hackathon team's FastAPI contract.
   Streaming sign-in needs separate Spotify/Apple OAuth setup; see README.md. */
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const API_KEY = "headsupApiBase";
let apiBase = localStorage.getItem(API_KEY) || "http://localhost:8000";
let listening = false;
let stream = null;
let audioContext = null;
let processor = null;
let muteGain = null;
let ring = new Float32Array(16000);
let ringCursor = 0;
let samplesSincePrediction = 0;
let filledSamples = 0;
let predictionBusy = false;
let lastAlertAt = 0;
let lastAlertSound = "";
let teachRecordStream = null;
let teachRecorder = null;
let teachChunks = [];
let activeRecordIndex = -1;
let customSamples = [];
let toastTimer;
let playlistDbPromise;
let playlistTracks = [];
let currentTrackId = null;
let currentTrackUrl = null;
let playlistPausedForAlert = false;
let playlistCoverUrls = [];
const settings = JSON.parse(localStorage.getItem("headsupSettings") || "{}");
const customNames = new Set();
const DEFAULT_THRESHOLDS = {alarm:78, knock:52, car_horn:88, dog_bark:58, glass_breaking:82};

// Navigation between the four pages shown in the design references.
function goTo(page) {
  $$(".page").forEach(section => section.classList.toggle("page-active", section.dataset.page === page));
  $$(".nav-item").forEach(button => button.classList.toggle("active", button.dataset.nav === page));
  history.replaceState(null, "", `#${page}`);
  window.scrollTo({top:0, behavior:"smooth"});
}
$$('[data-nav]').forEach(button => button.addEventListener("click", () => goTo(button.dataset.nav)));
$$('[data-go]').forEach(button => button.addEventListener("click", () => goTo(button.dataset.go)));

function showToast(message) {
  const toast = $("#toast"); toast.textContent = message; toast.classList.add("show");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.classList.remove("show"), 3000);
}
function normalizeBase(value) { return value.trim().replace(/\/+$/, ""); }
function api(path) { return `${apiBase}${path}`; }
async function checkBackend() {
  const status = $("#backendStatus");
  try {
    const response = await fetch(api("/health"), {signal:AbortSignal.timeout(2500)});
    if (!response.ok) throw new Error("Backend unavailable");
    const data = await response.json();
    status.classList.remove("offline"); status.querySelector("span").textContent = data.model ? `Backend connected · ${data.model}` : "Backend connected";
    $("#micPermission").innerHTML = '<span class="status-dot"></span> Microphone permission is requested when listening starts.';
    return true;
  } catch {
    status.classList.add("offline"); status.querySelector("span").textContent = "Backend offline";
    return false;
  }
}
checkBackend();

// Settings persist locally in this prototype; account sync requires the auth service.
function persistSettings() { localStorage.setItem("headsupSettings", JSON.stringify(settings)); }
$$('[data-setting]').forEach(input => {
  if (settings[input.dataset.setting] !== undefined) input.checked = settings[input.dataset.setting];
  input.addEventListener("change", () => { settings[input.dataset.setting] = input.checked; persistSettings(); });
});
$$('[data-sound-toggle]').forEach(input => {
  const key = `sound_${input.dataset.sound}`;
  if (settings[key] !== undefined) input.checked = settings[key];
  input.addEventListener("change", () => { settings[key] = input.checked; persistSettings(); });
});
$$('[data-threshold]').forEach(input => {
  const key = `threshold_${input.dataset.threshold}`;
  if (settings[key] !== undefined) input.value = settings[key];
  input.addEventListener("input", () => { settings[key] = Number(input.value); persistSettings(); });
});
const savedTheme = localStorage.getItem("headsupTheme") || "light";
$$('[name="theme"]').forEach(input => {
  input.checked = input.value === savedTheme;
  input.addEventListener("change", () => {
    if (!input.checked) return;
    localStorage.setItem("headsupTheme", input.value);
    const dark = input.value === "dark" || (input.value === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
    document.body.classList.toggle("dark", dark);
  });
});
if (savedTheme === "dark" || (savedTheme === "system" && matchMedia("(prefers-color-scheme: dark)").matches)) document.body.classList.add("dark");

// Provider buttons intentionally stop before authentication until OAuth credentials and callback routes exist.
const providerModal = $("#providerModal");
$$('.provider-connect').forEach(button => button.addEventListener("click", () => {
  const provider = button.dataset.provider;
  $("#providerModalTitle").textContent = `Connect ${provider === "spotify" ? "Spotify" : "Apple Music"}`;
  $("#providerModalText").textContent = `To sign in with ${provider === "spotify" ? "Spotify" : "Apple Music"}, the project needs registered developer credentials and a secure OAuth callback. The app should redirect you to the provider; it should never collect your music password.`;
  providerModal.showModal();
}));
$("#providerModalAction").addEventListener("click", () => providerModal.close());
$("#disconnectMusic").addEventListener("click", () => {
  $("#connectedPlayer").classList.add("hidden"); $("#providerGrid").classList.remove("hidden");
  showToast("Music service disconnected.");
});

// Local playlist uses the same in-page playback surface as connected music, with
// IndexedDB keeping uploaded audio available after closing or refreshing the tab.
const playlistAudio = $("#playlistAudio");
playlistAudio.volume = Number($("#playlistVolume").value);
function openPlaylistDb() {
  if (!("indexedDB" in window)) return Promise.reject(new Error("Browser storage is unavailable"));
  if (!playlistDbPromise) playlistDbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open("headsupPlaylist", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("tracks", {keyPath:"id"});
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return playlistDbPromise;
}
async function playlistTransaction(mode, action) {
  const db = await openPlaylistDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("tracks", mode);
    const request = action(transaction.objectStore("tracks"));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    transaction.onabort = () => reject(transaction.error);
  });
}
function readId3Text(bytes, start, end, encoding) {
  const view = bytes.subarray(start, end);
  try {
    if (encoding === 1) return new TextDecoder("utf-16").decode(view).replace(/\0+$/g, "").trim();
    if (encoding === 2) return new TextDecoder("utf-16be").decode(view).replace(/\0+$/g, "").trim();
    return new TextDecoder(encoding === 3 ? "utf-8" : "iso-8859-1").decode(view).replace(/\0+$/g, "").trim();
  } catch { return ""; }
}
function syncSafeInt(bytes, offset) { return (bytes[offset] << 21) | (bytes[offset+1] << 14) | (bytes[offset+2] << 7) | bytes[offset+3]; }
async function readMp3Metadata(file) {
  const bytes = new Uint8Array(await file.slice(0, Math.min(file.size, 4 * 1024 * 1024)).arrayBuffer());
  const metadata = {title:file.name.replace(/\.mp3$/i,""), artist:"Unknown artist", album:"Unknown album", cover:null, duration:0};
  if (bytes.length > 10 && String.fromCharCode(...bytes.subarray(0,3)) === "ID3") {
    const version = bytes[3], tagEnd = Math.min(bytes.length, 10 + syncSafeInt(bytes, 6));
    for (let offset=10; offset+10<=tagEnd;) {
      const frameId = String.fromCharCode(...bytes.subarray(offset, offset+4));
      if (!/^[A-Z0-9]{4}$/.test(frameId)) break;
      const frameSize = version >= 4 ? syncSafeInt(bytes, offset+4) : new DataView(bytes.buffer, bytes.byteOffset+offset+4, 4).getUint32(0, false);
      const start=offset+10, end=Math.min(tagEnd,start+frameSize);
      if (frameSize <= 0 || end <= start) break;
      if (["TIT2","TPE1","TALB"].includes(frameId)) {
        const value=readId3Text(bytes,start+1,end,bytes[start]);
        if(value) metadata[frameId==="TIT2"?"title":frameId==="TPE1"?"artist":"album"]=value;
      } else if(frameId==="APIC" && end-start>5) {
        const encoding=bytes[start], mimeEnd=bytes.indexOf(0,start+1);
        if(mimeEnd>0 && mimeEnd<end) {
          const imageType=String.fromCharCode(...bytes.subarray(start+1,mimeEnd)) || "image/jpeg";
          let cursor=mimeEnd+2;
          if(encoding===1 || encoding===2) { while(cursor+1<end && !(bytes[cursor]===0 && bytes[cursor+1]===0)) cursor+=2; cursor+=2; }
          else { while(cursor<end && bytes[cursor]!==0) cursor++; cursor++; }
          if(cursor<end) metadata.cover=new Blob([bytes.slice(cursor,end)],{type:imageType});
        }
      }
      offset=end;
    }
  }
  metadata.duration = await new Promise(resolve => {
    const url=URL.createObjectURL(file), probe=new Audio();
    probe.preload="metadata"; probe.onloadedmetadata=()=>{const duration=Number.isFinite(probe.duration)?probe.duration:0;URL.revokeObjectURL(url);resolve(duration);};
    probe.onerror=()=>{URL.revokeObjectURL(url);resolve(0);}; probe.src=url;
  });
  return metadata;
}
function formatTime(seconds) { if(!Number.isFinite(seconds)||seconds<0)return "0:00"; return `${Math.floor(seconds/60)}:${String(Math.floor(seconds%60)).padStart(2,"0")}`; }
function paintDockCover(cover) {
  const dockCover=$("#dockCover");
  if(currentCoverUrl) URL.revokeObjectURL(currentCoverUrl);
  currentCoverUrl=cover?URL.createObjectURL(cover):null;
  dockCover.innerHTML="";
  if(currentCoverUrl){const img=document.createElement("img");img.src=currentCoverUrl;img.alt="";dockCover.append(img);}
  else dockCover.textContent="♫";
}
function renderPlaylist() {
  playlistCoverUrls.forEach(url=>URL.revokeObjectURL(url)); playlistCoverUrls=[];
  const list = $("#playlistTracks"); list.replaceChildren();
  if (!playlistTracks.length) { list.innerHTML = '<p class="empty-inline">No tracks yet. Upload an MP3 to get started.</p>'; return; }
  playlistTracks.forEach(track => {
    const row = document.createElement("article"); row.className = `playlist-track-row${track.id === currentTrackId ? " current" : ""}`;
    const cover=document.createElement("div");cover.className="playlist-cover";
    if(track.cover){const img=document.createElement("img");img.src=URL.createObjectURL(track.cover);playlistCoverUrls.push(img.src);img.alt="";cover.append(img);}else cover.textContent="♫";
    const info = document.createElement("div"); info.className = "playlist-track-name";
    const name = document.createElement("strong"); name.textContent = track.name;
    const details = document.createElement("small"); details.textContent = `${track.artist || "Unknown artist"} · ${track.album || "Unknown album"}`;
    info.append(name, details);
    const duration=document.createElement("span");duration.className="playlist-duration";duration.textContent=formatTime(track.duration);
    const play = document.createElement("button"); play.type = "button"; play.textContent = track.id === currentTrackId && !playlistAudio.paused ? "Pause" : "Play";
    play.addEventListener("click", () => track.id === currentTrackId && !playlistAudio.paused ? playlistAudio.pause() : playPlaylistTrack(track.id));
    const remove = document.createElement("button"); remove.type = "button"; remove.textContent = "Remove"; remove.setAttribute("aria-label", `Remove ${track.name}`);
    remove.addEventListener("click", () => removePlaylistTrack(track.id));
    row.append(cover, info, duration, play, remove); list.append(row);
  });
}
async function loadPlaylist() {
  try {
    playlistTracks = await playlistTransaction("readonly", store => store.getAll());
    for(const track of playlistTracks) if(!track.artist || track.duration===undefined) { const meta=await readMp3Metadata(track.file); Object.assign(track,meta); await playlistTransaction("readwrite",store=>store.put(track)); }
    playlistTracks.sort((a,b) => a.title.localeCompare(b.title)); renderPlaylist();
    if(currentTrackId){const active=playlistTracks.find(track=>track.id===currentTrackId);if(active)refreshDock(active);}
  }
  catch { $("#playlistStorageNote").textContent = "This browser could not open local music storage."; }
}
let currentCoverUrl=null;
function refreshDock(track) { $("#playlistNowTitle").textContent=track.title;$("#playlistNowArtist").textContent=`${track.artist} · ${track.album}`;$("#playlistDuration").textContent=formatTime(track.duration);paintDockCover(track.cover); }
async function playPlaylistTrack(id) {
  try {
    const track = await playlistTransaction("readonly", store => store.get(id));
    if (!track) return;
    if (currentTrackUrl) URL.revokeObjectURL(currentTrackUrl);
    currentTrackId = id; currentTrackUrl = URL.createObjectURL(track.file); playlistAudio.src = currentTrackUrl;
    refreshDock(track);
    await playlistAudio.play(); renderPlaylist();
  } catch { showToast("Could not play this MP3 in your browser."); }
}
async function removePlaylistTrack(id) {
  try {
    await playlistTransaction("readwrite", store => store.delete(id));
    if (currentTrackId === id) { playlistAudio.pause(); playlistAudio.removeAttribute("src"); playlistAudio.load(); currentTrackId = null; if (currentTrackUrl) URL.revokeObjectURL(currentTrackUrl); currentTrackUrl = null; $("#playlistNowTitle").textContent = "Nothing playing"; $("#playlistNowArtist").textContent = "Choose a track from your playlist"; $("#playlistDuration").textContent="0:00";paintDockCover(null); }
    await loadPlaylist();
  } catch { showToast("Could not remove this track from local storage."); }
}
$("#playlistUpload").addEventListener("change", async event => {
  const files = [...event.currentTarget.files]; event.currentTarget.value = "";
  const mp3Files = files.filter(file => file.name.toLowerCase().endsWith(".mp3") || file.type === "audio/mpeg");
  if (mp3Files.length !== files.length) showToast("Only MP3 files can be added.");
  if (!mp3Files.length) return;
  try {
    for (const file of mp3Files) {
      const id = `${file.name}:${file.size}:${file.lastModified}:${crypto.randomUUID()}`;
      const metadata=await readMp3Metadata(file);
      await playlistTransaction("readwrite", store => store.put({id, name:metadata.title, title:metadata.title, artist:metadata.artist, album:metadata.album, cover:metadata.cover, duration:metadata.duration, size:file.size, file}));
    }
    await loadPlaylist(); showToast(`${mp3Files.length} MP3${mp3Files.length === 1 ? "" : "s"} added to your playlist.`);
  } catch { showToast("Could not save MP3 files. Browser storage may be full."); }
});
function syncPlaybackUi(){const playing=!playlistAudio.paused;$("#playlistPlayPause").setAttribute("aria-label",playing?"Pause":"Play");$("#playlistPlayPause use").setAttribute("href",playing?"#i-pause":"#i-play");renderPlaylist();}
playlistAudio.addEventListener("play", syncPlaybackUi);
playlistAudio.addEventListener("pause", syncPlaybackUi);
playlistAudio.addEventListener("timeupdate",()=>{const duration=playlistAudio.duration||0;$("#playlistElapsed").textContent=formatTime(playlistAudio.currentTime);$("#playlistSeek").value=duration?Math.round(playlistAudio.currentTime/duration*1000):0;});
playlistAudio.addEventListener("loadedmetadata",()=>{$("#playlistDuration").textContent=formatTime(playlistAudio.duration);});
playlistAudio.addEventListener("ended",()=>playNextTrack());
$("#playlistPlayPause").addEventListener("click",()=>playlistAudio.paused?playlistAudio.play().catch(()=>showToast("Choose a track to play.")):playlistAudio.pause());
$("#playlistPrevious").addEventListener("click",()=>playRelativeTrack(-1));
$("#playlistNext").addEventListener("click",()=>playNextTrack());
$("#playlistSeek").addEventListener("input",event=>{if(playlistAudio.duration)playlistAudio.currentTime=Number(event.target.value)/1000*playlistAudio.duration;});
function syncVolumeUi(){const muted=playlistAudio.volume===0;$("#volumeButton").setAttribute("aria-label",muted?"Volume muted":"Volume");$("#volumeButton use").setAttribute("href",muted?"#i-volume-muted":"#i-volume");$("#playlistVolume").value=String(playlistAudio.volume);}
$("#playlistVolume").addEventListener("input",event=>{playlistAudio.volume=Number(event.target.value);syncVolumeUi();});
$("#volumeButton").addEventListener("click",()=>{const control=$(".volume-control");const open=control.classList.toggle("open");$("#volumeButton").setAttribute("aria-expanded",String(open));});
document.addEventListener("click",event=>{const control=$(".volume-control");if(!control.contains(event.target)){control.classList.remove("open");$("#volumeButton").setAttribute("aria-expanded","false");}});
function playRelativeTrack(direction){if(!playlistTracks.length)return;const index=playlistTracks.findIndex(track=>track.id===currentTrackId);const next=(index+direction+playlistTracks.length)%playlistTracks.length;playPlaylistTrack(playlistTracks[next].id);}
function playNextTrack(){if(playlistTracks.length>1)playRelativeTrack(1);else{playlistAudio.currentTime=0;playlistAudio.pause();}}
loadPlaylist();

// Account UI: submits to an expected route but does not pretend signup works without a backend.
const signupModal = $("#signupModal");
$("#openSignup").addEventListener("click", () => signupModal.showModal());
$("#accountSettings").addEventListener("click", () => signupModal.showModal());
$("#signupForm").addEventListener("submit", async event => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  try {
    const response = await fetch(api("/auth/signup"), {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({name:form.get("name"), email:form.get("email")})});
    if (!response.ok) throw new Error();
    const data = await response.json();
    const name = data.name || form.get("name");
    $("#accountName").textContent = name; $("#accountChip").classList.remove("hidden"); $("#openSignup").classList.add("hidden");
    signupModal.close(); showToast("Account created.");
  } catch { showToast("Signup needs the /auth/signup backend route."); }
});

// Browser microphone capture: 16 kHz mono, 16-bit PCM WAV, 1 s overlapping windows to POST /predict.
function floatToWav(floatSamples, sampleRate = 16000) {
  const buffer = new ArrayBuffer(44 + floatSamples.length * 2);
  const view = new DataView(buffer);
  const writeText = (offset, text) => [...text].forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)));
  writeText(0, "RIFF"); view.setUint32(4, 36 + floatSamples.length * 2, true); writeText(8, "WAVE");
  writeText(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  writeText(36, "data"); view.setUint32(40, floatSamples.length * 2, true);
  let offset = 44;
  for (const sample of floatSamples) { const value = Math.max(-1, Math.min(1, sample)); view.setInt16(offset, value < 0 ? value * 32768 : value * 32767, true); offset += 2; }
  return new Blob([buffer], {type:"audio/wav"});
}
async function sendPrediction() {
  if (predictionBusy || !listening || filledSamples < 16000) return;
  predictionBusy = true;
  const frame = new Float32Array(16000);
  for (let i=0; i<16000; i++) frame[i] = ring[(ringCursor + i) % 16000];
  const data = new FormData(); data.append("audio", floatToWav(frame), "heads-up.wav");
  try {
    const response = await fetch(api("/predict"), {method:"POST", body:data});
    if (!response.ok) throw new Error(`Prediction request failed (${response.status})`);
    const result = await response.json(); renderPrediction(result);
  } catch (error) { showToast("Could not reach /predict. Check the backend URL."); console.warn(error); }
  finally { predictionBusy = false; }
}
function renderPrediction(result) {
  const all = result.all || {};
  $$(".confidence-row").forEach(row => {
    const name = row.dataset.sound; const raw = Number(all[name] ?? (result.top === name ? result.confidence : 0));
    const pct = Math.max(0, Math.min(100, raw <= 1 ? raw * 100 : raw));
    row.querySelector("b").textContent = `${Math.round(pct)}%`; row.querySelector(".bar-fill").style.width = `${pct}%`;
  });
  const sound = result.custom_match?.name || result.top;
  const confidence = Number(result.custom_match?.similarity ?? result.confidence ?? all[sound] ?? 0);
  const pct = confidence <= 1 ? confidence * 100 : confidence;
  const enabled = $(`[data-sound-toggle="${CSS.escape(sound)}"]`);
  const thresholdInput = $(`[data-threshold="${CSS.escape(sound)}"]`);
  const threshold = Number(thresholdInput?.value ?? DEFAULT_THRESHOLDS[sound] ?? 70);
  const isEnabled = enabled ? enabled.checked : customNames.has(sound);
  if (!sound || !isEnabled || pct < threshold || sound === "background") return;
  const now = Date.now();
  if (now-lastAlertAt < 5000 && sound === lastAlertSound) return;
  lastAlertAt = now; lastAlertSound = sound;
  const pretty = sound.replaceAll("_", " ").replace(/\b\w/g, char => char.toUpperCase());
  $("#alertSoundName").textContent = pretty;
  $("#alertConfidence").textContent = settings.showConfidence === false ? "Sound matched" : `${Math.round(pct)}% confidence`;
  if (settings.pauseMusic !== false) {
    playlistPausedForAlert = !playlistAudio.paused;
    if (playlistPausedForAlert) playlistAudio.pause();
    $("#alertModal").showModal();
  }
  else showToast(`${pretty} detected · ${Math.round(pct)}%`);
}
async function startListening() {
  if (!window.isSecureContext && location.hostname !== "localhost") { showToast("Microphone access needs HTTPS or localhost."); return; }
  try {
    const audioConstraints = {channelCount:1, echoCancellation:false, noiseSuppression:false, autoGainControl:false};
    if (settings.micDevice) audioConstraints.deviceId = {exact:settings.micDevice};
    stream = await navigator.mediaDevices.getUserMedia({audio:audioConstraints});
    audioContext = new (window.AudioContext || window.webkitAudioContext)({sampleRate:16000});
    if (audioContext.sampleRate !== 16000) console.warn("AudioContext is", audioContext.sampleRate, "Hz; browser may resample the input.");
    const source = audioContext.createMediaStreamSource(stream);
    processor = audioContext.createScriptProcessor(4096, 1, 1);
    muteGain = audioContext.createGain(); muteGain.gain.value = 0;
    ring = new Float32Array(16000); ringCursor = 0; filledSamples = 0; samplesSincePrediction = 0;
    processor.onaudioprocess = event => {
      if (!listening) return;
      const input = event.inputBuffer.getChannelData(0);
      for (let i=0; i<input.length; i++) {
        ring[ringCursor] = input[i]; ringCursor = (ringCursor + 1) % ring.length;
        filledSamples = Math.min(16000, filledSamples + 1); samplesSincePrediction++;
      }
      if (filledSamples >= 16000 && samplesSincePrediction >= 8000) { samplesSincePrediction = 0; sendPrediction(); }
    };
    source.connect(processor); processor.connect(muteGain); muteGain.connect(audioContext.destination);
    listening = true;
    $("#listenToggle").classList.add("listening"); $("#listenToggle").setAttribute("aria-pressed", "true"); $("#listenButtonText").textContent = "Stop listening";
    $("#listenStatus").classList.add("active"); $("#listenStatus").innerHTML = '<span class="status-dot"></span><span>Listening · microphone is on</span>';
    $("#micPermission").innerHTML = '<span class="status-dot"></span> Microphone access granted';
    await loadMicrophones();
  } catch (error) { showToast(error.name === "NotAllowedError" ? "Allow microphone access in your browser to start listening." : "Could not start microphone capture."); }
}
async function stopListening() {
  listening = false;
  if (processor) { processor.disconnect(); processor.onaudioprocess = null; processor = null; }
  if (muteGain) { muteGain.disconnect(); muteGain = null; }
  if (stream) { stream.getTracks().forEach(track => track.stop()); stream = null; }
  if (audioContext) { await audioContext.close(); audioContext = null; }
  $("#listenToggle").classList.remove("listening"); $("#listenToggle").setAttribute("aria-pressed", "false"); $("#listenButtonText").textContent = "Start listening";
  $("#listenStatus").classList.remove("active"); $("#listenStatus").innerHTML = '<span class="status-dot"></span><span>Listening is off · microphone is not active</span>';
}
$("#listenToggle").addEventListener("click", () => listening ? stopListening() : startListening());
$("#dismissAlert").addEventListener("click", async () => {
  $("#alertModal").close();
  if (playlistPausedForAlert && settings.resumeMusic !== false) {
    try { await playlistAudio.play(); } catch { showToast("Press Play to resume your music."); }
  }
  playlistPausedForAlert = false;
});

// Microphone selector for Settings.
async function loadMicrophones() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const select = $("#micDevice"); const chosen = select.value;
    select.innerHTML = '<option value="">Default microphone</option>';
    devices.filter(device => device.kind === "audioinput").forEach((device, i) => {
      const option = document.createElement("option"); option.value = device.deviceId; option.textContent = device.label || `Microphone ${i+1}`; select.append(option);
    });
    if (chosen) select.value = chosen;
  } catch {}
}
$("#micDevice").addEventListener("change", () => { settings.micDevice = $("#micDevice").value; persistSettings(); });
loadMicrophones();

// Settings: configurable backend URL.
$("#apiBaseInput").value = apiBase;
$("#saveApiBase").addEventListener("click", async () => {
  const value = normalizeBase($("#apiBaseInput").value);
  try { new URL(value); } catch { showToast("Enter a valid backend URL."); return; }
  apiBase = value; localStorage.setItem(API_KEY, apiBase); await checkBackend(); await loadCustomSounds(); showToast("Backend URL saved.");
});

// Custom sound UI and API routes from the team's plan.
function renderCustomSound(name) {
  const list = $("#customSoundsList");
  if (list.querySelector(".empty-inline")) list.innerHTML = "";
  const safe = name.replaceAll("_", " ");
  const row = document.createElement("article"); row.className = "custom-sound-row"; row.dataset.customSound = name;
  row.innerHTML = `<div class="sound-icon"><svg class="icon"><use href="#i-wave" /></svg></div><div class="sound-details"><strong></strong><small>Custom sound taught by you.</small></div><label class="switch"><input type="checkbox" checked><span></span></label><div class="sensitivity"><span>Low</span><input type="range" min="20" max="95" value="55" aria-label="${safe} sensitivity"><span>High</span></div><button class="custom-remove" aria-label="Remove custom sound"><svg class="icon"><use href="#i-trash" /></svg></button>`;
  row.querySelector("strong").textContent = safe;
  row.querySelector("input[type=checkbox]").addEventListener("change", event => { if(event.target.checked) customNames.add(name); else customNames.delete(name); });
  row.querySelector(".custom-remove").addEventListener("click", async () => {
    try { const response = await fetch(api(`/custom-sound/${encodeURIComponent(name)}`), {method:"DELETE"}); if (!response.ok) throw new Error(); row.remove(); customNames.delete(name); if (!$$(".custom-sound-row", list).length) list.innerHTML = '<p class="empty-inline">No custom sounds saved yet. Teach HeadsUp a sound that matters to you.</p>'; showToast("Custom sound removed."); }
    catch { showToast("Could not remove that sound from the backend."); }
  });
  list.append(row); customNames.add(name);
}
async function loadCustomSounds() {
  try {
    const response = await fetch(api("/sounds")); if (!response.ok) return;
    const data = await response.json();
    const list = $("#customSoundsList"); list.innerHTML = ""; customNames.clear();
    (data.custom || []).forEach(renderCustomSound);
    if (!(data.custom || []).length) list.innerHTML = '<p class="empty-inline">No custom sounds saved yet. Teach HeadsUp a sound that matters to you.</p>';
  } catch {}
}
loadCustomSounds();

function renderSamples() {
  const list = $("#sampleList"); list.innerHTML = "";
  for (let i=0; i<5; i++) {
    const blob = customSamples[i]; const row = document.createElement("div"); row.className = `sample-row ${blob ? "" : "record-sample"}`;
    row.innerHTML = `<span class="sample-number">${i+1}</span>${blob ? `<button class="sample-play" aria-label="Play recording ${i+1}"><svg class="icon"><use href="#i-play" /></svg></button><div class="sample-wave" aria-hidden="true"></div><span class="sample-duration">${Math.max(.1,blob.size/18000).toFixed(1)}s</span><button class="sample-remove" aria-label="Delete recording ${i+1}"><svg class="icon"><use href="#i-trash" /></svg></button>` : `<button class="record-button" data-record-index="${i}"><svg class="icon"><use href="#i-mic" /></svg> Record example</button><span class="sample-duration">${activeRecordIndex === i ? "Recording… click to stop" : ""}</span>`}`;
    if (blob) {
      const wave = row.querySelector(".sample-wave"); for (let j=0;j<42;j++){const bar=document.createElement("i");bar.style.height=`${4+Math.abs(Math.sin(j*2.17+i)*13)}px`;wave.append(bar);}
      row.querySelector(".sample-play").addEventListener("click", () => { const audio = new Audio(URL.createObjectURL(blob)); audio.play(); });
      row.querySelector(".sample-remove").addEventListener("click", () => { customSamples[i]=null; updateSampleProgress(); renderSamples(); });
    } else {
      row.querySelector("[data-record-index]").addEventListener("click", () => activeRecordIndex === i ? stopSampleRecording() : startSampleRecording(i));
    }
    list.append(row);
  }
  const count = customSamples.filter(Boolean).length;
  $("#sampleCount").textContent = `${count} of 5 samples recorded`;
  $("#saveCustomSound").disabled = count < 5 || !$("#soundName").value.trim();
}
function updateSampleProgress(){ $("#sampleCount").textContent = `${customSamples.filter(Boolean).length} of 5 samples recorded`; $("#saveCustomSound").disabled = customSamples.filter(Boolean).length < 5 || !$("#soundName").value.trim(); }
async function startSampleRecording(index) {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { showToast("Audio recording is not supported in this browser."); return; }
  try {
    teachRecordStream = await navigator.mediaDevices.getUserMedia({audio:true});
    teachChunks = []; activeRecordIndex = index;
    teachRecorder = new MediaRecorder(teachRecordStream);
    teachRecorder.ondataavailable = event => { if(event.data.size) teachChunks.push(event.data); };
    teachRecorder.onstop = () => {
      const blob = new Blob(teachChunks, {type:teachRecorder.mimeType || "audio/webm"});
      if(blob.size) customSamples[index] = blob;
      teachRecordStream?.getTracks().forEach(track => track.stop()); teachRecordStream = null; teachRecorder = null; activeRecordIndex = -1; updateSampleProgress(); renderSamples();
    };
    teachRecorder.start(); renderSamples();
    setTimeout(() => { if(teachRecorder?.state === "recording") stopSampleRecording(); }, 3000);
  } catch { activeRecordIndex = -1; showToast("Allow microphone access to record an example."); renderSamples(); }
}
function stopSampleRecording(){ if(teachRecorder?.state === "recording") teachRecorder.stop(); }
$("#soundName").addEventListener("input", updateSampleProgress);
$("#cancelTeach").addEventListener("click", () => { customSamples=[]; $("#soundName").value=""; renderSamples(); goTo("sounds"); });
$("#saveCustomSound").addEventListener("click", async () => {
  const name = $("#soundName").value.trim(); if(!name || customSamples.filter(Boolean).length<5) return;
  const form = new FormData(); form.append("name", name); customSamples.forEach(blob => form.append("clips", blob, "sample.webm"));
  const button=$("#saveCustomSound"); button.disabled=true; button.textContent="Saving…";
  try {
    const response = await fetch(api("/custom-sound"), {method:"POST",body:form});
    if (!response.ok) throw new Error();
    const data=await response.json(); renderCustomSound(data.saved || name.toLowerCase().replace(/\s+/g,"_")); customSamples=[]; $("#soundName").value=""; renderSamples(); goTo("sounds"); showToast("Custom sound saved.");
  } catch { showToast("Could not save sound. Check that POST /custom-sound is running."); }
  finally { button.textContent="Save custom sound"; updateSampleProgress(); }
});
renderSamples();

// If a mic was selected in Settings, pass it to the capture request.
const savedDevice = settings.micDevice;
if(savedDevice) $("#micDevice").value = savedDevice;
