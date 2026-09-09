# Simple DAW

## Product boundary

Build a small, easy-to-use, local-first DAW. This is a software product, not
the AI Content Studio or a song-production workspace.

Human and AI should work on the same readable project data. Preserve the
human's listening and editing decisions; do not hide changes behind automation.

## Scope

- Reuse selected, tested mechanisms from `../music-edit`.
- Carry forward relevant findings from `../music_creation`, with their limits.
- Keep songs, recordings, generated media, voice models, personal references,
  and experimental projects out of the source repository.
- Do not change the source projects as part of work here.
- Start with the extracted baseline. A unified audio/MIDI project, polished UI,
  and integrated export are follow-up work, not completed features.
- No hosted services, paid generation, voice-bank installation, or publishing
  without explicit approval.

## Engineering

- Prefer the existing small Python and browser-JavaScript stack.
- Keep edits non-destructive. Audio files are inputs, never overwritten.
- Keep local servers bound to loopback. This prototype is not an authenticated
  multi-user server and must not be exposed publicly.
- Verify persistence, timing, and audio behavior, not only visual appearance.
- Put disposable test projects in temporary directories, never real song folders.
- Never commit credentials, user projects, generated media, caches, or models.
- Read `README.md` and `docs/EXTRACTION.md` before changing the baseline.
- Preserve upstream license attribution.
