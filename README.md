# JARVIS — voice-first desktop assistant

A JARVIS-style assistant for Windows: a full-screen HUD, natural voice conversation, real
Three.js holographic scenes, local or cloud speech recognition, speaker verification, and a choice
of cloud (Groq) or fully offline (Ollama) language models.

Built with **Electron + TypeScript**, **Three.js**, **whisper.cpp**, and **Pocket TTS**.

> This repository contains the source for the **"Jarvis Second"** build. It installs and stores its
> data under its own name (`Jarvis Second`, `%APPDATA%\Jarvis-Second`) so it can sit next to another
> copy of Jarvis without sharing settings. The code itself is the same assistant.

---

## Highlights

- **Full-screen dashboard** — clock, date and weather, live CPU / memory / disk / uptime / power
  panels, an animated reactor core, conversation log and activity feed.
- **Voice conversation** — push-to-talk or hands-free, with barge-in while Jarvis speaks.
- **3D holographic scenes** — ask for geometry in plain English; orbit, edit, paint and save scenes.
- **Import real models** — GLB, glTF and FBX, with PBR textures and optional rigged-suit isolation.
- **Launch apps and Windows settings** — only the apps and actions you explicitly allow.
- **Local speaker verification** — enroll your voice; other speakers are rejected before audio is
  transcribed or sent anywhere.
- **Online or offline** — Groq in the cloud, Ollama on your PC, or Auto (cloud with local fallback).
- **Natural voice output** — Microsoft Edge neural voices, Windows SAPI voices, or an optional
  offline cloned voice powered by Pocket TTS.
- **Floating orb mode** — collapse the dashboard to a small always-on-top sphere.

---

## Requirements

| | |
|---|---|
| OS | Windows 10 or 11, 64-bit |
| Disk | ~500 MB for the app, plus optional speech/AI models |
| GPU | Any DirectX 11-capable GPU (Three.js / WebGL) |
| Internet | Needed for cloud AI, cloud transcription and Edge voices. **Not** needed in fully offline mode. |
| Node.js | Only for building from source (Node 20 or newer) |

No API keys ship with this repository. You add your own key in Settings, or use a local model.

---

## Install

### Option A — prebuilt Windows build (recommended)

1. Open the [Releases](../../releases) page.
2. Download the latest **`Jarvis-Second-Setup-*.exe`** (installer) or
   **`Jarvis-Second-*-portable.exe`** (no installation).
3. Run it. The build is **not code-signed**, so Windows SmartScreen may show
   *"Windows protected your PC"*. Choose **More info → Run anyway** if you trust the download.

The installer is per-user and does not need administrator rights. It creates a desktop shortcut.

### Option B — one-command install script

From a clone of this repository:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

`install.ps1` will:

- find the latest GitHub release and run its installer, **or**
- if no release asset is available, build the app from source with Node.js and install it to
  `%LOCALAPPDATA%\Programs\Jarvis Second` with a desktop shortcut.

Useful switches:

```powershell
.\install.ps1 -Portable        # install the portable build instead of the setup EXE
.\install.ps1 -Build           # skip the download and build from source
.\install.ps1 -Models          # also download the optional sample 3D models
.\install.ps1 -ModelsOnly      # download only the models pack
.\install.ps1 -InstallDir "D:\Apps\Jarvis Second"
```

### Option C — run from source

```powershell
npm ci
npm start          # build and launch
npm run typecheck  # type-check only
npm run dist       # build the installer + portable EXE into release\
```

---

## First run

1. **Speech engine** — on first launch a banner offers to install the local speech engine.
   Click **Install now** (also under *Settings → About*). This downloads whisper.cpp and the
   `base.en` model into `%APPDATA%\Jarvis-Second\whisper`. You can later download the more accurate
   `small.en` model (~466 MB) from *Settings → Voice*.
2. **Voice profile** — *Settings → Voice → Enroll my voice*. Record three short samples with the
   microphone and room you normally use, then press **Test my voice**.
