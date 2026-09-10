# Recording and melody extraction review

Reviewed on 2026-09-09. Ready for a local feature commit, with the limits below.

## How it works

- `studio-capture.js` requests microphone access only after Start. The
  AudioWorklet captures mono PCM after the four-beat count-in using the
  same sample clock as playback. Stop keeps the take; cancellation and
  errors release the microphone. The take is added as an ordinary audio
  region and participates in undo, autosave, and portable session files.
- `studio-melody.js` resamples the selected audio trim to mono 22.05 kHz
  and sends it to a worker. `melody-worker.js` runs the locally built
  Basic Pitch model, preferring WASM. No hosted inference or audio upload
  is used. Cancellation terminates the worker; repeated takes reuse the
  model briefly before an idle timeout releases it.
- `StudioCore.appendMelody` preserves source audio, converts inferred
  timestamps into session beats without quantizing them, and creates
  editable piano regions. Original/notes previews do not alter the mix.
- Live MIDI playback renders short sections ahead of the playhead rather
  than synthesizing the entire arrangement before Play. Export continues
  to use the same deterministic synthesis engine.

## Review fixes

- Kept sustained inferred notes intact across region boundaries, avoiding
  unintended new attacks in playback and export. Added regression coverage.
- New/template sessions stop playback and retain immutable audio buffers
  needed by Undo. The studio browser test now verifies restoration and
  playback of the previous audio arrangement.
- Browser tests wait for dialog close events and completed stash updates;
  template checks assert actual drum controls and relative stash counts.
- README documents `npm ci` and `npm run build:melody` for a fresh checkout.

## Verified

- 54 JavaScript tests and 20 Python tests pass.
- Optional melody asset build, JavaScript syntax, and diff whitespace checks pass.
- 12 studio browser workflows pass, including audio preservation, Undo,
  portable save/reopen, live playback, and finite, audible WAV export.
- 12 melody workflows pass with real Basic Pitch weights and synthetic
  microphone input through the actual AudioWorklet. These cover cancellation,
  permission errors, microphone release, trim placement, unchanged source
  bytes, preview PCM, repeated inference, recording, undo/redo, and persistence.
- Reload restores the identical project after recording and extraction.
- Six playback checks pass: long MIDI import, bounded synthesis, pause,
  seek, cancelling startup, and contiguous loops. First scheduling took
  4.3 ms in the final headless test with 2,400 notes; this measures source
  scheduling, not physical speaker latency.
- Final synthetic phrase inference: approximately 0.39 s cold / 0.26 s warm.
- Both existing timeline and 24-track interaction test runners pass.

The combined browser runner needs the installed `agent-browser` CLI and
a read-only static server started from the repository in another terminal:

```sh
python3 -m http.server 18097 --bind 127.0.0.1
```

Then run from the repository root:

```sh
node scripts/test-recording-browser.cjs
```

It creates and closes its own isolated browser session. Tests reject a live
DAW backend. The built melody assets must be present before this run.

## Limits

This is a local MVP. Real microphone hardware, compensation for device
latency, other browsers, and transcription quality on real singing have
not been verified by this review. Tests use synthetic microphone input;
they do not establish listening approval. Extraction is limited to
0.1–60 seconds and needs human correction, especially for mixed/noisy audio.
The result is editable notes within a `.simpledaw` session. Selected piano
regions now support [MIDI export](MIDI-EXPORT.md); external singing-app import
and listening are separate validation steps. Generated bundles, model weights, recordings,
and test media remain outside Git.
