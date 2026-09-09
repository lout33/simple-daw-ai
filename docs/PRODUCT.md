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