3. **AI** — *Settings → AI*:
   - **Cloud**: paste a Groq API key from [console.groq.com](https://console.groq.com) and press
     **Test cloud**.
   - **Offline**: press **Install Ollama + model** (downloads Ollama and `qwen2.5:3b`, about 2 GB).
   - **Auto**: cloud when a key exists, local when the cloud is unreachable.
4. **Permissions** — *Settings → Permissions*. Nothing is launchable until you allow it. Use the
   search box, then tick apps (or **Allow all shown**). System actions have their own switches.

---

## Keyboard shortcuts

| Action | Default |
| --- | --- |
| Talk / stop | `Ctrl+J` |
| Conversation mode on / off | `Ctrl+Shift+J` |
| Open settings | `Ctrl+Alt+J` |
| Toggle full screen | `F11` |
| Close a 3D scene or settings | `Escape` |

All shortcuts are global and changeable in *Settings → Hotkeys*. If another program already owns a
combo, Jarvis tries `Ctrl+Shift+Space`, then `Ctrl+Shift+H` and `Ctrl+Shift+L`, and tells you.

---

## What it can do

### Dashboard

The top bar shows the clock, date and weather. The left rail shows CPU, memory, storage, host,
uptime, power state, the environment panel and the optional camera feed. The centre holds the live
reactor orb, listening meter, waveform and quick actions. The right rail is the conversation with
**Export** and **Clear** buttons.

The orb changes colour with state: cyan on standby, teal while listening, violet while thinking, and
red if voice lock rejects a speaker. The activity list records every tool call, including 3D scene
changes.

### Voice

- Click the mic, press `Ctrl+J`, or enable *Always listening*.
- **Hands-free mode** (`Ctrl+Shift+J`) listens, answers, then listens again until you stop it or stay
  quiet for the configured timeout (30 seconds by default).
- **Barge in** by clicking the mic or pressing `Ctrl+J` while Jarvis is speaking.
- Say “turn off”, “stop listening”, “goodbye” and similar phrases to end hands-free mode by voice.

### 3D scenes

Ask for a scene in plain English and Jarvis renders real Three.js geometry over the HUD:

- **Create** — “show me a 3D cube”, “render a red torus and a blue sphere”.
- **Modify** — “make it red”, “add a sphere”, “spin faster”, “move it up”, “zoom in”.
- **Save / load** — “save this scene as Iron Man”, “load the scene Iron Man”.
- **Close** — `Escape`, the close button, or “close the scene”.

Common commands are parsed locally in the renderer, so they work instantly and even when both the
cloud model and Ollama are unavailable. Scenes are stored as JSON under
`%APPDATA%\Jarvis-Second\scenes` and can hold up to 160 objects.

Drag to orbit, scroll to zoom, click an object to select it, and switch **Orbit** / **Wireframe**.
The viewer exposes the current scene to the model, so follow-ups like “make it metallic” refer to
what is on screen.

#### Importing real models

Press **Import 3D** in the viewer to choose a `.glb` (recommended, single file), a self-contained
`.gltf`, or an `.fbx`. Files are copied to `%APPDATA%\Jarvis-Second\models` and streamed to the
viewer through the local `jarvis-model://` protocol, with PBR textures, shadows and automatic camera
framing.

Folder-based downloads (model + `textures/`, e.g. a Sketchfab zip or Substance Painter export) work
too: extract the whole download into `%APPDATA%\Jarvis-Second\models\<name>\` and the folder appears
as one model.

> **3D models are not part of the source repository.** Models you import stay on your machine. If
> you publish screenshots or recordings that include a third-party model, check that model's licence
> first — many marketplace assets are licensed for personal use only.

#### Optional sample models

The [**3D Models Pack**](../../releases/tag/models-v1.0.0) contains the Iron Man suit and BMW M4
used in the demos (about 190 MB zipped, ~198 MB unpacked). Install it with:

```powershell
.\install.ps1 -Models
```

or download `jarvis-models-pack-v1.zip` from that release and extract `iron-man\` and `BMW-M4\`
into `%APPDATA%\Jarvis-Second\models\`. Then say **"show me the Iron Man suit"** or
**"display the BMW car"**.

These assets are third-party material provided for personal use with this project. They may be
subject to the original authors' licences and to trademark rights (Marvel / BMW); do not
redistribute them commercially.

#### Suit sections and repainting

For rigged (skinned) models, Jarvis can isolate a section — hands, legs, torso, helmet, arms, boots —
by ghosting the rest of the mesh. The **Isolate** strip under the hologram does the same thing with
the mouse. For armoured models, “make it gold” or “paint the car red” repaints the body shell while
leaving glass, tyres, chrome and lights alone. Colours and isolation state are saved with the scene.

### Apps, folders and system actions

- “Open the calculator”, “launch Discord” — only apps ticked in *Settings → Permissions*.
- “Open Bluetooth settings”, “show my display settings”.
- Volume, mute, web search, notes, lock the PC — each gated by a permission.
- Named browsers: Chrome, Edge, Firefox, Brave. Without a name, the default browser is used.

### Orb mode

*Settings → General → On-screen mode* can collapse the dashboard to a floating sphere. Click to
talk, double-click to open the dashboard, drag to move, right-click for a menu. Captions appear next
to the orb while you or Jarvis are speaking.

### Closing

Clicking the close button can keep the orb, close completely, or ask each time
(*Settings → General → When I click close*). `Ctrl+J` or the tray icon brings Jarvis back.

---

## AI providers

### Groq (cloud)

Jarvis speaks the OpenAI-compatible API, so any compatible endpoint works, but Groq is the default.
Add your key in *Settings → AI*. The key is encrypted with Windows DPAPI (`safeStorage`) and is
never sent to the renderer or written to disk in plain text.

Model IDs change over time. *Settings → AI → Load models* asks your key which models are available
right now and shows a picker. If a saved model is rejected, Jarvis retries with the current default.

### Ollama (offline)

*Settings → AI → Install Ollama + model* downloads Ollama and the default `qwen2.5:3b` model. You
can also install Ollama yourself and pull a different model, then select it in Settings.

---

## Speech

### Output

*Settings → Voice → Speech output*:

- **Microsoft Edge neural** — natural online voices. The default **Ryan** (`en-GB-RyanNeural`,
  British male) is the closest match to JARVIS. Requires internet; falls back to a Windows voice.
- **Windows system voices** — offline SAPI voices. A clean Windows install usually ships only
  David/Mark/Zira (en-US). *Add Windows voices* opens the Windows speech settings.
- **Cloned voice (optional)** — Pocket TTS running locally in a small Python environment. This
  feature is **not bundled**: it uses your own reference clip at
  `%APPDATA%\Jarvis-Second\voices\jarvis-reference.wav` plus the Pocket TTS weights and Python
  environment you install yourself. No voice model or reference audio is included in this repo.

### Input

*Settings → Voice → Transcription*:

- **Auto** — cloud transcription when a key is configured, local whisper.cpp as fallback.
- **Cloud** — Groq `whisper-large-v3-turbo`. Better with accents; the clip is uploaded to your
  configured provider.
- **Local** — whisper.cpp on this PC. The optional `small.en` model is a large accuracy jump.

All modes strip spoken stop phrases and apply the wake word before text reaches the language model.

---

## Privacy and security

- **No secrets in this repository.** API keys, voice samples, settings and memories are created
  locally on first run and are never committed.
- Audio is recorded only while listening and is deleted after transcription.
- The Groq key is encrypted with Windows DPAPI and never exposed to the renderer.
- In **Offline** mode no audio or text leaves the machine. In **Auto** and **Cloud** modes the audio
  clip is sent to your configured provider for transcription; only the resulting text goes to the
  language model.
- The camera feed is never recorded or uploaded. It exists only in the renderer while enabled and is
  released when you turn it off.
- Voice lock uses MFCC statistics and cosine similarity. It is a useful convenience gate against
  friends, TV audio and background chatter, **not** bank-grade biometrics.
- Builds are unsigned. Verify that you downloaded them from this repository's Releases page.

### Where your data lives

Everything is under `%APPDATA%\Jarvis-Second`:

| Path | Contents |
| --- | --- |
| `settings.json` | Preferences, permissions, encrypted API key |
| `memory.json` | Long-term notes Jarvis was asked to remember |
| `notes.md` | Notes written by voice |
| `scenes\` | Saved 3D scenes (JSON) |
| `models\` | Imported 3D models and textures |
| `whisper\` | whisper.cpp binary and speech models |
| `voices\` | Your voice reference clip (if you use the cloned voice) |
| `pocket-tts\` | Pocket TTS config and weights (if installed) |
| `tts-venv\` | Python environment for Pocket TTS (if installed) |
| `logs\` | Diagnostic logs |

Delete that folder to reset Jarvis completely.

---

## Troubleshooting

**Windows shows “Windows protected your PC”.**
The build is unsigned. Choose *More info → Run anyway*, or build from source yourself.

**A hotkey does nothing.**
Another program owns the combo (AMD Radeon Software is a known offender for `Ctrl+Shift+J`). Check
*Settings → Hotkeys*; Jarvis reports the fallback it selected. Free the combo and press **Reset**.

**Speech engine install fails.**
Run `npm run setup:whisper`, or install whisper.cpp manually and place it with the model in
`%APPDATA%\Jarvis-Second\whisper`. Check *Settings → About* for the detected path.

**Ollama is not detected.**
Open Ollama once so the service starts, then retry. You can also run `npm run setup:ollama`.

**3D models look black or textures are missing.**
Use a `.glb` where possible. For FBX, keep the texture files in a `textures/` folder next to the
model, and avoid paths with unusual characters.

**Nothing happens when I say “open …”.**
Check *Settings → Permissions*. Apps must be explicitly allowed.

Logs are in `%APPDATA%\Jarvis-Second\logs`.

---

## Development

```powershell
npm ci
npm start            # build + launch
npm run dev          # rebuild on change
npm run typecheck    # TypeScript
npm run icon         # regenerate resources/icon.png and build/icon.ico
npm run dist         # Windows installer + portable EXE in release\
npm run setup:whisper
npm run setup:ollama
```

### Project layout

```
src/main/            Electron main process
  actions/           app discovery/launching, Windows actions
  audio/             WAV, whisper.cpp runner, cloud STT, speaker embeddings, TTS
  llm/               OpenAI-compatible client, tools, agent loop
  telemetry.ts       CPU/memory/disk/uptime/power and weather
  scenes.ts          3D scene persistence and sanitisation
  models.ts          model import, texture discovery, glTF baking
src/preload/         contextBridge API (no Node in the renderer)
src/renderer/        HUD, mic capture + VAD, TTS, Three.js scene viewer
src/shared/          Types and shared model definitions
scripts/             Installers, icon generation, Pocket TTS worker
build.mjs            esbuild bundle config
```

### Model tools

Only these tools are exposed to the language model, and each checks permissions first:

`open_app`, `list_apps`, `open_settings`, `set_volume`, `change_volume`, `mute`, `open_url`,
`search_web`, `write_note`, `remember`, `get_time`, `lock_pc`, `show_3d_scene`, `update_3d_scene`,
`save_3d_scene`, `load_3d_scene`, `close_3d_scene`.

---

## Contributing

Issues and pull requests are welcome. Please do not commit API keys, voice samples, personal
settings, or third-party 3D assets you do not have the right to redistribute.

---

## Licence

MIT — see [LICENSE](LICENSE).

## Disclaimer

This is an unofficial fan project. It is not affiliated with, endorsed by, or sponsored by Marvel,
Disney, or any other rights holder. “JARVIS”, “Iron Man” and related names are used descriptively to
refer to the style of assistant this project imitates. Third-party models, voices and trademarks
remain the property of their respective owners.
