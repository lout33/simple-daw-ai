# Simple DAW

## AI-first audio workspace

Product decision · 2026-12-14

The musician decides what to perform, which take to keep, where each sound
belongs and whether the result feels right. The timeline is for recording,
placing and listening. AI handles the technical work behind those decisions.

| Place | Responsibility |
| --- | --- |
| Timeline | Select the recording destination, record in a loop, audition takes, move and trim clips, align phrases and hear them in context. |
| AI processing | Interpret the requested sound, choose and apply cleanup, level matching, EQ, compression, reverb and transitions within the requested scope. |
| Review | Identify the affected passage, compare original and processed audio at the same position, keep the result or undo it. |
| Local project | Preserve original assets, stable track and clip IDs, edit history and enough processing data or rendered audio to reopen and export the approved sound. |

### Example session

Record three passes of a line. Pick take 2 and align its first syllable with
the backing. Ask the agent to bring the voice closer and soften the room sound
on the last word. The agent previews that change on the selected phrase.
The singer can switch between versions while the loop plays. The surrounding
clips, timing and other takes stay intact. No plug-in window is needed.

### Priorities for the next iterations

1. Make the destination track and recording range unmistakable. Keep take
   selection, loop boundaries, zoom and precise clip placement easy to reach.
2. Make it easy to choose the best phrase across takes. Keep transitions
   smooth automatically and leave every original pass recoverable.
3. Support a scoped AI edit with aligned before/after playback and one-step
   undo. Verify the chosen version survives save, reopen and export.

Before adding a persistent control, ask whether the musician needs it while
performing, positioning or judging audio. Keep technical parameters and effect
chains in the processing layer. A full mixer, plug-in rack and permanent
technical inspector are outside the default workspace. Existing manual
controls can remain available while the interaction design evolves.

This is the target workflow. Automated effect processing and the comparison
flow above are design goals. The original studio agent API alone does not
provide them in the audio workspace.

## Earlier studio direction

Approved direction, 2026-09-09: separate the software product from content
production. Bring forward the useful parts of existing music tools instead of
copying the whole content studio or starting another feature-heavy DAW.

## Reflection on the current app (2026-09-09)

The extracted baseline has become a unified studio. The strongest product
promise is a short path from a recorded, imported, or written idea to an
editable arrangement that survives reopening and can be exported. Human and
AI share that arrangement; the human retains musical judgment.

The risk now is broadening the feature list before that path is dependable
in everyday use. Recording and melody extraction add a useful entry point,
but synthetic microphone and model tests do not tell us whether singing an
idea and correcting its notes feels good or lands in time on real hardware.
Recent sessions help recovery but do not replace a portable backup.

Proposed next priority: evaluate one short arrangement end to end with a real
microphone, deliberate note correction, save/reopen, and playback/export
comparison. Record specific friction before choosing the next feature.
This is an evaluation target, not a claim that the listening test has passed.
Follow with the smallest fixes to timing, recovery, or editing that it exposes.

The sections below retain the implementation history. Candidate features are
not commitments; the README and AGENTS.md summarize the current baseline.

## Intended experience

Open a project, make or import a musical idea, arrange it, listen, edit, save,
and export. Human and AI should be able to inspect and change the same
arrangement without maintaining competing versions.

## Principles to preserve

- Readable project data and non-destructive edits.
- Direct manipulation, clear timing, undo, and easy A/B listening.
- A small set of visible controls before advanced options.
- Audio and MIDI share transport and project ownership; preserve that unity.
- Hear the result before claiming an improvement. A waveform or meter is not
  evidence that the musical result is good.

## Unified studio (implemented 2026-09-09)

`studio.html` is now the primary interface: one arrangement where audio,
piano (MIDI), and drum tracks share one transport, one timeline, and one
undo history. Big actions are explicit: Add Audio, Add Piano, Add Drums,
Import MIDI, Save session, Export MP3 (WAV beside it).

