# Extraction record

Date: 2026-09-09.

## Sources

- `../music-edit`, Git HEAD `b9fdc47`, plus its current working-tree changes.
  This is a selected working-tree extraction, not a clean upstream release.
- `../music_creation/SYNTHV-AGENT-KNOWLEDGE.md`.
- `../music_creation/DIFFSINGER-AGENT-KNOWLEDGE.md`.

The source projects remain unchanged. Their Git histories, uncommitted work,
song projects, media, virtual environments, voice banks, and experimental
rendering bridges are not moved into this repository.

## Product boundary

`simple-daw` owns the software MVP. `ai_content_all_in` remains the content
studio. `music-edit` and `music_creation` remain the original prototypes and
research references, not runtime dependencies for the new project.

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

This project has its own local Git repository. It is not a submodule of the
content studio. No content-studio snapshot was committed or pushed by the
earlier attempt: that commit was stopped by Droid-Shield.

Do not bypass or retry that blocked content-studio commit as part of this
extraction. Only selected DAW source files belong here.
