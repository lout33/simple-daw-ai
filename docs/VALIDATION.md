# Extraction validation

2026-09-09, macOS, local-only synthetic fixtures.

## Voice-to-melody UI/UX pass (2026-09-09)

- 52 Node tests and 20 Python tests pass. The two Python server checks were
  rerun with loopback binding allowed after the sandbox rejected their ports.
- 12 studio browser workflows pass after the final changes.
- 12 expanded melody/recording workflows pass using real Basic Pitch and a
  synthetic microphone: phrase eligibility, original trim and unchanged source
  bytes, visible notes and reversible Focus editor, original/notes comparison,
  unchanged project and undo history, explicit Start before mic access, setup
  cancel, permission denial with persistent recovery guidance, pending-permission
  cancellation, count-in discard, input meter signal, keep/release, and portable
  save/reopen. Original preview schedules the saved trim; note preview PCM
  matches the existing arrangement synth sample-for-sample.
- Final inference timings: cold 0.39 s, warm 0.26 s on this machine.
- Reload restores the identical four-track project and two embedded assets.
- Rendered inspection covered recording setup, the phrase editor, and focused
  note editing. At an effective 1280×719 CSS viewport, the audio action and
  one full track row remain visible; a narrow 301 px recording dialog stays
  within the page with scrolling. This is not a complete mobile DAW audit.
- JavaScript syntax checks and `git diff --check` pass. Browser tests used
  the static test origin at port 18094, separate from the live draft on 8094.
- This establishes interaction and audio scheduling behavior, not listening
  approval or better transcription accuracy. The model and WASM patch are
  unchanged by this usability pass.

## Voice recording and melody extraction (2026-09-09)

- **52 Node tests pass** (`test_studio_core.cjs`, `test_midi_vocal.cjs`,
  `test_melody.cjs`) and **20 Python tests pass** (`test_melody_server`,
  `test_midi_audio`, `test_midi_projects`, `test_standalone`).
- **9 real-model browser checks pass** in `test_melody_browser.js` against the
  vendored Basic Pitch weights and the AudioWorklet recorder with synthetic
  microphone PCM: no model assets load during ordinary editing; real inference
  (stereo resample, trim placement, untouched original bytes, responsive UI);
  extraction undo/redo; warm repeat inference reusing the worker without
  tensor-disposal failures; non-destructive cancellation; permission denial and
  pending-permission cancellation releasing the UI and microphone; real
  count-in + Stop + timeline placement + mic release + undo/redo; portable
  save/reopen preserving inferred notes, provenance, and microphone audio.
- Separate reload check compared the complete restored project (4 tracks,
  2 embedded assets, melody notes included) with the saved project: identical.
- Measured on this machine (isolated browser, synthetic 5.5 s piano fixture,
  trimmed to 3 s): cold extraction 0.4 s, warm 0.3 s, both on the wasm
  backend. WebGL-in-worker was not adopted: an in-worker OffscreenCanvas fell
  back to software rendering and sat at 0% for minutes.
- Root cause fixed in `melody-worker.js`: tf.js 3.21's wasm `Fill` kernel
  throws `Unknown dtype undefined` when `tf.signal.frame()` pads audio without
  an explicit dtype (`fill([padLen], padValue)`); the worker now registers a
  patched wasm Fill kernel that infers the dtype like the webgl kernel does.
  This is a local patch inside the vendored bundle, not a node_modules edit.
- Not verified: real microphone hardware, Safari/Firefox/other browsers,
  GPU-less machines without WASM SIMD, subjective transcription quality on
  real singing, and latency of long extractions beyond the 300 s timeout.

## Everyday editing MVP completion (2026-09-09)

Current verification, superseding earlier suite counts below:

- **43 Node tests pass** (`test_studio_core.cjs` and `test_midi_vocal.cjs`).
  Added coverage for duplicate-track IDs, independent editable notes/trims,
  shared immutable audio media, repeated-filename MIDI import groups, legacy
  groups, and copies excluded from group removal. Existing 70 BPM and
  tempo-change import regressions still pass.
- **19 Python tests pass** (`test_midi_audio`, `test_midi_projects`,
  `test_standalone`). JavaScript syntax and `git diff --check` pass.
