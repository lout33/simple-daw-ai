# Selected-region MIDI export

Select a piano region in the unified studio and choose **Export MIDI** beside
Edit region. This downloads `<region-name>-song-position.mid`. Empty regions
show an inline instruction to add notes. Audio, drum, batch-track, and missing
selections do not offer the action. Invalid data or ambiguous same-pitch
overlaps fail before a download is created.

## Placement and singing workflow

The file uses the arrangement's origin, not the region's origin. A region at
beat 8 with a note at local beat 0.5 exports that note at MIDI beat 8.5. Leading
silence is intentional; empty time through the region's end is retained in the
end-of-track event. There is no placement-mode switch or automatic rebasing.

1. Select only the edited vocal melody region and export it.
2. Import the MIDI into Synthesizer V at the song origin, using the exported
   session tempo. Add lyrics and choose a singer there. Check the imported
   first-note position; an external app may offer its own placement options.
3. Render the vocal WAV **from bar 1 / song origin**, retaining leading silence.
4. In Simple DAW, use **Return to start**, then **Add Audio** to import the WAV
   at beat 0. The existing accompaniment remains in place.

A render trimmed to the first sung note will need manual placement at that
note's arrangement position. Do not assume such a render begins at the region
start: the region itself can contain leading rests. Simple DAW does not infer
external render offsets. The same origin rule applies when reimporting this
MIDI: return to start first, otherwise Import MIDI adds the playhead offset.

This is a documented transfer contract. Synthesizer V import, lyric editing,
voice rendering, and listening have **not** been verified by this feature's
automated checks. No external singing app or real project was changed.

## Supported scope and precision

- Standard MIDI File type 0, one track, MIDI channel 1, 9600 ticks per quarter.
- All notes in exactly the selected piano region, even when one individual
  note is selected in its editor. Other regions, bass/chord tracks, drums,
  audio, loop range, mute/solo, and mixer gains do not affect the export.
- Pitch is exact. Absolute note starts and ends round to the nearest tick
  (at most 1/19200 beat error per endpoint, 1/9600 beat per duration).
- Velocities round from the studio's 0–1 scale to MIDI's 1–127 note-on range.
  Reimport maps MIDI velocity 1 to the studio's minimum .01.
- Session tempo is written at tick zero as microseconds per quarter, rounded
  to the nearest integer. The time signature is 4/4 at tick zero.
- At a shared tick, note-offs precede note-ons, with pitch ordering for ties.
  Repeated notes that touch and chords with different pitches work.
- Overlapping notes of the **same pitch** are rejected with an instruction to
  shorten or move them. MIDI receivers can pair their note-offs differently;
  this exporter does not silently shorten notes or distribute voices across
  channels. It does not make a polyphonic region into a monophonic vocal.
- No lyrics, singer, vocal audio, sustain/pitch-bend/controllers, instrument
  programs, tempo changes, whole-session export, or drum MIDI export.
- Export is read-only: no project edit, selection reset, draft save, or undo
  entry. Existing studio limits and audio/WAV export behavior remain.

## Repeatable validation

`npm test` includes `test_midi_export.cjs`: independent SMF header/event
inspection, tempo/meter, fractional beats, note-off ordering, velocity,
selection scope, invalid/empty/overlap failures, determinism and immutability,
and reimport timing past the first 64-beat import chunk.

Browser checks require `agent-browser` and an isolated read-only server:

```sh
python3 -m http.server 18104 --bind 127.0.0.1
# In another terminal from this checkout:
node scripts/test-midi-export-browser.cjs
```

The runner creates a unique browser session and temporary synthetic fixture,
downloads the real file, compares it to the serializer output, imports that
file through the studio file input, verifies timing and scope, checks draft,
selection and undo/redo preservation, and exercises empty and non-piano
selection states. It closes its browser and prints its temporary artifact path.
It refuses a live DAW backend or nonempty starting draft.
