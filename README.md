# Simple DAW

**A local-first, AI-first multitrack audio workspace & studio** — plain files on disk, zero cloud, zero plug-in walls.

The musician records takes, chooses phrases, arranges clips, and judges the result by ear. AI agents and local scripts handle technical cleanup, EQ, mixing, and DSP behind the scenes — always non-destructively, with aligned A/B listening and one-step undo.

![Simple DAW Audio Workspace](docs/workspace-screenshot.png)

> **Two interfaces, one repo:**
> - **Audio Workspace** (`workspace.html`, port `8096`) — the primary AI-first multitrack recorder, vocal comping, lyrics/notes, quick-mix A/B, and Python-script workflow. *(UI labels are currently in Spanish; docs and code comments are in English.)*
> - **Classic Studio** (`studio.html`, port `8094`) — the earlier unified timeline combining audio, piano roll (MIDI), drums, local Basic Pitch melody extraction, SQLite saves, and an HTTP Agent API.

---

## Quick Start

Requires **Python 3.10+** and a modern desktop browser (Chrome / Chromium / Edge). No Python packages or build step are needed to run the Audio Workspace.

```sh
git clone https://github.com/lout33/simple-daw-ai.git
cd simple-daw-ai
python3 workspace_server.py --open
```

On macOS you can also double-click [Simple-DAW.command](Simple-DAW.command).

Open `http://127.0.0.1:8096/` to browse projects in `projects/` (or pass `--projects /path/to/folder`). Use `/workspace.html` for a blank session, or drag audio files directly onto the timeline.

To run the Classic Studio (audio + MIDI + drums):

```sh
python3 serve.py
# Open http://127.0.0.1:8094/
```

---

## Why Simple DAW?