- One selected region is edited in a bottom panel: waveform + trim for
  audio, a continuously scrollable piano roll for notes, and a 16-step grid
  for drums. The piano roll keeps the whole region in one view and uses
  native horizontal and vertical scrolling for timing and pitch navigation.
  Compact zoom controls and Ctrl/Cmd + wheel keep detailed note work close
  to the pointer.
- Piano and drums use deterministic built-in synth voices; the same engine
  feeds live playback and WAV export so what you hear is what exports.
- Sessions are portable `.simpledaw` files with audio embedded; the browser
  also autosaves a local draft via IndexedDB.
- Export renders the active tracks (heard under mute/solo, above zero gain,
  with content) offline to stereo 44.1 kHz and stops at the last active sound.
  MP3 (128 kbps) is encoded locally by ffmpeg via `serve.py`; WAV is a
  separate header button, never a silent substitute. Silent or clipped output is refused instead of
  auto-normalizing.
- Export MIDI beside a selected piano region downloads its notes as standard
  type 0 MIDI with tempo, 4/4, and arrangement position (leading silence).
  See [MIDI export](MIDI-EXPORT.md) for scope and vocal alignment.
- Explicit MVP limits: max 32 tracks, 10 minutes, 80 MB of audio (about 38 minutes of decoded stereo in use), 4/4 only,
  no audio time-stretching.

The extracted `editor.html` and `midi_editor.html` remain as legacy tools,
not the product surface.

Do not add plugins, accounts, cloud collaboration, voice-model management,
or a new framework merely because the source experiments used them.

## Acceptance target

The musician can create a short arrangement, hear it, change it, reopen it without
losing edits, and export what they heard. Use a synthetic or original test
fixture, not copied songs or private recordings.


## Everyday editing MVP pass (2026-09-09)

A basic action must be visible where its object lives. Track management cannot
require a selected region: empty tracks need to remain editable and removable.

This pass covers direct track renaming, duplicate/remove controls on every row,
checkbox selection and batch removal, selecting every part of a MIDI import,
region actions beside the timeline, Fit song, and an undoable New session.

## Session sidebar pass (2026-09-09)

Testing a new idea must never cost the previous idea. The left sidebar is the
fast path: New session, four quick-start templates (Blank, Piano sketch,
Drum beat, Piano + Drums at 90 BPM), and a Recent sessions list.

- Replacing the draft (New, Open session, or any template) stashes the current
  arrangement into Recent sessions first, persisted in IndexedDB (max 8,
  oldest pruned first when storage pressure demands it).
- A stashed session reopens with one click and is deleted behind an explicit
  confirmation. Storage failure produces an in-tab warning; that copy may be lost on reload.
  Portable Save session is the lasting backup path.
- Templates are validated `StudioCore` arrangements; Undo still restores the
  previous arrangement after a template start, same as New always did.

## Fixed-viewport shell (2026-09-09)

Everything fits the window: the page no longer scrolls. Header, transport,
arrangement toolbar, seek row, and footer stay pinned; the timeline scrolls
inside its own pane, and the sessions panel scrolls with pinned Open/Save.
The region editor starts collapsed (toggle button in its header, or `E`) and
opens automatically when a region is selected; tall editors scroll internally
so the timeline never disappears. The one-time import hint hides once tracks
exist.

## Panel de-duplication (2026-09-09)

One home per action. The top header keeps only Export MP3 (with a small WAV option) and a panel
show/hide toggle (button or `S`); New session, Open session, and Save session
live only in the sidebar. The hidden panel leaves layout entirely so the
timeline gains the full width.
New session and batch removal ask for confirmation with Cancel initially
focused. Single-region/track removal stays immediate and undoable. In the piano
editor, Delete targets only the selected note; held Delete cannot cascade into
deleting its region. Adding or dragging a region clears track checkboxes so
the selection toolbar always describes the action's actual target.
Removal changes the arrangement only; original audio assets remain available to
Undo. New MIDI imports carry a group ID, so importing the same filename twice
creates independent groups. Older MIDI sessions use matching region filenames
as a fallback for selecting their parts; newly duplicated tracks explicitly
opt out of this fallback and remain independent.

