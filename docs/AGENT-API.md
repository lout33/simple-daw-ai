# Agent & Script API

## In-browser voice proposals (`window.workspaceAgent`)

Use the page-local API in the open Audio Workspace (`http://127.0.0.1:8096/`)
when the user asks for a quick voice adjustment. It requires one selected audio
clip. The browser runs the audio processing locally; an external agent
interprets the user's request.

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
Low cut runs from `0` (off) to `250` Hz. Presence is a 3 kHz bell from `−12` to
`+12` dB. Level ranges from `−24` to `+12` dB.

A `true` result means the audition dialog is ready. Leave the A/B choice to the
user (**A · Actual** vs **B · Propuesta**). The buttons play the isolated clip,
including its track level and pan, with mute and solo ignored. Applying stores
the settings on the clip and creates one undo step. Discarding leaves project
data untouched. Re-read the selection after acceptance to verify the stored
settings. No audio is uploaded.

## Project-local Python scripts (`scripts/`)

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

## Project notes & quick mixes (`project.json`)

Two optional top-level fields in `project.json` integrate directly with the
Audio Workspace UI and can be authored by humans or scripts:

- **`notes`** (string, up to 200,000 chars): Markdown lyrics and session notes
  shown in the collapsible right-hand **Notas y letra** panel. Timestamps like
  `1:24.5` render as clickable seek buttons; ranges like `1:20.0 – 1:36.0` set
  the cycle loop and seek to the start.
- **`mixes`** (array of up to 8 groups): renders one-click A/B mix switcher
  buttons above the timeline (with optional `1`–`9` hotkeys). Each group has:
  ```json
  {
    "label": "Mix",
    "options": [
      { "label": "Full", "key": "1", "color": "#a78bfa", "on": ["<track-uuid>"], "off": [] },
      { "label": "Vocals Only", "key": "2", "color": "#f472b6", "on": ["<track-uuid>"], "off": ["<other-uuid>"] }
    ]
  }
  ```
  Switching a preset updates track mute/solo state as a single undoable step.
