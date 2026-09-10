# Extraction validation

2026-09-09, macOS, local-only synthetic fixtures.

## Unified studio validation (2026-09-09, same environment)

Automated:

- `node --test test_studio_core.cjs`: 9 passing tests covering project
  validation, duplicate-ID regeneration, audio vs note timing across tempo,
  mute/solo gating, deterministic finite synth output for piano and all four
  drums, WAV PCM16 header and sample clipping, and SMF type-1 parsing
  (tempo, running status, percussion mapping, malformed inputs).
- Existing suites still pass unchanged: 19 Node + 19 Python tests.

Browser (isolated headless Chromium session, local server on 8094):

- Added a piano track and a note; added a drum track and toggled kick/snare
  steps; playback started, playhead advanced (1.3.83), and playback
  auto-stopped at the arrangement end.
- Exported the arrangement: status reported "WAV ready: 0:04, stereo
  44.1 kHz. Audio, piano, and drums included."
- Undo restored the prior state.
- Reloaded the page: the local draft was restored from IndexedDB with all
  tracks intact.
- Imported a synthetic 1-second 220 Hz WAV: audio track added, waveform
  editor shown, trim-out detected as 1 second.
- axe-core audit after fixes: 0 violations, 1 incomplete (decorative
  aria-hidden brand glyph, contrast not applicable). Fixes applied during
  testing: empty accessible names on 64 drum step buttons, low-contrast
  track numbers, prohibited aria-label on the ruler div.

## Agent API + loop region (2026-09-09, same environment)

- 12 core tests (was 9) now also cover `applyCommand` across the full op
  surface, stale-reference immutability, invalid ops/refs/values, and loop
  range validation. Total suite: 31 Node + 19 Python passing.
- End-to-end agent drive, browser open, curl only: addTrack ×2, addNote ×3,
  setPattern (12 drum hits), setTempo 96, setLoop 0–8. All applied live;
  status line reported each; `/api/session` mirrored bpm, loop, and note
  counts. Unknown op rejected by the server.
- `play` via API then Loop enabled: status reported "Looping bars 1–2" with
  the playhead cycling inside the selected range.
- Ruler drag-selects the loop region (highlight rendered), double-click
  clears, shift+scroll zooms.

Not verified: listening/taste approval, cross-browser matrix, long-session
memory behavior, and MIDI import of real-world files beyond the synthetic
type-1 fixture.

## Automated checks

- `node --test test_midi_vocal.cjs`: 19 passing tests.
- `.venv/bin/python -B -m unittest test_midi_audio test_midi_projects test_standalone -v`:
  19 passing tests.
- Both HTML inline scripts parse successfully.
- Original hashes of all 16 selected source files still match; no source
  project files were changed by the extraction.

Coverage includes blank-project creation, non-overwrite behavior, MIDI paths,
audio upload validation, duplicate filenames, retained takes, shared-clock
scheduling, waveform data, save/reopen, trim/placement/gain, and WAV resampling.

## Browser smoke checks

Used an isolated Chromium session and a temporary loopback server on port 18094.
The browser and test server were stopped afterward.

- MIDI view opens blank without fetching a source song.
- Added a note, saved a sketch, imported a generated one-second 440 Hz tone.
- MIDI/vocal playback entered a running AudioContext.
- Reopened the saved sketch: one note and the one-second vocal persisted.
- Audio timeline opened blank, imported the synthetic tone, saved, and played.
- Reloaded the timeline: one clip and one stem persisted.
- No browser errors were reported by the final browser error check.
- Exported the browser-saved timeline to a new stereo WAV: 48,000 Hz,
  approximately one second, nonzero peak around 0.032.

Synthetic browser fixtures remain under ignored local directories:
`projects/browser-smoke/`, `midi_projects/`, and `midi_audio/`.
No songs, recordings, models, or source-project assets were copied.

## Environment used

Python 3.14.7, Node 22.22.2.
Isolated renderer environment: NumPy 2.5.3, soundfile 0.14.0, pedalboard 0.9.24.
Dependency requirements are not yet pinned for release.

## Limits

This verifies extraction and basic functionality, not finished product quality.
No listening/taste approval, cross-browser matrix, full accessibility audit,
audio-preview/export parity, performance benchmark, or exhaustive security
review was performed. MIDI and audio arrangements are not yet unified.

The planned backend worker stopped after a cancelled permission request and
made no changes. The main thread completed and validated the backend using
the new project's own environment, without retrying that cancelled source-environment command.


## Timeline and everyday editing UI

This commit adds track/region management, a recoverable sessions sidebar,
non-destructive MIDI batch import with source tempo retained, timeline snap
and anchored zoom, focus mode, and scroll-preserving controls for large
arrangements. Recording, transcription, and playback optimization are separate.

The exact UI-only snapshot passed 46 Node checks, 11 studio browser workflows,
and both real-pointer timeline runners (including 24-track scroll retention).
Browser tests used a read-only static server on loopback port 18104 with
fresh browser sessions; runner origins were adjusted only in temporary copies.
The studio workflows cover MIDI timing, import/duplication/removal, session
stashing and templates, source preservation through New/Undo, portable save
and reopen, shared-clock playback, and non-silent, unclipped WAV export.

Run `node --test test_studio_core.cjs test_midi_vocal.cjs` for core checks.
For browser checks, serve this directory read-only on loopback port 18094,
then run `node test_timeline_ui.cjs` and `node test_many_tracks_ui.cjs`.
The runners require agent-browser and use fresh disposable browser sessions.
`test_studio_browser.js` is evaluated in another fresh browser after clicking
Return to start to unlock audio. Desktop screenshots were inspected.
No real songs or existing drafts were edited by these checks.

## Selected-region MIDI export (2026-09-09)

- `npm test`: 59 passing tests, including five MIDI export tests with an
  independent SMF event reader and the studio importer. Covers tempo, 4/4,
  fractional placement/duration, velocities, ordering, selection scope,
  determinism, input preservation, rejected selections and same-pitch overlaps.
- `node scripts/test-midi-export-browser.cjs`: passed in a unique browser on
  read-only loopback port 18104. Actual file download matched serializer bytes;
  reimport preserved melody timing and excluded accompaniment. Draft, region
  and note selection, undo/redo, import undo, empty feedback and hidden actions
  for drum/batch/missing selection passed. No page overflow at 1280/600px;
  the 1280px screenshot was visually inspected.
- All fixtures/downloads were synthetic and temporary. No active browser
  draft, real song, recording, or Synthesizer V project was used.
- These checks establish automated MIDI interoperability, not Synthesizer V
  import compatibility or listening approval. See [scope](MIDI-EXPORT.md).