Most DAWs pack hundreds of knobs, plug-in racks, and proprietary binary project formats in front of the musician. Simple DAW splits the work along a cleaner boundary ([product direction](docs/PRODUCT.md#ai-first-audio-workspace)):

| Surface | Responsibility |
| --- | --- |
| **Musician (Timeline)** | Record passes in a loop, audition and swipe takes, trim/align clips, read lyrics with clickable timestamps, and judge the sound in context. |
| **AI / Local Scripts** | Interpret mixing requests, run offline cleanup/EQ/compression/harmonies, and attach processed audio as labeled A/B takes without touching originals. |
| **Review** | Compare original vs. processed audio aligned at the same position (**A · Actual** / **B · Propuesta**, **Tomas**, or **Quick Mixes**), keep or undo in one step. |
| **Local Project** | Plain `project.json` + `assets/` + `scripts/` folder on disk with stable UUIDs, so humans and coding agents share one source of truth. |

---

## Audio Workspace (`workspace.html`, port 8096)

### Multitrack Arrangement & Editing
- **Drop & place:** Drop WAV, MP3, M4A, FLAC, OGG, or AIFF files onto the timeline or an empty track.
- **Direct manipulation:** Drag clips across tracks, drag clip edges for crop-style trimming, click the ruler to seek, and drag the ruler to mark a cycle range.
- **Shortcuts:** `Space` play/pause · `C` toggle cycle · `R` record · `S` split clip · `Cmd/Ctrl+D` duplicate · `Backspace` delete · `Cmd/Ctrl+Z` / `Shift+Cmd/Ctrl+Z` undo/redo · `Cmd/Ctrl+S` save · `Cmd/Ctrl+O` project picker.
- **Tracks:** Click header to select recording destination (`Up`/`Down` to move tracks); drag track names vertically or press `Option/Alt + Up/Down` to reorder; double-click or press `F2` to rename; per-track Volume, Pan, Mute, Solo; cycle track heights with `↕` or drag the sidebar divider to resize.
- **Clip audio:** Select one or more clips (drag empty space to box-select) and open **Audio** in the footer for gain (−60 to +24 dB) and linear fade-in/fade-out (up to 10 s). All edits are non-destructive.

### Recording, Pre-roll & Vocal Comping
- **Microphone recording:** On localhost, press `R` or click the red record button to capture mono WAV on the active track (excluded from backing while recording; use headphones — no speaker monitoring). `Space`/`R` stops and keeps; `Escape` cancels.
- **1234 Pre-roll:** Toggle **1234** in the transport for a 4-second pre-roll before punch-in (rolls backing audio from up to 4 seconds earlier, or plays a 1–4 click count-in when starting in silence).
- **Cycle & punch-over takes:** With Cycle on, `R` loops continuously on the audio clock and stores every pass in a take folder. Recording over existing audio — even with Cycle off — automatically merges overlapping sections into the same take picker without erasing surrounding tails.
- **Swipe comping (**Tomas**):** Open **Tomas** on any multi-take clip to view all aligned passes, click a pass to select it, or drag across a phrase waveform to comp fragments together (fully undoable).

### Notes & Lyrics Pane
- Toggle the right-hand **Notas y letra** panel from the header to write Markdown lyrics, structure notes, and recording reminders stored directly inside `project.json`.
- Supports live line-by-line editing, raw Markdown **Fuente** mode, adjustable font size (`A−`/`A+`), and a resizable divider.
- **Clickable timestamps:** Writing `1:24.5` creates a seek button; writing a range like `1:20.0 – 1:36.0` sets the loop cycle and jumps straight to that section.

### Quick Mixes (A/B Switcher Bar)
- Projects can define custom mix preset groups in `project.json` under `mixes` (for example: *Full* / *Vocals Only* / *Instrumental*, or comparing different vocal chains).
- Appears as a compact toolbar above the timeline with optional `1`–`9` hotkeys. Switching presets updates track mute/solo state atomically and supports Undo.

### AI & Project-Local Python Scripts
- **In-browser AI voice proposals:** An external agent can read the active clip via `window.workspaceAgent.selection()` and propose reversible low-cut, 3 kHz presence, and level adjustments via `window.workspaceAgent.propose(...)`. The user auditions **A · Actual** vs **B · Propuesta** in sync before applying or discarding. See [docs/AGENT-API.md](docs/AGENT-API.md#audio-workspace-on-port-8096).
- **Offline DSP & mixing scripts (`projects/<song>/scripts/`):** Each saved project automatically gets a `scripts/` directory. Song-specific `.py` scripts can import [workspace_helper.py](workspace_helper.py) (`WorkspaceProject`) to inspect tracks, render offline mixes, process audio with `ffmpeg` or Python DSP, attach processed results as labeled A/B takes under **Tomas**, and save `project.json` atomically.
- **Live disk sync:** When a script updates `project.json` on disk, any open workspace tab detects the revision change and displays a non-blocking **Recargar** banner that reloads the project while preserving playhead and zoom.

### Project Storage & WAV Export
- Saves create a clean folder containing `project.json`, `assets/` (used audio copies), and `scripts/`. Edits autosave after a brief pause; **Save As** copies non-hidden files in `scripts/` (skipping caches and symlinks) into the new folder.
- You can also open [workspace.html](workspace.html) directly in Chrome/Chromium using the File System Access API without the Python server.
- **Export WAV** renders stereo 44.1 kHz, 16-bit PCM through the last audible clip (or only the marked cycle range via the project menu), respecting mute, solo, trims, fades, pan, and gain. Silent or clipping mixes are rejected instead of silently distorted.

---

## Classic Unified Studio (`studio.html`, port 8094)

The original unified studio combines audio tracks, a continuously scrollable piano roll (MIDI), and a 16-step drum sequencer on one shared clock:

- **Audio, Piano & Drums:** Import local audio or multi-track Type 0/1 `.mid` files (preserving tempo maps and per-file track colors), edit notes/drums with built-in deterministic synth voices, and export selected piano regions back to Type 0 MIDI ([docs/MIDI-EXPORT.md](docs/MIDI-EXPORT.md)).
- **Shared local SQLite saves:** Sessions with embedded media persist to a local SQLite database via `serve.py` with optimistic revision checks and portable `.simpledaw` import ([docs/LOCAL-SAVES.md](docs/LOCAL-SAVES.md)).
- **MP3 & WAV Export:** Header exports active (heard) tracks as 128 kbps stereo MP3 (encoded locally with `ffmpeg`, e.g. `brew install ffmpeg`) or 44.1 kHz WAV.
- **Voice Recording & Local Melody Extraction:** Record up to 60 s with a 4-beat count-in, then optionally run Spotify's **Basic Pitch** locally in a Web Worker (no uploads) to convert a vocal phrase into editable piano notes with isolated original/notes comparison previews.
  ```sh
  # One-time build for optional local Basic Pitch melody extraction (Node.js required):
  npm ci
  npm run build:melody
  ```
  Generated assets in `vendor/melody/` are gitignored and rebuilt on demand.
- **HTTP Agent Command API:** Mirror the live session at `GET /api/session` and queue validated, undoable arrangement edits via `POST /api/command` ([docs/AGENT-API.md](docs/AGENT-API.md#original-studio-on-port-8094)).
- **Legacy single-purpose editors:** `/editor.html`, `/midi_editor.html`, and the 48 kHz CLI renderer (`timeline.py` + `requirements.txt`) remain available for reference.

---

## Known Boundaries & Limits

- **Scope:** Local single-user tool served on loopback (`127.0.0.1`). Accounts, cloud sync, VST/AU plug-in hosting, and voice-bank management are intentionally out of scope.
- **Hard limits:** 32 tracks, 10-minute timeline boundary, 4/4 meter in Classic Studio, 80 MB audio budget in Classic Studio.
- **Audio & Recording:** No microphone latency compensation yet; no audio time-stretching; Classic Studio uses simple built-in synth voices; real-microphone timing and singing transcription accuracy should always be verified by ear.

---

## Validation & Tests

All tests run against disposable synthetic fixtures — never user song folders.

```sh
# Core JavaScript & MIDI/melody unit tests (83 tests, Node 22+)
npm test

# Audio Workspace helper & server script tests (Python 3.10+, no extra deps)
python3 -B -m unittest test_workspace_scripts -v

# Studio HTTP, audio upload, melody server & MP3 export tests (ffmpeg required for MP3)
python3 -B -m unittest test_melody_server test_export_mp3 test_midi_audio test_midi_projects -v
```

For the legacy CLI renderer tests (`test_standalone.py`), install `requirements.txt` in a virtual environment first:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -B -m unittest test_standalone -v
```

Disposable browser test suites (`test_workspace_browser.js`, `test_workspace_projects.js`, `test_workspace_ux.js`, `test_workspace_gain.js`, `test_workspace_audio.js`, `test_workspace_recording.js`, `test_cycle_takes.js`) verify live Web Audio rendering, recording/pre-roll, take comping, and project persistence against an isolated localhost server. See [docs/VALIDATION.md](docs/VALIDATION.md) and [docs/RECORDING-REVIEW.md](docs/RECORDING-REVIEW.md) for historical test passes and limits.

---

## Documentation

- [Product direction & history](docs/PRODUCT.md)
- [Agent & Python Script API](docs/AGENT-API.md)
- [Local saves & storage](docs/LOCAL-SAVES.md)
- [MIDI export details](docs/MIDI-EXPORT.md)
- [Recording review & browser runner](docs/RECORDING-REVIEW.md)
- [Validation log](docs/VALIDATION.md)
- [Voice integration lessons](docs/VOICE-LESSONS.md)
- [Extraction provenance](docs/EXTRACTION.md) & [source manifest](docs/source-manifest.json)
- [Interface mechanism notes](docs/inspiration/README.md)

---

## License

MIT — see [LICENSE](LICENSE).
