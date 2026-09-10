# DAW inspiration lab

A mechanism library extracted from `music-edit` for `simple-daw`. Study other editors to reuse *workflows*,
not skins, code, or product identity.

```text
hear a mechanism -> name what it causes -> keep our JSON project -> apply the smallest version
```

## Rule

- **Steal** a cause: playhead is truth, notes have duration edges, tap makes sound.
- **Refuse** a clone: openDAW's chrome, ButtonBass's cube, Logic's mixer layout,
  Audition's spectral view, any trademark, screenshot-as-UI, or AGPL source.

The product goal stays: **readable project data shared by human and AI**.
The current audio timeline and MIDI sketches are still separate JSON files;
unifying them is future work, not a completed feature.

## Cards

| Card | Source | Mechanism to steal now |
| --- | --- | --- |
| [openDAW](opendaw.md) | web DAW, AGPL | one project, two views; notes are events |
| [ButtonBass](buttonbass.md) | browser loop mixer | sound on first click; roles as families |
| [Logic Pro](logic-pro.md) | desktop DAW | edge-resize, velocity, undo, snap |
| [Adobe Audition](adobe-audition.md) | desktop editor | playhead and loop as transport truth |

## Applied in this prototype

1. Audio and MIDI views share `python3 serve.py` on port 8094, with separate arrangements.
2. Piano roll: undo/redo, drag a note's edge to change length, velocity drawn on the note.
3. Beat section: four editable drum lanes share the note map, transport, tempo, loop, playhead, and undo/redo.
4. MIDI transport: an eight-bar blank sketch, editable loop region, snap on/off, and ruler seeking.

For these legacy editors, later: velocity lane, MIDI file export, wiring the piano roll into the
audio `timeline.json` clips, mixer channel strips. The unified studio now supports
[selected-region MIDI export](../MIDI-EXPORT.md).

## Interactive piano and ear-training resources

Use these as listening companions while building and reviewing MIDI sketches.
The practice loop is: play or listen without looking first, describe the
feeling, then reveal the note/chord name and compare what you heard.

| Resource | Best use | Link |
| --- | --- | --- |
| Musicca Virtual Piano | Simple click/keyboard piano with note names, chords, scales, and recording | [Open piano](https://www.musicca.com/piano) |
| PianoPath | Playable piano plus highlighted chords/scales and built-in ear-training games | [Open PianoPath](https://pianopath.vercel.app/) |
| Recursive Arts Virtual Piano | More piano-like sound, sustain, metronome, recording, and MIDI input | [Open Recursive Arts](https://recursivearts.com/virtual-piano/) |
| Fortepian | Identify single notes, intervals, chords, scales, and rhythms by ear | [Open Fortepian](https://fortepian.io/) |
| Musicca Ear Training | Guided exercises for intervals, chords, scales, rhythms, instruments, and genres | [Open ear training](https://www.musicca.com/ear-training-app) |

### Suggested first session

1. Open [Musicca Virtual Piano](https://www.musicca.com/piano) and play C, then G,
   then C again. Notice how the final C feels like arrival.
2. Play the same short melody alone, then under a C-major chord and an A-minor
   chord. Describe the emotional change before checking the labels.
3. Use [Fortepian](https://fortepian.io/) for five minutes of note or interval
   identification. Sing the answer before clicking it.

These links are external practice tools; the source of truth for our own
sketches remains the JSON files in `midi_projects/`.
