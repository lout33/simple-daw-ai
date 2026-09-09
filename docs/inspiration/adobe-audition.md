# Adobe Audition

- **Source:** desktop waveform editor transport (mechanism study, no UI clone)
- **What it is:** a playhead-first editor. Time is the object you grab.

## Load-bearing mechanisms

1. **Playhead is truth.** Clicking empty time seeks. Playback starts there.
   Stop leaves the line where it died. There is not a second hidden clock.
2. **Loop is a region, not a button that restarts the file.** When the line
   reaches the end of the loop, it wraps and sound continues.
3. **Selection and playhead can differ.** Selecting a clip does not yank the
   playhead unless you click the time ruler / empty time.

## Steal

- Click empty piano-roll time to seek, including while playing.
- Loop the current sketch by default and allow a smaller phrase region.
- Keep the playhead stable while changing editing controls.
- Clicking a note selects and auditions it; it does not steal the playhead during playback.

## Refuse

- Spectral frequency display, clip-gain envelopes, and Audition's panel layout.
- A loop that only retriggers from zero after silence.

## Apply

Carried over: full-sketch loop, selectable phrase regions, and seek-on-click.
Keep one audio clock rather than adding a separate visual playback timer.
