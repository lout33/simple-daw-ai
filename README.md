# Simple DAW

A local, AI-first audio workspace for recording takes, placing clips precisely
and listening in context. The musician directs the performance and arrangement.
The design goal is for AI to handle technical edits and effects in the
background, with an easy way to hear and undo the result.

[Open the audio workspace](#audio-workspace) ·
[Product direction and priorities](docs/PRODUCT.md#ai-first-audio-workspace)

## Original studio background

The original studio combines audio, piano (MIDI) and drums on one timeline.
It was extracted from [music-edit](../music-edit/README.md), originally hackdaw.
Its workflow includes recording, importing, arranging and correcting notes.

The current working tree already supports that loop. It is a local MVP, with
more evidence for synthetic editing and audio behavior than for everyday
music-making on real microphone hardware. A unified timeline and integrated
WAV and MP3 export are implemented; dependable recording, comfortable editing, and
musical usefulness still need evaluation in actual use.

Proposed priorities from this review:

1. **Trust the whole workflow.** Record/import → arrange → listen → edit →
   save → reopen → export. Check real microphone timing, recovery when browser
   storage fails, and audible playback/export consistency.
2. **Make ordinary edits easy.** Fix friction observed while working on a
   short arrangement, including note correction and navigating many tracks.
   Split at the playhead, direct note dragging, and track reordering are
   candidates, not implemented promises.
3. **Keep collaboration legible.** Human and agent edits should use the same
   project, preserve original media, and make their effects easy to inspect
   and reverse. A queued command is not proof that an edit happened.

Add a feature when it removes a demonstrated obstacle in that workflow.
Accounts, cloud collaboration, plugin hosting, voice-bank management, and
another framework are outside the current scope. This repository owns the
software; songs and production experiments belong outside its source history.

## Audio workspace

On macOS, double-click [Simple-DAW.command](Simple-DAW.command) or run
`python3 workspace_server.py` and open http://127.0.0.1:8096/ for the project
picker. Use the folder icon or Cmd/Ctrl+O to switch projects. The server
scans immediate subfolders of `projects/` and lists audio workspaces with
`project.json` plus compatible simple `timeline.json` sessions as importable
copies. Use `--projects /path/to/folder` to serve a different parent directory.
New saves and Save As use a new subfolder. Keep the server running while
working. Direct links use `/?project=folder-name`. The blank editor lives at
`/workspace.html`. The separate original studio still uses `serve.py`.

You can also open [workspace.html](workspace.html) directly in desktop Chrome or BrowserOS.
Drop audio onto the timeline or an empty track. Drag clips across tracks,
drag edges to trim, click to seek, and drag the ruler to cycle a range.
Space plays or pauses. C toggles the cycle. S splits a selected clip.
Cmd/Ctrl+D duplicates it. Backspace removes it. Cmd/Ctrl+Z undoes edits.

Click a track header to select it, click again or press Escape to clear it.
Drag a track name vertically to reorder tracks or use Option/Alt + Up or Down.
Double-click a name or press F2 to rename it. Enter commits and Escape cancels.
Track reordering, renaming and individual volume adjustments support Undo.
Drag over empty space to select multiple clips across tracks.
Select one or more clips and open **Audio** in the footer to set gain
(−60 to +24 dB) and linear fades (up to 10 seconds). Each control sets
the same value across the selection. Double-click a control to reset it.
Pan each track with **Pan** under its volume control. Double-click to centre.
These edits affect playback and WAV export and leave the source files intact.
Up and Down move between tracks. A checkmark and tinted lane indicate the
active track. A white outline marks the clip targeted by edit commands.
The active track is the recording destination. Selection leaves mute and solo unchanged.

Use ↕ by the zoom controls to cycle track heights. The transport shows
the recording destination and cycle range. On a multi-take clip, choose
**Tomas** to see aligned passes. Drag across a waveform to use a phrase.
Click to use the available pass across the selected clip. A partial pass
preserves the remaining audio. Cmd/Ctrl+Z undoes a swipe including its cuts.

An external agent can [propose a local voice adjustment](docs/AGENT-API.md#audio-workspace-on-port-8096).
Switch between **A · Actual** and **B · Propuesta** to hear the phrase in sync.
Apply or discard before returning to the timeline.

On localhost, click the red record button or press R to record the selected
microphone as mono WAV on the selected track. Use + Pista first when starting
with an empty arrangement. The selected track is excluded from the backing
while recording. Use headphones. The microphone is not
monitored back to the speakers. Press Space or R to finish, Escape to cancel.
Recording starts at the playhead and stops by the 10-minute project boundary.
With Cycle enabled, R records continuously from the start of the marked
range. The backing repeats on the audio clock for up to 10 minutes per
recording. Space or R keeps completed passes and the last partial pass
(ignoring tails under 40 ms for typical ranges). Escape during cycle recording
keeps completed passes only. All passes stay on the same track.
Use the take menu on each clip to audition versions independently. The last complete pass
starts selected. Split with S and select a pass per fragment to combine takes.
Saving keeps the complete recording. WAV export uses the chosen fragments.
Select a recorded clip and use Recuperar anterior to restore the underlying
audio, even after reopening. Playback and capture share a clock,
but device latency is not calibrated. Save the project to keep the recording.
See [synthetic recording checks](test_workspace_recording.js).

The title menu creates, renames and opens projects. With the local catalog, Cmd/Ctrl+S asks for a name on first save.
In direct-file mode it asks for a folder and write access. The first save copies used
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
- **Track colors** tell imports apart. Each MIDI or audio file you import gets
  its own color (stripe on the track, tinted regions); change one with the
  swatch beside the track name. Sessions saved before this show no color.
- **Manage tracks on their rows:** click a name to rename, Duplicate to copy,
  or Remove to remove it. Check several tracks and use **Remove selected tracks**
  to remove them together after confirmation. **Select MIDI parts** selects a
  whole imported file. Single-track removal is immediate and undoable.
- The **sessions sidebar** offers templates, Open session file, **Save session**,
  and sessions saved on this computer. Save writes the arrangement and all audio
  to the local Python server's SQLite database. Other browsers see the same list.
  A fresh browser opens the latest saved session. Edits need an explicit save;
  stale browser saves are rejected with a separate-copy recovery action.
  See [local saves](docs/LOCAL-SAVES.md) for storage, recovery, and static-server migration.
- **Region actions** appear above the timeline when you select a region. Delete
  removes the selection, Cmd/Ctrl+D duplicates a region, and Escape clears it.
  In the piano editor, Delete removes only the selected note, never the region.
  Undo/redo restores edits. These shortcuts do not interfere with typing.
- **Export MIDI** beside a selected piano region downloads only that region
  with session tempo, 4/4 meter, and leading silence preserving song position.
  Render vocals from bar 1, then import the WAV at beat 0. See
  [MIDI export](docs/MIDI-EXPORT.md) for scope, precision, and overlap limits.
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
  audio, a continuously scrollable piano roll for notes, and a 16-step grid
  for drums. The piano roll spans the whole region; scroll horizontally
  through bars and vertically through the full pitch range instead of paging
  with arrow buttons. Use the piano roll −/＋ controls or Ctrl/Cmd + wheel to
  zoom around the pointer.
  **Focus editor** gives it more room. Secondary controls live in **Region
  details**; keyboard hints are available under **Keyboard shortcuts**.
- Everything plays together on one clock. Piano and drums use deterministic
  synth voices, so live playback and WAV export come from the same engine.
- **Save session** stores all audio, notes, and drum steps on this computer.
  The browser also maintains an internal recovery draft; it is not the shared save.
- **Export MP3** (header) renders only the tracks you can hear: muted tracks
  are skipped, Solo is respected, silent and empty tracks are left out, and the
  file ends at the last active sound. The button shows how many tracks count
  (for example "2 of 3 tracks"). The result is a 128 kbps stereo MP3 encoded
  locally by `ffmpeg` through `serve.py` (macOS: `brew install ffmpeg`). If
  ffmpeg or the server is unavailable (or still running an older `serve.py`: restart it) nothing is downloaded and a message says why, so an `.mp3` file is always a real MP3.
  **WAV** beside it exports the same active tracks as stereo 44.1 kHz WAV.
  Both refuse silent or clipped output instead of auto-normalizing.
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
  supported JSON commands while the studio page is open. The mirror contains
  arrangement data and audio metadata, not audio bytes or a portable backup.
  Check the resulting session to confirm an edit; importing audio remains a
  browser action. See [docs/AGENT-API.md](docs/AGENT-API.md).
- MVP limits: 32 tracks, 10 minutes, 80 MB of audio (about 38 minutes of decoded stereo in use), 4/4, no audio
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

## Legacy command-line audio export

The studio's **Export WAV** needs no Python audio packages (MP3 also needs `ffmpeg`). The separate
legacy `timeline.py` renderer needs them:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python timeline.py projects/my-song
```

The legacy renderer writes a 48 kHz `mix.wav` in that audio project's directory;
it does not render the unified `.simpledaw` session.
Use original or synthetic audio you have permission to use.

## Known boundaries

- The unified studio is the product surface; the legacy editors are kept
  for reference and are not linked from the studio.
- MIDI export supports one selected piano region with song position retained;
  no whole-session or drum MIDI export, no audio
  time-stretching, and no per-region loops.
- Studio piano/drum voices are deliberately simple synths; imported audio
  plays as-is.
- Recording has no microphone latency compensation. Real microphone
  hardware and transcription quality on real singing remain to be evaluated;
  synthetic microphone tests do not establish either.
- External singing apps and voice models are deliberately not bundled.
- This is a trusted local prototype, not a public or multi-user service.

## Validation

```sh
npm test
.venv/bin/python -B -m unittest test_melody_server test_export_mp3 test_midi_audio test_midi_projects test_standalone -v
```

The renderer tests require the environment installed above.
Tests use disposable fixture directories, not real song projects.
See [validation history](docs/VALIDATION.md) for recorded checks and
[recording review](docs/RECORDING-REVIEW.md) for the isolated browser runner
and its requirements. Historical test counts describe their individual passes,
not a release certification. Cross-browser behavior, real microphone latency,
and subjective sound/transcription quality are still open.

## Project context

- [MVP direction](docs/PRODUCT.md)
- [Extraction record](docs/EXTRACTION.md)
- [Source-file hashes](docs/source-manifest.json)
- [Voice integration lessons](docs/VOICE-LESSONS.md)
- [Interface mechanism references](docs/inspiration/README.md)

MIT licensed. Original copyright and license are retained in `LICENSE`.
