# Simple DAW

[![Live Demo](https://img.shields.io/badge/Live%20Demo-Try%20in%20Browser-7c3aed?style=flat)](https://lout33.github.io/simple-daw-ai/)
[![License: MIT](https://img.shields.io/badge/License-MIT-a78bfa.svg)](LICENSE)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-38bdf8.svg)](workspace_server.py)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-4ade80.svg)](#quick-start)
[![Web Audio API](https://img.shields.io/badge/Engine-Web%20Audio%20API-f472b6.svg)](#features)

**A local-first, AI-first multitrack browser DAW (Digital Audio Workstation)** — zero cloud, zero dependencies, zero plug-in walls, plain files on disk.

**[▶ Try the Live Interactive Demo](https://lout33.github.io/simple-daw-ai/)** *(opens directly in your browser with a synthesized 4-track session — press Space to play, 1–4 for Quick Mixes, or Takes for A/B comping)*

Record vocal takes, swipe-comp phrases, arrange multitrack audio and MIDI (Piano Roll, 16-step Drum Grid, and `.mid` import/export), jump via clickable lyric timestamps, and compare mixes live in the browser — while AI coding agents and project-local Python/FFmpeg scripts handle cleanup, EQ, compression, DSP, and MIDI arrangement non-destructively behind the scenes with aligned A/B listening and one-step undo.

![Simple DAW Audio Workspace — Multitrack Timeline, Take Comping, Quick Mixes, and Notes & Lyrics](docs/workspace-screenshot.png)

---

## Quick Start

### Option 1: Paste into your AI Agent (Instant Setup)

Copy and paste this into **Claude Code, Codex, Antigravity, Cursor, or any coding agent**:

```text
Clone https://github.com/lout33/simple-daw-ai.git (if not already present), verify Python 3.10+ is installed, start `python3 workspace_server.py --open` in the background on http://127.0.0.1:8096/, and read AGENTS.md and docs/AGENT-API.md.

From now on, act as my local audio & mixing engineer for Simple DAW:
- Keep all edits non-destructive — never overwrite original files in assets/.
- Write song-specific DSP/mixing scripts in `projects/<song>/scripts/` using `workspace_helper.py` (`WorkspaceProject`) to inspect tracks, process audio (e.g. with FFmpeg), attach processed versions as labeled A/B takes under Takes, add clickable timestamps to `notes`, or set up `mixes` presets.
- Save `project.json` atomically so Simple DAW shows the Reload banner without losing my playhead or zoom.

Confirm when http://127.0.0.1:8096/ is running and ask me what audio or song we're working on.
```

### Option 2: Run Manually (Zero Dependencies)

Requires **Python 3.10+** and a modern desktop browser (Chrome / Chromium / Edge). No `pip install`, no `npm install`, and no build step required.

```sh
git clone https://github.com/lout33/simple-daw-ai.git
cd simple-daw-ai
python3 workspace_server.py --open
```

On macOS you can also double-click [Simple-DAW.command](Simple-DAW.command).

Open `http://127.0.0.1:8096/` to browse projects in `projects/` (or pass `--projects /path/to/folder`). Use `/workspace.html` for a blank session, or drag audio or MIDI (`.mid`) files directly onto the timeline. You can also open [workspace.html](workspace.html) directly in Chrome/Chromium using the browser's File System Access API without starting the Python server.

---

## Why Simple DAW?

Most DAWs pack hundreds of knobs, plug-in racks, and opaque binary formats in front of the musician. Simple DAW splits the workflow along a cleaner boundary ([product direction](docs/PRODUCT.md)):

| Surface | Responsibility |
| --- | --- |
| **Musician (Timeline)** | Record passes in a loop, arrange audio & MIDI clips (Piano Roll & Drum Grid), audition and swipe takes, trim/align clips, read lyrics with clickable timestamps, and judge the sound in context. |
| **AI / Local Scripts** | Interpret mixing requests, run offline cleanup/EQ/compression/harmonies, edit MIDI melodies or drum patterns, and attach processed audio as labeled A/B takes without touching originals. |
| **Review** | Compare original vs. processed audio aligned at the same position (**A · Current** / **B · Proposal**, **Takes**, or **Quick Mixes**), keep or undo in one step. |
| **Local Project** | Plain `project.json` + `assets/` + `scripts/` folder on disk with stable UUIDs, so humans and coding agents share one source of truth. |

---

## Works with AI Coding Agents

Because every project is a plain folder (`project.json`, immutable `assets/`, and `scripts/`) with stable UUIDs, any local coding agent (Claude Code, Codex, Antigravity, Cursor, etc.) can act as your mixing engineer without touching your original recordings:

1. Record or drop your tracks in Simple DAW (`http://127.0.0.1:8096/`) and save to `projects/my-song/`.
2. Ask your AI agent to clean up room noise, de-ess, match vocal levels, or build an A/B mix chain using [workspace_helper.py](workspace_helper.py) inside `projects/my-song/scripts/`.
3. The agent attaches the processed audio as a labeled take — Simple DAW automatically shows a **Reload** banner, preserving your playhead and zoom.
4. Audition **Take 1 (Raw)** vs **Processed** sample-aligned in context under **Takes**, or switch presets with keys `1`–`9` in **Quick Mixes**.

See [docs/AGENT-API.md](docs/AGENT-API.md) for the browser `window.workspaceAgent` API, `WorkspaceProject` Python helper, and `project.json` schema.

---

## Features

### Multitrack Arrangement & Editing
- **Drop & place:** Drop WAV, MP3, M4A, FLAC, OGG, AIFF, or MIDI (`.mid`/`.midi`) files onto the timeline or an empty track.
- **Direct manipulation:** Drag clips across tracks, drag edges to trim audio or resize MIDI regions, click the ruler to seek, drag the ruler to mark a cycle range, and scroll horizontally freely at any time without playback snapping the view back.
- **Shortcuts:** `Space` play/pause · `C` toggle cycle · `R` record · `S` split clip · `Cmd/Ctrl+D` duplicate · `Backspace` delete · `Cmd/Ctrl+Z` / `Shift+Cmd/Ctrl+Z` undo/redo · `Cmd/Ctrl+S` save · `Cmd/Ctrl+O` project picker.
- **Tracks:** Click a track header to select the recording destination (`Up`/`Down` to switch); drag track names vertically or press `Option/Alt + Up/Down` to reorder; double-click or press `F2` to rename; per-track Volume, Pan, Mute, Solo; cycle track heights with `↕` or drag the sidebar divider to resize.
- **Clip audio:** Select one or more clips (drag empty space to box-select) and open **Audio** in the footer for gain (−60 to +24 dB) and linear fade-in/fade-out (up to 10 s). All edits are non-destructive.

### MIDI Tracks, Piano Roll & Drum Grid
- **Create & import MIDI:** Add **Piano** or **Drums** tracks from `♪+`, the project menu, or the empty workspace, or drag & drop Standard MIDI Files (`.mid`/`.midi`, Type 0 and Type 1) onto the timeline.
- **Piano Roll & 16-step Drum Grid:** Double-click any MIDI region (or click **Notes**) to draw, move, resize, and audition notes (`1/4`, `1/8`, `1/16` grid, zoom, and pitch/beat/length/velocity controls) or program multi-bar 16-step drum patterns.
- **Live playhead & sticky ruler:** Both the Piano Roll and Drum Grid show a synchronized playhead tick line across playback, region **Preview** loops, and paused/seeked positions, with a sticky bar/beat/song-time ruler (and clickable drum step headers) to seek directly from the MIDI editor while scrolling freely.
- **Mix, tempo & `.mid` export:** Adjust project tempo (`40–240` BPM), resize/split/join MIDI regions, play and export synthesized MIDI alongside audio tracks (including WAV export and cycle-recording backing), and export either a selected piano region at song position (Type 0 `.mid`) or all MIDI tracks in the arrangement (Type 1 `.mid`).
- **Agent & Python API:** Inspect, edit, import, and export MIDI tracks, notes, and drum patterns programmatically via `window.workspaceAgent` (`selection`, `setNotes`, `apply`, `exportMidi`) and `WorkspaceProject` in [workspace_helper.py](workspace_helper.py).

### Recording, Pre-roll & Vocal Comping
- **Microphone recording:** On localhost, press `R` or click the red record button to capture mono WAV on the active track (excluded from backing while recording; use headphones — no speaker monitoring). `Space`/`R` stops and keeps; `Escape` cancels.
- **1234 Pre-roll:** Toggle **1234** in the transport for a 4-second pre-roll before punch-in (rolls backing audio from up to 4 seconds earlier, or plays a 1–4 click count-in when starting in silence).
- **Cycle & punch-over takes:** With Cycle on, `R` loops continuously on the audio clock and stores every pass in a take folder. Recording over existing audio — even with Cycle off — automatically merges overlapping sections into the same take picker without erasing surrounding tails.
- **Swipe comping (Takes):** Open **Takes** on any multi-take clip to inspect aligned passes, click a pass to select it, or drag across a phrase waveform to comp fragments together (fully undoable).

### Notes & Lyrics Pane
- Toggle the right-hand **Notes & Lyrics** panel from the header to write Markdown lyrics, structure notes, and recording reminders stored directly inside `project.json`.
- Supports live line-by-line editing, raw Markdown **Source** mode, adjustable font size (`A−`/`A+`), and a resizable divider.
- **Clickable timestamps:** Writing `1:24.5` creates a seek button; writing a range like `1:20.0 – 1:36.0` sets the loop cycle and jumps straight to that section.

### Quick Mixes (A/B Switcher Bar)
- Projects can define custom mix preset groups in `project.json` under `mixes` (for example: *Full* / *Vocals Only* / *Instrumental*, or comparing vocal chains).
- Appears as a compact toolbar above the timeline with optional `1`–`9` hotkeys. Switching presets updates track mute/solo state atomically and supports Undo.

### AI & Project-Local Python Scripts
- **In-browser AI voice proposals:** An external agent can inspect the selected clip via `window.workspaceAgent.selection()` and propose reversible low-cut, 3 kHz presence, and level adjustments via `window.workspaceAgent.propose(...)`. The user auditions **A · Current** vs **B · Proposal** in sync before applying or discarding. See [docs/AGENT-API.md](docs/AGENT-API.md).
- **Offline DSP & mixing scripts (`projects/<song>/scripts/`):** Each saved project gets a `scripts/` directory. Song-specific `.py` scripts can import [workspace_helper.py](workspace_helper.py) (`WorkspaceProject`) to inspect tracks, render offline mixes, process audio with `ffmpeg` or Python DSP, attach processed audio as labeled A/B takes under **Takes**, and save `project.json` atomically.
- **Live disk sync:** When a script updates `project.json` on disk, any open workspace tab detects the revision change and presents a non-blocking **Reload** banner that reloads the project while preserving playhead and zoom.

### Project Storage, WAV & MIDI Export
- Saves create a clean folder with `project.json`, `assets/` (used audio copies), and `scripts/`. Edits autosave after a brief pause; **Save As** copies non-hidden files in `scripts/` (skipping caches and symlinks) into the new folder.
- **Export WAV & MIDI:** **Export WAV** renders stereo 44.1 kHz, 16-bit PCM mixing audio and synthesized MIDI tracks through the last audible clip (or only the marked cycle range via the project menu), respecting mute, solo, trims, fades, pan, and gain. **Export MIDI (`.mid`)** exports either the selected piano region at song position (Type 0 `.mid`) or all non-empty MIDI tracks in the arrangement (Type 1 `.mid`). Silent or clipping WAV mixes are rejected instead of silently distorted.

---

## Project Layout

| File | Purpose |
| --- | --- |
| [workspace_server.py](workspace_server.py) | Zero-dependency local HTTP server (`127.0.0.1:8096`), project catalog, atomic saves, and script sync API |
| [workspace.html](workspace.html) / [workspace.css](workspace.css) | Audio Workspace shell and styling |
| [workspace.js](workspace.js) | Timeline, playback engine, recording/pre-roll, take comping, AI voice review, Notes & Lyrics, and Quick Mixes |
| [workspace-midi.js](workspace-midi.js) | Piano Roll, 16-step Drum Grid, sticky bar/time ruler, live playhead tracking, MIDI clip miniatures, and note audition |
| [workspace-files.js](workspace-files.js) | Project persistence, File System Access API, disk-sync watcher, 44.1 kHz WAV export, and Type 0/Type 1 `.mid` export |
| [workspace-projects.js](workspace-projects.js) | Local project catalog modal and loopback save/load bridge |
| [workspace-demo.js](workspace-demo.js) | Procedural Web Audio multitrack demo session for instant browser previews |
| [workspace_helper.py](workspace_helper.py) | Reusable Python `WorkspaceProject` helper for project-local mixing/DSP, MIDI editing/import/export, and offline renders |
| [studio-core.js](studio-core.js) | Deterministic project validation, clip editing ops, MIDI parsing/synthesis, Type 0/Type 1 `.mid` export, and PCM16 WAV encoder |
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

# Core clip-editing, MIDI & validation unit tests (Node 22+, no npm install needed)
node --test test_studio_core.cjs test_clip_editing.cjs test_midi.cjs
```

Disposable browser test suites ([test_workspace_midi.js](test_workspace_midi.js), [test_workspace_browser.js](test_workspace_browser.js), [test_workspace_projects.js](test_workspace_projects.js), [test_workspace_ux.js](test_workspace_ux.js), [test_workspace_gain.js](test_workspace_gain.js), [test_workspace_audio.js](test_workspace_audio.js), [test_workspace_recording.js](test_workspace_recording.js), [test_cycle_takes.js](test_cycle_takes.js)) verify live Web Audio rendering, MIDI Piano Roll & Drum Grid editing/playhead tracking, recording/pre-roll, take comping, Quick Mixes, and project persistence against an isolated localhost server.

---

## Documentation

- [Product direction](docs/PRODUCT.md)
- [Agent & Python Script API](docs/AGENT-API.md)
- [Agent guidelines](AGENTS.md)

## Contributing

Bug reports, browser/hardware timing feedback, and focused pull requests are welcome — open an [issue](https://github.com/lout33/simple-daw-ai/issues) to discuss larger workflow changes first. Please read [AGENTS.md](AGENTS.md) and [docs/PRODUCT.md](docs/PRODUCT.md) to keep the workspace zero-dependency, non-destructive, and uncluttered.

---

## License

MIT — see [LICENSE](LICENSE).
