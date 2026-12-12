# Simple DAW

A small, local-first music studio. One arrangement where audio, piano (MIDI),
and drums share a single timeline, transport, and undo history.

The goal is a workspace where a human and an AI can arrange, listen, edit,
and save readable project data. Extracted from
[music-edit](../music-edit/README.md), originally hackdaw.

## Audio workspace

Open [workspace.html](workspace.html) directly in desktop Chrome or BrowserOS.
Drop audio onto the timeline or an empty track. Drag clips across tracks,
drag edges to trim, click to seek, and drag the ruler to cycle a range.
Space plays or pauses. C toggles the cycle. S splits a selected clip.
Cmd/Ctrl+D duplicates it. Backspace removes it. Cmd/Ctrl+Z undoes edits.

Click a track header to select it, click again or press Escape to clear it.
Up and Down move between tracks. A checkmark and tinted lane indicate the
active track. A white outline marks the clip targeted by edit commands.
Selecting a track leaves mute, solo and recording placement unchanged.

On localhost, click the red record button or press R to record the default
microphone to a new mono WAV track. Use headphones. The microphone is not
monitored back to the speakers. Press Space or R to finish, Escape to cancel.
Recording starts at the playhead and stops by the 10-minute project boundary.
With Cycle enabled it records one pass from the start of the selected range.
The take joins any soloed backing tracks. Playback and capture share a clock,
but device latency is not calibrated. Save the project to keep the recording.
See [synthetic recording checks](test_workspace_recording.js).

The title menu creates, renames and opens projects. Use Cmd/Ctrl+S to pick a
dedicated project folder and grant write access. The first save copies used
media to `assets/` and writes `project.json`. Subsequent edits autosave after
a short pause. Wait for the saved indicator before closing. Reopen by selecting
the folder. Save As targets another folder. Source audio and unused copies stay
on disk. Keep project folders outside the software repository.

Export downloads stereo 44.1 kHz, 16-bit WAV through the last audible clip.
The title menu also exports the marked range. Both respect mute, solo, trims
and gain. Silent or overloaded mixes are rejected. Limits are 32 tracks and
10 minutes. The workspace uses its own audio-only format, separate from
the original studio's SQLite sessions. See [browser test](test_workspace_browser.js).

## Run locally

Python 3.10+ and a modern browser:

```sh
python3 serve.py
```

Open `http://127.0.0.1:8094/` for the studio. The legacy single-purpose
editors remain at `/editor.html` (audio timeline) and `/midi_editor.html`
(piano roll). Use `SIMPLE_DAW_PORT` to choose another local port.

For **Extract melody**, install and build the optional local transcription
assets once (Node.js and npm required):

```sh
npm ci
npm run build:melody
```

Installation downloads the dependencies and model. After that, extraction
runs on this device without uploading audio. Generated assets in
`vendor/melody/` are excluded from Git; rebuild them after a fresh checkout.
Recording and MIDI import work without these optional assets. Extraction
creates editable piano notes in the session; select a piano region and use
**Export MIDI** to download its notes. Review inferred notes by listening and editing them.

## The studio

- **Add Audio** imports local files as tracks with non-destructive trim;
  **Add Piano** and **Add Drums** create editable regions with built-in
  synth voices. **Import MIDI** turns type 0/1 `.mid` files into editable
  note regions. Select several `.mid` / `.midi` files at once, or drop them
  anywhere in the arrangement. Files add new tracks at the playhead; existing
  tracks stay intact. Undo removes the whole import. An empty session takes
  the first file’s tempo; otherwise the current tempo stays. Source tempo and
  tempo changes are converted into note timing, so imports keep their original
  playback speed in either case. Drop audio and
  MIDI in separate batches.
- **Manage tracks on their rows:** click a name to rename, Duplicate to copy,
  or Remove to remove it. Check several tracks and use **Remove selected tracks**
  to remove them together after confirmation. **Select MIDI parts** selects a
  whole imported file. Single-track removal is immediate and undoable.
- **New session** asks before replacing your arrangement; Undo restores it until reload.
  Save session first for a lasting backup. **Fit song** shows the whole timeline.
- **Region actions** appear above the timeline when you select a region. Delete
  removes the selection, Cmd/Ctrl+D duplicates a region, and Escape clears it.
  In the piano editor, Delete removes only the selected note, never the region.
  Undo/redo restores edits. These shortcuts do not interfere with typing.
- **Export MIDI** beside a selected piano region downloads only that region,
  with session tempo and 4/4 meter. Leading silence retains song position.
  Render the vocal from bar 1 in your singing app, then import its WAV at beat 0
  (Return to start first). See [MIDI export](docs/MIDI-EXPORT.md) for precision,
  overlap limits, and the external singing workflow.
