# Simple DAW

## Product intent

Simple DAW is AI-first and local-first. Follow the
[audio workspace direction](docs/PRODUCT.md#ai-first-audio-workspace)
when making product decisions. The user records, chooses takes, positions
audio, and judges the result. AI handles technical editing and effects behind
the scenes. Keep the target and audible result clear, comparable, and undoable.

For the audio workspace (`workspace.html`, port 8096), prioritize recording
and precise placement. Do not turn an agent capability into a new button,
plug-in panel, or mixer by default. A visible control should help the user
perform, arrange, or evaluate audio. Preserve original media and timing unless
a timing change is requested. Keep processing details in project data.

This repository owns the software. Keep song projects and production assets
outside source history.

## Scope and ownership

- Keep songs, recordings, generated media, voice models, personal references,
  and experimental projects out of source history.
- No hosted services, paid generation, voice-bank installation, or publishing
  without explicit approval. Accounts, cloud collaboration, plugin hosting,
  and voice-model management are outside the current product scope.
- Preserve existing uncommitted work; do not reset another task's changes.
- Keep `archived/` local and ignored; do not commit archived legacy code.

## Engineering and validation

- Read `README.md`, `docs/PRODUCT.md`, and `docs/AGENT-API.md` before changing
  the baseline or driving the live application.
- Keep the stack zero-dependency: standard-library Python (`workspace_server.py`,
  `workspace_helper.py`) and vanilla browser JavaScript (`workspace.js`,
  `workspace-files.js`, `workspace-projects.js`, `studio-core.js`,
  `studio-capture.js`, `capture-worklet.js`). Do not add a framework without a
  concrete need.
- Keep edits non-destructive. Never overwrite input audio. Retain media needed
  by Undo, take folders, and save/reopen; regenerate IDs for editable copies.
- Keep servers on loopback (`127.0.0.1`). This is a trusted local tool, not an
  authenticated public or multi-user service.
- Verify behavior appropriate to the change: persistence, undo/redo, timing,
  cancellation/resource release, and audio output where affected. Visual
  inspection alone does not establish audio correctness.
- Use disposable synthetic fixtures and isolated browser storage. Never test
  against real song folders or the user's active session.
- Run `python3 -B -m unittest test_workspace_scripts -v`,
  `node --test test_studio_core.cjs test_clip_editing.cjs`, and the relevant
  disposable browser suites (`test_workspace_*.js`, `test_cycle_takes.js`) for
  affected behavior.
- Keep claims precise: code present, automated checks passing, browser behavior
  inspected, and human listening approval are different kinds of evidence.
- Never commit credentials, user projects, recordings, caches, or models.

## Documentation responsibilities

`README.md` describes what users can do now, how to run it, and current limits.
`AGENTS.md` governs product boundaries and implementation decisions.
`docs/PRODUCT.md` holds product direction and principles.
`docs/AGENT-API.md` documents the browser agent API, `project.json` extensions,
and `workspace_helper.py` script workflows.
