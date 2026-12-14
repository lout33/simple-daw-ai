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
