# Simple DAW: MVP direction

Approved direction, 2026-09-09: separate the software product from content
production. Bring forward the useful parts of existing music tools instead of
copying the whole content studio or starting another feature-heavy DAW.

## Intended experience

Open a project, make or import a musical idea, arrange it, listen, edit, save,
and export. Human and AI should be able to inspect and change the same
arrangement without maintaining competing versions.

## Principles to preserve

- Readable project data and non-destructive edits.
- Direct manipulation, clear timing, undo, and easy A/B listening.
- A small set of visible controls before advanced options.
- Audio and MIDI should eventually share transport and project ownership.
- Hear the result before claiming an improvement. A waveform or meter is not
  evidence that the musical result is good.

## Unified studio (implemented 2026-09-09)

`studio.html` is now the primary interface: one arrangement where audio,
piano (MIDI), and drum tracks share one transport, one timeline, and one
undo history. Big actions are explicit: Add Audio, Add Piano, Add Drums,
Import MIDI, Save session, Export WAV.

- One selected region is edited in a bottom panel: waveform + trim for
  audio, piano roll for notes, a 16-step grid for drums.
- Piano and drums use deterministic built-in synth voices; the same engine
  feeds live playback and WAV export so what you hear is what exports.
- Sessions are portable `.simpledaw` files with audio embedded; the browser
  also autosaves a local draft via IndexedDB.
- Export renders the whole arrangement offline to stereo 44.1 kHz WAV and
  refuses silent or clipped output instead of auto-normalizing.
- Export MIDI beside a selected piano region downloads its notes as standard
  type 0 MIDI with tempo, 4/4, and arrangement position (leading silence).
  See [MIDI export](MIDI-EXPORT.md) for scope and vocal alignment.
- Explicit MVP limits: max 32 tracks, 10 minutes, 80 MB of audio, 4/4 only,
  no audio time-stretching.

The extracted `editor.html` and `midi_editor.html` remain as legacy tools,
not the product surface.

Do not add plugins, accounts, cloud collaboration, voice-model management,
or a new framework merely because the source experiments used them.

## Acceptance target

Luis can create a short arrangement, hear it, change it, reopen it without
losing edits, and export what he heard. Use a synthetic or original test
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
  confirmation. Storage failure degrades to an in-tab warning, never data loss.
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

One home per action. The top header keeps only Export WAV and a panel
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
and browser checks establish behavior; Luis's use establishes ease and taste.

Next candidates, outside this pass: split at playhead, move notes directly,
track reordering, instrument choice, and a recoverable session browser. Keep
these pending until the everyday workflow above is working well.
