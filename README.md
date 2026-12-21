# Simple DAW

**A local-first, AI-first multitrack audio workspace** — plain files on disk, zero cloud, zero dependencies, zero plug-in walls.

The musician records takes, chooses phrases, arranges clips, and judges the result by ear. AI agents and project-local Python scripts handle technical cleanup, EQ, mixing, and DSP behind the scenes — always non-destructively, with aligned A/B listening and one-step undo.

![Simple DAW Audio Workspace](docs/workspace-screenshot.png)

*(Note: UI labels inside `workspace.html` are currently in Spanish; documentation and code comments are in English.)*

---

## Quick Start

Requires **Python 3.10+** and a modern desktop browser (Chrome / Chromium / Edge). No `pip install`, no `npm install`, and no build step required.

```sh
git clone https://github.com/lout33/simple-daw-ai.git
cd simple-daw-ai
python3 workspace_server.py --open
```

On macOS you can also double-click [Simple-DAW.command](Simple-DAW.command).

Open `http://127.0.0.1:8096/` to browse projects in `projects/` (or pass `--projects /path/to/folder`). Use `/workspace.html` for a blank session, or drag audio files directly onto the timeline. You can also open [workspace.html](workspace.html) directly in Chrome/Chromium using the browser's File System Access API without starting the Python server.

---

## Why Simple DAW?

Most DAWs pack hundreds of knobs, plug-in racks, and opaque binary formats in front of the musician. Simple DAW splits the workflow along a cleaner boundary ([product direction](docs/PRODUCT.md)):

| Surface | Responsibility |
| --- | --- |
| **Musician (Timeline)** | Record passes in a loop, audition and swipe takes, trim/align clips, read lyrics with clickable timestamps, and judge the sound in context. |
| **AI / Local Scripts** | Interpret mixing requests, run offline cleanup/EQ/compression/harmonies, and attach processed audio as labeled A/B takes without touching originals. |
| **Review** | Compare original vs. processed audio aligned at the same position (**A · Actual** / **B · Propuesta**, **Tomas**, or **Quick Mixes**), keep or undo in one step. |
| **Local Project** | Plain `project.json` + `assets/` + `scripts/` folder on disk with stable UUIDs, so humans and coding agents share one source of truth. |

---

## Features

### Multitrack Arrangement & Editing
- **Drop & place:** Drop WAV, MP3, M4A, FLAC, OGG, or AIFF files onto the timeline or an empty track.
- **Direct manipulation:** Drag clips across tracks, drag clip edges for crop-style trimming, click the ruler to seek, and drag the ruler to mark a cycle range.
- **Shortcuts:** `Space` play/pause · `C` toggle cycle · `R` record · `S` split clip · `Cmd/Ctrl+D` duplicate · `Backspace` delete · `Cmd/Ctrl+Z` / `Shift+Cmd/Ctrl+Z` undo/redo · `Cmd/Ctrl+S` save · `Cmd/Ctrl+O` project picker.
- **Tracks:** Click a track header to select the recording destination (`Up`/`Down` to switch); drag track names vertically or press `Option/Alt + Up/Down` to reorder; double-click or press `F2` to rename; per-track Volume, Pan, Mute, Solo; cycle track heights with `↕` or drag the sidebar divider to resize.
- **Clip audio:** Select one or more clips (drag empty space to box-select) and open **Audio** in the footer for gain (−60 to +24 dB) and linear fade-in/fade-out (up to 10 s). All edits are non-destructive.

### Recording, Pre-roll & Vocal Comping
- **Microphone recording:** On localhost, press `R` or click the red record button to capture mono WAV on the active track (excluded from backing while recording; use headphones — no speaker monitoring). `Space`/`R` stops and keeps; `Escape` cancels.
- **1234 Pre-roll:** Toggle **1234** in the transport for a 4-second pre-roll before punch-in (rolls backing audio from up to 4 seconds earlier, or plays a 1–4 click count-in when starting in silence).
- **Cycle & punch-over takes:** With Cycle on, `R` loops continuously on the audio clock and stores every pass in a take folder. Recording over existing audio — even with Cycle off — automatically merges overlapping sections into the same take picker without erasing surrounding tails.
- **Swipe comping (Tomas):** Open **Tomas** on any multi-take clip to inspect aligned passes, click a pass to select it, or drag across a phrase waveform to comp fragments together (fully undoable).

### Notes & Lyrics Pane
- Toggle the right-hand **Notas y letra** panel from the header to write Markdown lyrics, structure notes, and recording reminders stored directly inside `project.json`.
- Supports live line-by-line editing, raw Markdown **Fuente** mode, adjustable font size (`A−`/`A+`), and a resizable divider.
- **Clickable timestamps:** Writing `1:24.5` creates a seek button; writing a range like `1:20.0 – 1:36.0` sets the loop cycle and jumps straight to that section.

