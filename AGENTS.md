# Simple DAW

## Product intent

Simple DAW is AI-first and local-first. Follow the
[audio workspace direction](docs/PRODUCT.md#ai-first-audio-workspace)
when making product decisions. The user records, chooses takes, positions
audio and judges the result. AI handles technical editing and effects behind
the scenes. Keep the target and audible result clear, comparable and undoable.

For the audio workspace (`workspace.html`, port 8096), prioritize recording
and precise placement. Do not turn an agent capability into a new button,
plug-in panel or mixer by default. A visible control should help the user
perform, arrange or evaluate audio. Preserve original media and timing unless
a timing change is requested. Keep processing details in project data.

This repository owns the software. It is separate from the AI Content Studio
and from song-production workspaces.

## Original studio baseline

The following features describe `studio.html` and its own server and storage.
The audio workspace uses `workspace_server.py` and project folders.

- Implemented: audio and MIDI import; track/region management; audio trim,
  note and drum editing; mute/solo/gain; timeline snap, zoom, and loop range;
  focus views; templates and browser-local recent sessions.
- Save session writes embedded media and arrangement data to the local Python
  server SQLite store, shared across browsers with optimistic revision checks.
  IndexedDB remains internal recovery. Portable `.simpledaw` import is supported.
  See `docs/LOCAL-SAVES.md` for storage and migration boundaries.
- Live playback and stereo 44.1 kHz WAV export use the same deterministic
  piano/drum synthesis engine. Export rejects silent or clipped output and
  includes only active tracks (not muted, Solo respected), ending at the last
  active sound. The default header export is MP3 (128 kbps), encoded locally by
  ffmpeg through `serve.py`, with WAV as a separate button. A failed MP3 export downloads nothing and says why; it never substitutes WAV.
- Microphone recording uses a four-beat count-in and a 60-second take limit.
  Optional local Basic Pitch extraction turns a 0.1–60-second audio phrase
  into editable notes while preserving the original and comparison previews.
- The local Agent API mirrors structure and queues supported commands for
  the open browser to apply. It is not a complete headless DAW or audio backup.
- Current limits: 32 tracks, 10 minutes, 80 MB of audio (about 38 minutes of decoded stereo in use), 4/4; simple synth
  voices; no MIDI file export, audio time-stretching, per-region loops, or
  microphone latency compensation.
- `editor.html`, `midi_editor.html`, and `timeline.py` are legacy tools.
  Their separate project formats and 48 kHz CLI renderer are not the unified
  studio's persistence/export path. Do not build a second product around them.

Implementation is not listening approval. Synthetic/browser checks are
recorded in `docs/VALIDATION.md` and `docs/RECORDING-REVIEW.md`; real microphone
hardware, transcription quality on actual singing, and cross-browser behavior
remain open. Do not describe the unified arrangement or WAV export as future
work, and do not describe the MVP as a finished professional DAW.

## How to choose work

Prioritize the complete idea-to-export workflow over expanding the feature
list. First resolve demonstrated problems with timing, persistence, recovery,
and hearing what was exported. Then reduce friction in everyday arrangement
and note correction. Split at playhead, direct note dragging, track reordering,
and instrument choice are candidates, not commitments or completed features.

Keep common actions near their objects, preserve selection and scroll during
edits, and offer focused space for arranging or editing. Keep secondary details
out of the main path. Avoid adding competing homes for the same action.

AI edits must leave the musical result visible and reversible. Preserve source
media and extraction provenance. Comparison playback must not silently change
the mix or undo history. Never call inferred notes accurate without listening
and human correction, or call a queued command successfully applied.

## Scope and ownership

- Reuse selected, tested mechanisms from `../music-edit`; carry forward
  relevant findings from `../music_creation` with their limits.
- Do not change the source projects as part of work here. They are references,
  not runtime dependencies.
- Keep songs, recordings, generated media, voice models, personal references,
  and experimental projects out of source history.
- No hosted services, paid generation, voice-bank installation, or publishing
  without explicit approval. Accounts, cloud collaboration, plugin hosting,
  and voice-model management are outside the current product scope.
- Preserve existing uncommitted work; do not reset another task's changes.

## Engineering and validation

- Read `README.md`, `docs/PRODUCT.md`, and `docs/EXTRACTION.md` before changing
  the baseline. Use `docs/AGENT-API.md` when driving the live application.
- Prefer the existing Python and browser-JavaScript stack. Node/npm builds
  optional local melody assets and runs tests; it is not required to serve
  the basic studio. Do not add a framework without a concrete need.
- Keep project validation and deterministic musical operations in
  `studio-core.js`; browser interaction/playback in `studio.js`; recording
  in `studio-capture.js` and `capture-worklet.js`; extraction in
  `studio-melody.js` and `melody-worker.js`; local HTTP support in `serve.py`.
- Beats are quarter notes and audio trims are seconds. Audio retains its
  duration when tempo changes; note timing follows the session tempo.
  Preserve MIDI import tempo-map conversion and shared-clock scheduling.
- Keep edits non-destructive. Never overwrite input audio. Retain media
  needed by Undo and portable save/reopen; regenerate IDs for editable copies.
- Keep servers on loopback. This is a trusted local prototype, not an
  authenticated public or multi-user service.
- For agent actions, read current IDs, send supported commands, and verify
  the resulting state. The server mirror excludes audio bytes; the studio
  must be open to consume new commands. Respect browser audio activation.
- Verify behavior appropriate to the change: persistence and embedded bytes,
  undo/redo, timing, cancellation/resource release, and audio output where
  affected. Visual inspection alone does not establish audio correctness.
- Use disposable synthetic fixtures and isolated browser storage. Never test
  against real song folders or the user's active browser draft. Browser suites
  use a separate read-only static origin and reject the live DAW backend.
- Run `npm test` for core changes and the relevant Python/browser suites
  documented in the README and review files for affected behavior. Documentation
  changes need factual/link/whitespace checks, not new behavior tests.
- Keep claims precise: code present, automated checks passing, browser behavior
  inspected, and human listening approval are different kinds of evidence.
- Never commit credentials, user projects, recordings, generated bundles,
  caches, or models. Optional melody assets are rebuilt with
  `npm ci` and `npm run build:melody`; preserve upstream license attribution.

## Documentation responsibilities

`README.md` describes what users can do now, how to run it, and current limits.
`AGENTS.md` governs product boundaries and implementation decisions.
`docs/PRODUCT.md` holds direction and historical feature passes;
`docs/EXTRACTION.md` is the extraction record. Keep historical evidence dated,
resolve stale current-state claims, and label proposed work as proposed.