Acceptance: create/import an idea, rename an empty track, remove one region
without removing its track, remove a MIDI's parts together, undo/redo, duplicate
without sharing note IDs, start fresh and undo, save/reopen, and fit a long song.
Text editing must never trigger the arrangement's Delete shortcut. Automated
and browser checks establish behavior; real musical use establishes ease and taste.

Next candidates: split at playhead, move notes directly, track reordering,
and instrument choice. A browser-local recent-session list is now implemented;
it is not a guaranteed backup. Keep new editing features pending until the
everyday workflow above is working well.

## Voice recording and melody extraction (2026-09-09)

Sing an idea against the arrangement, then turn it into editable notes. Both
actions live beside the arrangement: **Record voice** in the add-buttons row,
**Extract melody** in the audio region editor.

- **Record voice:** four count-in beats against the current tempo, then a
  microphone take (max 60 s) placed as a new audio track at the playhead.
  Cancel before or during the take discards it. The recording is non-destructive
  like any audio clip and undoable.
- **Extract melody** runs Spotify's Basic Pitch v1.0.1 entirely on this device:
  the model and WASM binaries are vendored under `vendor/melody/`, no network
  calls, no uploads. Up to 60 s of the selected, trimmed audio renders offline
  to mono 22.05 kHz, then a dedicated Web Worker produces editable piano notes
  beside the original clip. Notes land at the trimmed region's start beat.
- The original audio is never modified. Undo removes the melody track; redo
  restores it. The worker is released after idle so repeated takes stay cheap.
- Limits: one melody track per extraction, mono pitch only (no chords/lyrics),
  accuracy drops on polyphonic or noisy input.

Acceptance: select part of an audio region, extract, get editable notes at the
right position, compare with Listen to original / Listen to notes, undo/redo, cancel mid-extraction
without arrangement changes, save/reopen with both audio and inferred notes.

## Voice-to-melody usability pass (2026-09-09)

The primary path is record → choose a phrase → extract → listen and edit.
Recording opens a setup screen before requesting microphone access, with start
position, tempo, and take limit. Explicit Start leads to a visible four-beat
count-in, elapsed time, a real input meter, and Keep/Discard controls. Errors
remain in the dialog with recovery guidance; dismissing restores the studio.

The audio editor places waveform, From/To, selected duration, and isolated
listening beside extraction. Invalid phrase lengths explain the limit before
extraction can start. Region metadata and duplicate/remove actions are folded
under Region details. Extraction progress uses actual worker progress.

New notes open in Focus editor, with the first notes' bar and an octave near
their median pitch visible. Listen to original uses the extraction's saved
source trim; Listen to notes uses the existing synth for that track. These
previews are temporary and do not write mute/solo, placement, or history.
Back to arrangement restores the timeline; Edit source audio returns to trim.
Focus is a view state, not a project-schema change. It temporarily hides the
timeline to make room for editing, while keeping transport available.

Existing limits still apply: no microphone latency correction, one melody
line, no lyrics or pitch bends, and imperfect transcription on noisy or mixed
audio. Behavioral tests and rendered inspection verify the interaction;
listening to real vocal takes remains the test of musical usefulness.

## Shared local saves (2026-09-09)

Save session now writes complete embedded-media sessions to the Python server's
SQLite store. The sidebar shows shared local saves; browser recovery lists and
portable downloads are removed from the main save UI. Fresh browsers open the
latest save. Explicit saves use optimistic revisions, with a separate-copy action
on conflict. IndexedDB remains internal recovery, never an automatic overwrite of
server music. See [local saves](LOCAL-SAVES.md) for current behavior and migration.
Earlier browser-only session descriptions above record the historical passes.
