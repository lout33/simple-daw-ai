"""Render a saved audio timeline to a neutral 48 kHz stereo WAV.

Usage: .venv/bin/python timeline.py [folder] [out.wav]
Defaults: projects/untitled and mix.wav. Existing outputs are not overwritten.
MIDI synthesis and video are not part of this renderer.
"""
import json
import sys
from pathlib import Path
import numpy as np
import soundfile as sf
from pedalboard.io import AudioFile

SR = 48000
AUDIO = (".wav", ".aif", ".aiff", ".mp3", ".m4a", ".ogg", ".flac")


def load_audio(path):
    with AudioFile(str(path)) as source:
        with source.resampled_to(SR) as resampled:
            samples = resampled.read(resampled.frames).T
    if samples.shape[1] == 1:
        samples = np.repeat(samples, 2, axis=1)
    if samples.shape[1] != 2:
        raise ValueError(f"Only mono/stereo audio is supported: {path}")
    return samples.astype(np.float32)


def render(folder, output="mix.wav"):
    base = Path(folder)
    destination = base / output
    if destination.exists() or destination.is_symlink():
        raise FileExistsError(f"{destination} exists; choose a new output filename")
    data = json.loads((base / "timeline.json").read_text())
    muted = {int(track) for track in data.get("muted_tracks", [])}
    clips = [clip for clip in data["clips"]
             if int(clip.get("track", 0)) not in muted
             and data["stems"][clip["stem"]].lower().endswith(AUDIO)]
    stems = {name: load_audio(base / data["stems"][name])
             for name in {clip["stem"] for clip in clips}}
    track_gains = {int(k): v for k, v in data.get("track_gains", {}).items()}
    max_gain = max(0, *track_gains.values()) if track_gains else 0
    master_trim = .32 / 10 ** (max_gain / 20)
    segments = []
    for clip in clips:
        samples = stems[clip["stem"]]
        a = max(0, int(clip.get("trim_start", 0) * SR))
        b = max(a, int(clip.get("trim_end", len(samples) / SR) * SR))
        segment = samples[a:b]
        start = int(clip.get("start", 0) * SR)
        if start < 0:
            segment = segment[-start:]
            start = 0
        if not len(segment):
            continue
        gain = 10 ** ((clip.get("gain_db", 0) + track_gains.get(int(clip.get("track", 0)), 0)) / 20)
        anchor = 1 if clip["stem"] == "INSTRUMENTAL" else data.get("vocal_anchor", 1)
        segments.append((start, segment * gain * anchor * master_trim))
    if not segments:
        raise ValueError("No audible audio clips to render; import audio or unmute a track")
    total = max(start + len(segment) for start, segment in segments)
    mix = np.zeros((total, 2), dtype=np.float32)
    for start, segment in segments:
        mix[start:start + len(segment)] += segment
    peak = float(np.max(np.abs(mix)))
    if peak > 1:
        raise ValueError("Mix clips above 0 dBFS; lower clip or track gains before exporting")
    with destination.open("xb") as handle:
        sf.write(handle, mix, SR, format="WAV", subtype="PCM_24")
    return destination


if __name__ == "__main__":
    folder = sys.argv[1] if len(sys.argv) > 1 else str(Path(__file__).parent / "projects/untitled")
    output = sys.argv[2] if len(sys.argv) > 2 else "mix.wav"
    try:
        print(render(folder, output))
    except (OSError, ValueError, RuntimeError) as error:
        sys.exit(str(error))
