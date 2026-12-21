# Agent API

## Audio workspace on port 8096

Use the following page-local API in the open workspace when the user asks for
a voice edit. It requires one selected audio clip. The browser runs the audio
processing locally. An external agent interprets the user's request.

```js
const target = window.workspaceAgent.selection();
if (target) {
  await window.workspaceAgent.propose({
    id: target.id, revision: target.revision,
    lowCut: 75, presenceDb: 1.5, levelDb: -1
  });
}
```

Read the current selection and verify its identity before proposing values.
The proposal replaces the clip's voice settings. To retain prior values, spread
`target.voiceEdit` before the desired changes. Omitted settings default to zero.
Low cut runs from 0 (off) to 250 Hz. Presence is a 3 kHz bell from −12 to
+12 dB. Level ranges from −24 to +12 dB.

A true result means the audition is ready. Leave the A/B choice to the user.
The buttons play the isolated clip, including its track level and pan, with
mute and solo ignored. Applying stores the settings on the clip and creates
one undo step. Discarding leaves project data untouched. Re-read the selection
after acceptance to verify the stored settings. No audio is uploaded.

### Project-local Python scripts (`scripts/`)

For heavier offline DSP, vocal cleanup, harmonies, or stem mixing, place helper
`.py` scripts inside `projects/<song>/scripts/` and use `workspace_helper.py`
(`WorkspaceProject`):

```python
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from workspace_helper import WorkspaceProject, run_ffmpeg_filter

proj = WorkspaceProject.from_script(__file__)
_, clip = proj.find_clip(1, track=1)
proj.extract_clip_wav(clip, "/tmp/in.wav")
run_ffmpeg_filter("/tmp/in.wav", "/tmp/out.wav", "highpass=f=85,acompressor=threshold=-18dB:ratio=2.5")
proj.add_processed_take(clip, "/tmp/out.wav", label="Clean Vocal", original_label="Original")
proj.save()
```

`WorkspaceProject.save()` validates the manifest and replaces `project.json`
atomically without modifying existing files in `assets/`. The local server
exposes `GET /api/projects/<id>/status` (`{revision, modified, scripts}`), so an
open workspace tab detects the new revision and presents a non-blocking
**Recargar** banner that keeps playhead and zoom intact. **Save As** copies
non-hidden files in `scripts/` (skipping `__pycache__`, `.pyc`, and symlinks)
to the new project folder.

### Project notes & quick mixes (`project.json`)

Two optional top-level fields in `project.json` integrate directly with the
Audio Workspace UI and can be authored by humans or scripts:

- **`notes`** (string, up to 200,000 chars): Markdown lyrics and session notes
  shown in the collapsible right-hand **Notas y letra** panel. Timestamps like
  `1:24.5` render as clickable seek buttons; ranges like `1:20.0 – 1:36.0` set
  the cycle loop and seek to the start.
- **`mixes`** (array of up to 8 groups): renders one-click A/B mix switcher
  buttons above the timeline (with optional `1`–`9` hotkeys). Each group has
  `{ label, options: [{ label, key?, color?, on: [trackId...], off: [trackId...] }] }`.
  Switching a preset updates track mute/solo state as a single undoable step.

## Original studio on port 8094

The studio is built to be driven by an agent. The browser keeps a structural
copy of the live session on the local server (no audio bytes), and the server
queues JSON commands that the open page applies within about a second, through
the same validated, undoable path as human edits.

## Reading the live session

```sh
curl -s http://127.0.0.1:8094/api/session
```

Returns `{ project, assets, server_saved_at }`. `project` is the full
Simple DAW v1 JSON (tracks, clips, notes, IDs). `assets` lists imported audio
metadata (id, name, type, duration). Use the IDs from here to target commands.

## Sending a command

```sh
curl -s -X POST http://127.0.0.1:8094/api/command \
  -H 'Content-Type: application/json' \
  -d '{"op":"setTempo","args":{"bpm":96}}'
```

The command is queued; the open studio page picks it up, applies it, and
autosaves. Each command becomes one undo step. Invalid commands are rejected
by the server (unknown op) or by the page (bad references, values out of
range) without changing the arrangement. Only commands sent while the studio
page is open are applied; on load the page skips the queued history and
starts from new commands. Check the status line or re-read `/api/session`
to confirm an effect.

`GET /api/ops` lists the available ops.

## Project commands

References: `track` is a track ID, exact track name, or 1-based index.
`clip` is a region ID, exact region name, or 1-based index within the track.
Beats are quarter notes; bar 1 starts at beat 0.

| op | args | effect |
| --- | --- | --- |
| `setTempo` | `{bpm}` | 40–240. Notes follow tempo; audio keeps its duration. |
| `setMaster` | `{gain}` | Master volume 0–1. |
| `rename` | `{name}` or `{track, name}` | Rename the session or a track. |
| `setLoop` | `{start, end}` or `{}` | Loop range in beats; empty clears it. |
| `addTrack` | `{kind: "piano"\|"drums", name?, start?}` | New track with one empty region. |
| `addRegion` | `{track, start?, length?, name?}` | New empty region on a note track. |
| `addNote` | `{track, clip, pitch, beat, duration?, velocity?}` | One note. Pitch is MIDI 0–127. |
| `setPattern` | `{track, clip, pattern}` | Replace a drums region's notes. Pattern maps `kick`/`snare`/`hat`/`clap` to beat lists, e.g. `{kick:[0,2], snare:[1,3]}`. |
| `moveClip` | `{track, clip, start}` | Move a region, in beats. |
| `resizeClip` | `{track, clip, length}` | Note region length in beats. Fails if notes fall outside. |
| `trimClip` | `{track, clip, trimStart?, trimEnd?}` | Non-destructive audio trim, in seconds. |
| `setGain` | `{track, gain}` | Track volume 0–1.5. |
| `setColor` | `{track, color}` | Track color as `#rrggbb`; `null` clears it. MIDI and audio imports get one color per file automatically. |
| `mute` / `solo` | `{track, on?}` | `on` defaults to true. |
| `duplicateClip` | `{track, clip}` | Copy placed right after the original. |
| `removeClip` | `{track, clip}` | Removes the region (undo restores it). |
| `removeTrack` | `{track}` | Removes the track (undo restores it). |

## UI commands

| op | args | effect |
| --- | --- | --- |
| `select` | `{clip}` | Open a region in the editor. |
| `seek` | `{beat}` | Move the playhead. |
| `play` / `stop` | `{}` | Playback. Browsers may block `play` until the user has clicked the page once. |
| `zoom` | `{px}` | Timeline zoom, 16–72 px per beat. |

## Limits

- Audio files themselves never travel through the API; importing audio stays
  a browser action. Commands can then trim, move, and mix existing audio regions.
- The queue keeps the last 500 commands (`agent_commands.jsonl`, gitignored,
  like `session.json`).
- Loop, tempo, and arrangement limits are the studio's own: 4/4, 32 tracks,
  10 minutes.