- **9 browser regression workflows pass** in `test_studio_browser.js`:
  note-scoped Delete; empty-track rename/remove; clearing track selection when
  adding a region; MIDI group removal/cancel/undo/redo; track and region
  duplication; Fit song; New session/cancel/undo; audio preservation;
  portable save/reopen; live source scheduling and non-silent, unclipped WAV
  export; cancellation of playback waiting for the audio device. Related
  assertions share workflow groups.
- Separate reload check compared the complete restored project with the
  saved project and verified embedded audio bytes survived. Native browser
  keyboard checks verified Delete removes only a note and Escape cancels
  New session without changing tracks.
- axe-core: **0 violations**, one incomplete rule requiring manual glyph
  contrast review (decorative brand mark and next-bar arrow). This is not a
  complete accessibility certification.
- Desktop screenshot reviewed:
  [editing controls](../output/mvp-qa/desktop.png) (local, ignored by Git).

Tests used an isolated browser and Python's **read-only static server** on
loopback port 18094, not the live DAW on 8094. No real songs or browser drafts
were loaded or modified. Expected `/api` 404/501 responses come from the
static server; it cannot save a server session or consume agent commands.

To repeat the browser suite, start `python3 -m http.server 18094 --bind
127.0.0.1 --directory /absolute/path/to/simple-daw` in a separate terminal.
Use a fresh named agent-browser session, open
`http://127.0.0.1:18094/studio.html`, wait until the body is no longer busy,
then click `#rewind` through agent-browser before evaluating
`test_studio_browser.js` with `eval --stdin`. The real click unlocks browser
audio. The script refuses a populated draft, another origin, or a writable
DAW backend. It leaves synthetic audio in its isolated draft for reload checks.

Initial browser playback checks exposed autoplay gating and an outstanding
Play request that could resume after Stop. The regression now explicitly
unlocks audio and verifies Stop cancels delayed playback. Final reruns pass.
Not verified: subjective sound quality, Safari/Firefox, touch editing,
full mix/export sample parity, and long-session performance.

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
At extraction time, no listening/taste approval, cross-browser matrix, full
accessibility audit, audio-preview/export parity, performance benchmark, or
exhaustive security review was performed. MIDI and audio were not yet unified
in that initial extraction; the later unified studio checks above supersede
that architectural limitation.

The planned backend worker stopped after a cancelled permission request and
made no changes. The main thread completed and validated the backend using
the new project's own environment, without retrying that cancelled source-environment command.

## Timeline usability pass (2026-09-09)

- `npm test`: 54 passing checks.
- `test_studio_browser.js`: 12 passing browser workflows in an isolated
  browser on the read-only static server at `127.0.0.1:18094`. Includes
  portable session save/reopen, shared audio timing, and non-silent,
  unclipped WAV export. Updated its playback assertion to check paired,
  non-overlapping scheduling windows: the current playback engine schedules
  short windows, so exactly two source starts is no longer the contract.
- `node test_timeline_ui.cjs`: real-pointer checks pass for bar, beat,
  sixteenth-note, and free region movement; live position feedback; drag
  cancellation; undo/redo; precise ruler and keyboard seeking; selecting,
  clearing, and undoing a loop; playhead-anchored zoom; Fit song; opening
  collapsed region details; and restored placement after a page reload.
- Layout checked at 1440×900, 1280×720, 768×1024, and 390×844. The latter
  three have automated horizontal-overflow and timeline-height checks.
  Desktop screenshots were inspected with both open and closed editors.
- `node --check studio.js` and `git diff --check` pass.

Repeat the timeline checks with the read-only Python static server on port
18094 running from this repository, then `node test_timeline_ui.cjs`.
The runner requires the installed `agent-browser` CLI and creates and closes
its own isolated browser session. It never uses a live song project.
These checks establish editing and audio behavior, not listening or taste
approval. No cross-browser or real touch-device testing was performed.

## Large-arrangement workspace pass (2026-09-09)

The timeline now preserves both scroll axes when rebuilding track controls,
and the surrounding pane retains its position across edits. Redraws no longer
reopen an editor the user collapsed for the same selection. The editor uses
less space by default; Focus timeline hides it and the sessions panel.
Mute/Solo buttons have larger targets and explicit active states.