### Quick Mixes (A/B Switcher Bar)
- Projects can define custom mix preset groups in `project.json` under `mixes` (for example: *Full* / *Vocals Only* / *Instrumental*, or comparing vocal chains).
- Appears as a compact toolbar above the timeline with optional `1`–`9` hotkeys. Switching presets updates track mute/solo state atomically and supports Undo.

### AI & Project-Local Python Scripts
- **In-browser AI voice proposals:** An external agent can inspect the selected clip via `window.workspaceAgent.selection()` and propose reversible low-cut, 3 kHz presence, and level adjustments via `window.workspaceAgent.propose(...)`. The user auditions **A · Actual** vs **B · Propuesta** in sync before applying or discarding. See [docs/AGENT-API.md](docs/AGENT-API.md).
- **Offline DSP & mixing scripts (`projects/<song>/scripts/`):** Each saved project gets a `scripts/` directory. Song-specific `.py` scripts can import [workspace_helper.py](workspace_helper.py) (`WorkspaceProject`) to inspect tracks, render offline mixes, process audio with `ffmpeg` or Python DSP, attach processed audio as labeled A/B takes under **Tomas**, and save `project.json` atomically.
- **Live disk sync:** When a script updates `project.json` on disk, any open workspace tab detects the revision change and presents a non-blocking **Recargar** banner that reloads the project while preserving playhead and zoom.

### Project Storage & WAV Export
- Saves create a clean folder with `project.json`, `assets/` (used audio copies), and `scripts/`. Edits autosave after a brief pause; **Save As** copies non-hidden files in `scripts/` (skipping caches and symlinks) into the new folder.
- **Export WAV** renders stereo 44.1 kHz, 16-bit PCM through the last audible clip (or only the marked cycle range via the project menu), respecting mute, solo, trims, fades, pan, and gain. Silent or clipping mixes are rejected instead of silently distorted.

---

## Project Layout

| File | Purpose |
| --- | --- |
| [workspace_server.py](workspace_server.py) | Zero-dependency local HTTP server (`127.0.0.1:8096`), project catalog, atomic saves, and script sync API |
| [workspace.html](workspace.html) / [workspace.css](workspace.css) | Audio Workspace shell and styling |
| [workspace.js](workspace.js) | Timeline, playback engine, recording/pre-roll, take comping, AI voice review, Notes & Lyrics, and Quick Mixes |
| [workspace-files.js](workspace-files.js) | Project persistence, File System Access API, disk-sync watcher, and 44.1 kHz WAV export |
| [workspace-projects.js](workspace-projects.js) | Local project catalog modal and loopback save/load bridge |
| [workspace_helper.py](workspace_helper.py) | Reusable Python `WorkspaceProject` helper for project-local mixing/DSP scripts |
| [studio-core.js](studio-core.js) | Deterministic project validation, clip editing ops, and PCM16 WAV encoder |
| [studio-capture.js](studio-capture.js) / [capture-worklet.js](capture-worklet.js) | Shared-clock `AudioWorklet` microphone capture |
| [Simple-DAW.command](Simple-DAW.command) | macOS double-click launcher |

---

## Known Boundaries & Limits

- **Scope:** Local single-user tool served on loopback (`127.0.0.1`). Accounts, cloud sync, VST/AU plug-in hosting, and voice-bank management are intentionally out of scope.
- **Limits:** Up to 32 tracks, 10-minute timeline boundary, no audio time-stretching.
- **Recording:** Playback and capture share an audio clock, but microphone device latency is not yet calibrated. Always verify vocal alignment and mix quality by ear.

---

## Validation & Tests

All tests run against disposable synthetic fixtures — never user song folders.

```sh
# Python helper & workspace server script tests (Python 3.10+, no extra deps)
python3 -B -m unittest test_workspace_scripts -v

# Core clip-editing & validation unit tests (Node 22+, no npm install needed)
node --test test_studio_core.cjs test_clip_editing.cjs
```

Disposable browser test suites ([test_workspace_browser.js](test_workspace_browser.js), [test_workspace_projects.js](test_workspace_projects.js), [test_workspace_ux.js](test_workspace_ux.js), [test_workspace_gain.js](test_workspace_gain.js), [test_workspace_audio.js](test_workspace_audio.js), [test_workspace_recording.js](test_workspace_recording.js), [test_cycle_takes.js](test_cycle_takes.js)) verify live Web Audio rendering, recording/pre-roll, take comping, Quick Mixes, and project persistence against an isolated localhost server.

---

## Documentation

- [Product direction](docs/PRODUCT.md)
- [Agent & Python Script API](docs/AGENT-API.md)

---

## License

MIT — see [LICENSE](LICENSE).
