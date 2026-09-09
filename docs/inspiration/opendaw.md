# openDAW

- **Source:** [github.com/andremichelle/openDAW](https://github.com/andremichelle/openDAW), live at [opendaw.studio](https://opendaw.studio)
- **What it is:** a full web DAW — timeline, piano panel, mixer, devices, WASM engine.
- **License:** AGPL v3. Inspiration only. Do not copy code, layout, assets, or branding.

## Load-bearing mechanisms

1. **One project graph, several views.** Timeline regions and piano-roll notes are
   two ways to see the same objects. Editing in one view does not invent a second song.
2. **Playhead is a spatial index.** Clicking the ruler or empty time seeks. Playback
   resumes from that index. The UI clock and the audio clock are the same number.
3. **Notes are events.** Pitch, start, duration, and velocity are properties of one
   object, not a drawn rectangle that happens to make sound.
4. **Mix is a later cause.** Devices and the mixer change presentation after the
   note map exists. They do not rewrite the composition to sound “produced.”

## Steal

- Keep MIDI view and the production-lab stages pointed at the same JSON composition.
- Treat the red line as the only playhead.
- Leave Stage 2 (sound) and Stage 5 (mix) off the note map.

## Refuse

- Porting the box graph, WASM engine, device rack, or studio chrome.
- AGPL code, icons, Sass, or “looks like openDAW.”
- Building a second project format beside `timeline.json`.

## Apply

Now: stage switching must not reset the playhead, so Idea and Arrangement can be
compared at the same beat. Later: the piano roll writes into the same project the
audio editor already saves.
