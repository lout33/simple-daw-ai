# Extraction record

Date: 2026-09-09.

## Sources

- Earlier local `music-edit` prototype (commit `b9fdc47`, plus working-tree edits).
- Earlier local singing-synthesis notes (`SYNTHV-AGENT-KNOWLEDGE.md`,
  `DIFFSINGER-AGENT-KNOWLEDGE.md`).

Those original prototypes remain external references, not runtime dependencies.
Their Git histories, song projects, media, virtual environments, voice banks,
and experimental rendering bridges are not included in this repository.

## Product boundary

`simple-daw` owns the standalone DAW software. Song production projects and
experimental audio assets stay outside this repository.

## Lessons selected

- One readable arrangement that a human and agent can both inspect.
- Non-destructive placement, trim, gain, and mute.
- Explicit timing and a shared clock for notes and imported vocal audio.
- Preserve undo/redo and save/reopen behavior before simplifying the interface.
- Compare audible changes, not just control values.
- Keep external singing tools optional; imported audio is the first boundary.

See `PRODUCT.md` for the intended MVP and `VOICE-LESSONS.md` for limitations
of the source singing experiments.

## Standalone adaptations

- Server starts a blank audio project on loopback port 8094 by default.
- Removed content-studio lesson, song, generated-audio, and external singing routes.
- MIDI startup is blank, with all sketch files visible and one basic synth kit.
- Removed source-song branding, file filtering, and fixed stem-color assignments.
- New-project creation uses zero-based tracks and refuses to overwrite timelines
  or imported media. Repeated browser uploads receive unique filenames.
- Offline export uses neutral gain/trim/placement instead of the old song-specific
  effect chain. Mono/stereo inputs are resampled to 48 kHz.
- Export rejects empty/all-muted arrangements, clipped output, and existing
  destination files rather than silently overwriting or auto-normalizing.
- The original stage-based MIDI internals remain inactive in this extraction;
  removing that legacy structure belongs to a later simplification pass.

See `source-manifest.json` for the exact copied-file inventory and original hashes.
The new standalone tests and product documents are not upstream files.

## Repository status

This project is a standalone Git repository containing only DAW source files,
tests, and documentation — no user songs, recordings, or voice models.
