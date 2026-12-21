# Simple DAW — Product Direction

## AI-first audio workspace

Product decision · 2026-12-14

The musician decides what to perform, which take to keep, where each sound
belongs, and whether the result feels right. The timeline is for recording,
placing, and listening. AI handles the technical work behind those decisions.

| Place | Responsibility |
| --- | --- |
| Timeline | Select the recording destination, record in a loop, audition takes, move and trim clips, align phrases, and hear them in context. |
| AI processing | Interpret the requested sound, choose and apply cleanup, level matching, EQ, compression, reverb, and transitions within the requested scope. |
| Review | Identify the affected passage, compare original and processed audio at the same position, keep the result or undo it. |
| Local project | Preserve original assets, stable track and clip IDs, edit history, and enough processing data or rendered audio to reopen and export the approved sound. |

### Example session

Record three passes of a line. Pick take 2 and align its first syllable with
the backing. Ask the agent to bring the voice closer and soften the room sound
on the last word. The agent previews that change on the selected phrase (or
attaches a processed take via a project-local script). The singer switches
between versions while the loop plays. The surrounding clips, timing, and other
takes stay intact. No plug-in window is needed.

### Core principles

- **Readable project data and non-destructive edits:** Plain `project.json` +
  `assets/` + `scripts/` folders on disk; source audio is never overwritten.
- **Direct manipulation & clear timing:** Recording destination, cycle range,
  take comping, zoom, and clip placement stay unmistakable and one click away.
- **Small visible surface:** Before adding a persistent control, ask whether
  the musician needs it while performing, positioning, or judging audio. Keep
  technical parameters and effect chains in the processing/script layer. A full
  mixer, plug-in rack, and permanent technical inspector stay out of the default
  workspace.
- **Compare by ear:** Hear the aligned A/B result before accepting an edit. A
  waveform or parameter readout is not evidence that the musical result improved.

### Priorities

1. Keep the destination track, pre-roll, and recording range unmistakable; keep
   take selection, loop boundaries, zoom, and precise clip placement effortless.
2. Make phrase comping across takes seamless, keeping transitions smooth and
   every original pass recoverable.
3. Expand scoped AI/script workflows with aligned before/after listening and
   one-step undo, verifying that approved versions survive save, reopen, and
   export cleanly.