- **Record voice** opens a setup screen showing placement, tempo, and take
  limit. **Start recording** opens the microphone, counts in four beats,
  then records up to 60 seconds. Follow the timer and input meter; **Stop and
  keep recording** adds the take at the playhead, **Discard take** cancels it.
- **Extract melody** turns up to 60 seconds of a selected, trimmed audio
  region into editable piano notes using Spotify's Basic Pitch, running fully
  on this device (no uploads). Listen to the selected phrase and set From/To
  before extracting; its duration and any limit appear beside the action.
  The result opens in a focused note editor with **Listen to original** and
  **Listen to notes**. These previews leave mute, solo, and undo history alone.
  **Back to arrangement** restores the timeline. The original audio is kept.
- One selected region is edited in the bottom panel: waveform + trim for
  audio, piano roll for notes, 16-step grid for drums.
  **Focus editor** gives it more room. Secondary controls live in **Region
  details**; keyboard hints are available under **Keyboard shortcuts**.
- Everything plays together on one clock. Piano and drums use deterministic
  synth voices, so live playback and WAV export come from the same engine.
- **Save session** downloads a portable `.simpledaw` file with all audio,
  notes, and drum steps embedded. The browser also autosaves a local draft.
- **Export WAV** renders the full arrangement to stereo 44.1 kHz WAV and
  refuses silent or clipped output instead of auto-normalizing.
- Drag across the ruler to select a loop region; Loop repeats it.
  **Clear loop** removes the range (Undo restores it); double-clicking the
  ruler also clears it. Click the ruler to seek to the clicked grid position.
- **Timeline Snap** chooses Bar, Beat, 1/16 note, or Off when moving regions
  and seeking. Hold Alt while dragging to move freely. A live bar/beat readout
  shows where the region will land; each move is undoable.
- Timeline **− / +**, the zoom slider, and **Fit song** control the view.
  Zoom keeps a visible playhead in place; Shift+scroll zooms around the pointer.
- **Focus timeline** hides the sessions panel and region editor to give the
  arrangement the workspace. Exit focus or use **Edit region** to return.
  Track controls preserve horizontal and vertical scroll positions. A collapsed
  editor stays closed during mix changes; selecting a different region opens it.
- **Agent API**: the page mirrors its session to the local server and applies
  queued JSON commands live, so an agent can change anything by writing JSON.
  See [docs/AGENT-API.md](docs/AGENT-API.md).
- MVP limits: 32 tracks, 10 minutes, 80 MB of audio, 4/4, no audio
  time-stretching.

To create or serve a different audio project:

```sh
python3 new.py projects/my-song
python3 serve.py projects/my-song
```

## What was carried over

- The unified studio (`studio.html` + `studio-core.js` + `studio.js`) builds
  on the extracted audio timeline and piano roll: placement, trim, gain,
  mute, undo, shared-clock playback, and readable project data.
- The legacy editors keep their original mechanisms: audio timeline
  (import, move, trim, split, save, playback) and piano roll (notes, beat
  steps, vocal waveform sharing the MIDI clock).
- A command-line audio-timeline renderer.
- Tests and selected interface/voice-integration lessons.

Audio timelines live in the selected project folder. MIDI sketches live in
`midi_projects/`; their imported audio lives in `midi_audio/`. These folders
are local working data and are ignored by Git.

## Audio export

Rendering needs the Python audio packages; the browser editor does not:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python timeline.py projects/my-song
```

The renderer writes `mix.wav` in that audio project's directory.
Use original or synthetic audio you have permission to use.

## Known boundaries

- The unified studio is the product surface; the legacy editors are kept
  for reference and are not linked from the studio.
- MIDI export covers one selected piano region, with song position retained.
  No whole-session/drum MIDI export, audio time-stretching, or per-region loops.
- Studio piano/drum voices are deliberately simple synths; imported audio
  plays as-is.
- External singing apps and voice models are deliberately not bundled.
- This is a trusted local prototype, not a public or multi-user service.

## Validation

```sh
npm test
.venv/bin/python -B -m unittest test_melody_server test_midi_audio test_midi_projects test_standalone -v
```

The renderer tests require the environment installed above.
Tests use disposable fixture directories, not real song projects.
See `docs/VALIDATION.md` for the checks actually run on this extraction.

## Project context

- [MVP direction](docs/PRODUCT.md)
- [Extraction record](docs/EXTRACTION.md)
- [Source-file hashes](docs/source-manifest.json)
- [Voice integration lessons](docs/VOICE-LESSONS.md)
- [Interface mechanism references](docs/inspiration/README.md)

MIT licensed. Original copyright and license are retained in `LICENSE`.

See [recording and melody review](docs/RECORDING-REVIEW.md) for implementation,
verification, limitations, and the repeatable isolated browser test runner.
