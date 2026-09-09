# Voice integration lessons

These are selected local findings from `../music_creation`, not freshly
verified vendor guarantees. Original source notes remain in that project:

- `SYNTHV-AGENT-KNOWLEDGE.md`, updated 2026-09-08.
- `DIFFSINGER-AGENT-KNOWLEDGE.md`, updated 2026-09-09.

## Reuse now

- An imported vocal render should share timing, seek, looping, mute, and gain
  with its guide notes. Store placement explicitly, not in a renamed file.
- Keep a fingerprint of the notes and tempo used for a vocal render. Later
  note edits can make the take stale; flag that rather than implying it updated.
- A render that exists on disk may still be silent. Check decoded duration,
  sample data, and audible output before calling generation successful.
- Use small controlled comparisons and record what changed. A successful
  parameter call does not establish an audible improvement.

## Keep outside the MVP runtime

- SynthV and OpenUtau are optional external renderers, not required to open the DAW.
- Do not copy installed voice banks, application binaries, bridge state, or
  recordings. Voice licensing and export restrictions vary by product and bank.
- SynthV versions have different API and export behavior. Discover capability
  and licensing rather than assuming an installed voice permits usable export.
- DiffSinger expression controls depend on the selected model. Source notes
  report parameters that were accepted but had no audible effect on some banks.
- Phonemizer, language, pitch range, and render-path behavior require explicit
  checks when an external singing integration is eventually approved.

## What is not established

One preferred voice or mixing recipe is not a universal quality ranking.
The source experiments are useful hypotheses and debugging evidence, not
product defaults for every singer, language, or musical style.