Validation: `node test_many_tracks_ui.cjs` passes using 24 synthetic piano
tracks in a fresh browser at the read-only static origin on port 18094.
Real mouse and keyboard mute, solo, rename, undo, and redo preserve horizontal
and vertical timeline positions. Tests cover keeping the editor collapsed,
focus layout at 1440×900 and 1280×720, and returning through Edit region.
The laptop focus screenshot was visually inspected.

`node test_timeline_ui.cjs`, all 12 `test_studio_browser.js` workflows,
all 54 `npm test` checks, and `git diff --check` also pass. Existing source
changes remain intact; no real projects were used as test fixtures.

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

## Shared local persistence — 2026-09-09

Save session now uses server SQLite with embedded audio and revision conflicts.
The sidebar presents one shared saved-session list and one normal save action;
separate-copy recovery appears on conflict. Browser caches remain internal.

Verified in the saved checkout:
- `npm test`: 59 passing.
- `.venv/bin/python -B -m unittest test_melody_server test_midi_audio test_midi_projects test_standalone -q`: 20 passing.
- `test_shared_sessions.cjs` with Playwright and installed Chrome: independent
  browser contexts, exact synthetic WAV byte preservation, discovery/reopen,
  stale-save rejection, separate-copy recovery, revision retention on reload,
  missing-media/cross-origin rejection, server restart, static-server fallback,
  and old browser draft import creating a new server entry.
- JavaScript syntax and `git diff --check`: passing.

The browser test owns its temporary server, database and Agent API files; it
never uses the live music origin. Port 8096 was not restarted or migrated.
No real-music migration or human listening approval is claimed. See
[local saves](LOCAL-SAVES.md) for operation and transition instructions.

## Active-track MP3 export — 2026-10-06

Export now renders only audible tracks and ends at the last active sound. The
header button exports MP3 through `POST /api/export/mp3` (loopback, same-origin
only, ffmpeg libmp3lame 128 kbps, WAV in memory, 112 MB cap); a WAV button sits
beside it, and an MP3 failure downloads nothing and explains why.

Checked:
- `npm test`: 83 passing, including active-track and end-beat scope tests.
- `python3 -B -m unittest test_export_mp3 -v`: 4 passing (missing ffmpeg,
  cross-origin/bad body/oversize rejection, failed encoder, real encode).
- Isolated server (own data directory, port 18095) and fresh browser: with a
  muted region at bar 16, MP3 export was 0:04 / 0.1 MB, 44.1 kHz stereo,
  128 kbps, title tag set; WAV export of the same mix was 0:04 / 0.7 MB. The
  button label read "2 of 3 tracks".

Not checked: listening to the exported files; the MP3 failure message in a
browser against a server without ffmpeg (covered only by the unit test); the
full browser suites. `test_studio_browser.js` stops at its "Duplicate track"
test because the first `.track-actions` button is now Move up, a mismatch that
predates this change; `test_region_editing_ui.cjs` lost its browser mid-run in
this environment. Both suites now click `#export-wav` for WAV export.

## Decoded-audio capacity — 2026-10-07

Importing a fourth five-minute song failed with "Too much decoded audio"
because the cap was 100 million decoded samples (about 19 minutes of stereo)
and it also counted audio from removed tracks. The cap is now 200 million (about
38 minutes of stereo, roughly 800 MB in memory), only audio the current
arrangement uses counts, and buffers that neither the project nor Undo/Redo can
reach are released. The error now states minutes held, minutes added, and the limit.

Checked in a fresh browser against an isolated server with synthetic 300 s
stereo MP3s: seven imported together (35 min); an eighth was refused with the new
message; after removing one track the eighth imported; Undo twice restored the
removed track. `npm test`: 83 passing. Not checked: playback or export at the
cap, memory use on low-RAM machines, or reopening a saved session that size.

### Correction — 2026-10-07

The first release silently downloaded a WAV when MP3 encoding failed. That hid a
real fault: the long-running server on port 8094 predated the endpoint and answered
403, so "Export MP3" produced a WAV. A failed MP3 export now downloads nothing and
shows the reason (for example, restart `python3 serve.py`). After restarting the
server, a browser export of a saved session returned a real MP3 (ffprobe: mp3,
44.1 kHz stereo, 128 kbps, ID3 title, 5:21, 4.9 MB for 4 of 12 tracks). Not
checked: the new failure message in a browser against an old server (the code path
is straightforward but unexercised), and listening.
