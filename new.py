"""Scaffold a new project folder.

Usage: python3 new.py <folder> [media files...]

Creates <folder>/, copies the media in, and writes a starter timeline.json
with one clip per file (each on its own track, starting at 0 s).
Then: python3 serve.py <folder>  ->  http://127.0.0.1:8094/editor.html
"""
import json
import os
import shutil
import sys

MEDIA = (".wav", ".aif", ".aiff", ".mp3", ".m4a",
         ".mp4", ".mov", ".webm", ".png", ".jpg", ".jpeg", ".gif")

def create_project(folder, files=()):
    target = os.path.join(folder, "timeline.json")
    if os.path.lexists(target):
        raise FileExistsError(f"{target} already exists; refusing to overwrite")
    names = [os.path.basename(path) for path in files]
    stems_names = [os.path.splitext(name)[0] for name in names]
    if len(set(stems_names)) != len(stems_names):
        raise ValueError("Media filenames must have distinct stem names")
    for path, name in zip(files, names):
        if not path.lower().endswith(MEDIA) or not os.path.isfile(path):
            raise ValueError(f"Unsupported or missing media: {path}")
        if os.path.lexists(os.path.join(folder, name)):
            raise FileExistsError(f"{name} already exists; refusing to overwrite")
    os.makedirs(folder, exist_ok=True)
    stems, clips = {}, []
    for i, (path, filename, name) in enumerate(zip(files, names, stems_names)):
        with open(path, "rb") as source, open(os.path.join(folder, filename), "xb") as dest:
            shutil.copyfileobj(source, dest)
        stems[name] = filename
        clips.append({"stem": name, "start": 0, "track": i, "gain_db": 0})
    timeline = {
        "vocal_anchor": 1.0, "n_tracks": max(len(files), 3),
        "stems": stems, "clips": clips, "track_gains": {}, "muted_tracks": [],
    }
    with open(target, "x", encoding="utf-8") as handle:
        json.dump(timeline, handle, indent=2)
        handle.write("\n")
    return timeline


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__.strip())
    try:
        create_project(sys.argv[1], sys.argv[2:])
    except (OSError, ValueError) as error:
        sys.exit(str(error))
    print(f"{sys.argv[1]}/ ready; {len(sys.argv[2:])} clip(s)")
