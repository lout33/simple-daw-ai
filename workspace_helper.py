"""Reusable Python helpers for Simple DAW workspace project scripts.

Place song-specific mixing or audio-improvement scripts inside
``projects/<song>/scripts/`` and import ``WorkspaceProject`` from this module.
All mutations stay non-destructive: original files in ``assets/`` are never
overwritten, processed audio can be attached as aligned A/B takes, and
``project.json`` is validated and replaced atomically so an open workspace tab
detects the update cleanly.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import shutil
import struct
import subprocess
import tempfile
import uuid
import wave
from array import array
from pathlib import Path
from typing import Any

AUDIO_EXTS = {
    ".wav", ".mp3", ".m4a", ".flac", ".ogg", ".aac",
    ".aiff", ".aif", ".opus", ".webm", ".audio", ".mp4",
}
TRACK_KINDS = ("audio", "piano", "drums")
DRUM_NAMES = {"kick": 36, "snare": 38, "hat": 42, "closed hat": 42, "clap": 39}
_NOTE_OFFSETS = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
_NOTE_RE = re.compile(r"^([A-Ga-g])\s*([#♯b♭]?)\s*(-?\d)$")
PALETTE = [
    "#f97316", "#38bdf8", "#a78bfa", "#f472b6",
    "#facc15", "#4ade80", "#f87171", "#2dd4bf",
]
UUID_RE = re.compile(r"^[0-9a-f-]{36}$", re.IGNORECASE)
COLOR_RE = re.compile(r"^#[0-9a-f]{6}$", re.IGNORECASE)
MAX_TRACKS = 32
MAX_CLIPS_PER_TRACK = 128
MAX_NOTES_PER_CLIP = 4096
MAX_DURATION_SEC = 600.0


def find_project_dir(start: Path | str) -> Path:
    """Walk upward from a script or directory to locate the project folder."""
    cur = Path(start).resolve()
    if cur.is_file():
        cur = cur.parent
    for candidate in (cur, *cur.parents):
        if (candidate / "project.json").is_file():
            return candidate
    raise FileNotFoundError(f"No project.json found above {start}")


def _require_tool(name: str) -> str:
    found = shutil.which(name)
    if not found:
        raise RuntimeError(f"'{name}' is required for this audio operation but was not found on PATH.")
    return found


def audio_duration(path: Path | str) -> float:
    """Return audio duration in seconds (stdlib wave for PCM WAV, ffprobe fallback)."""
    p = Path(path)
    if p.suffix.lower() == ".wav":
        try:
            with wave.open(str(p), "rb") as wf:
                rate = wf.getframerate()
                frames = wf.getnframes()
                if rate > 0 and frames > 0:
                    return frames / float(rate)
        except wave.Error:
            pass
    ffprobe = _require_tool("ffprobe")
    out = subprocess.check_output(
        [
            ffprobe, "-v", "error",
            "-show_entries", "format=duration",
            "-of", "default=nw=1:nk=1",
            str(p),
        ],
        text=True,
    ).strip()
    dur = float(out)
    if not math.isfinite(dur) or dur <= 0:
        raise ValueError(f"Could not determine valid duration for {p}")
    return dur


def _read_pcm_wav_stereo_float(path: Path, target_rate: int | None = None) -> tuple[array, int, int] | None:
    """Fast stdlib PCM WAV reader returning interleaved stereo float32 samples if compatible."""
    if path.suffix.lower() != ".wav":
        return None
    try:
        with wave.open(str(path), "rb") as wf:
            rate = wf.getframerate()
            ch = wf.getnchannels()
            sw = wf.getsampwidth()
            if target_rate is not None and rate != target_rate:
                return None
            if ch not in (1, 2) or sw != 2:
                return None
            raw = wf.readframes(wf.getnframes())
    except wave.Error:
        return None
    pcm = array("h")
    pcm.frombytes(raw)
    if os.sys.byteorder != "little":
        pcm.byteswap()
    scale = 1.0 / 32768.0
    if ch == 2:
        out = array("f", (s * scale for s in pcm))
    else:
        out = array("f")
        for s in pcm:
            v = s * scale
            out.append(v)
            out.append(v)
    return out, rate, ch


def _decode_stereo_float(path: Path, sample_rate: int = 48000) -> tuple[array, int]:
    """Decode any audio file to interleaved stereo float32 samples at sample_rate."""
    fast = _read_pcm_wav_stereo_float(path, target_rate=sample_rate)
    if fast is not None:
        return fast[0], fast[1]
    ffmpeg = _require_tool("ffmpeg")
    raw = subprocess.check_output(
        [
            ffmpeg, "-v", "error", "-i", str(path),
            "-ar", str(sample_rate), "-ac", "2", "-f", "f32le", "-",
        ]
    )
    arr = array("f")
    arr.frombytes(raw)
    return arr, sample_rate


def measure_audio_levels(path: Path | str, *, sample_rate: int | None = None) -> dict[str, Any]:
    """Measure peak, RMS (dBFS), duration, and clipping for an audio file."""
    p = Path(path)
    fast = _read_pcm_wav_stereo_float(p, target_rate=sample_rate)
    if fast is not None:
        samples, rate, orig_ch = fast
    else:
        rate = sample_rate or 48000
        samples, rate = _decode_stereo_float(p, sample_rate=rate)
        orig_ch = 2
    n = len(samples)
    frames = n // 2
    peak = 0.0
    sq = 0.0
    for v in samples:
        av = abs(v)
        if av > peak:
            peak = av
        sq += v * v
    rms = math.sqrt(sq / n) if n else 0.0
    return {
        "path": str(p),
        "duration": frames / float(rate) if rate else 0.0,
        "sample_rate": rate,
        "channels": orig_ch,
        "peak": round(peak, 6),
        "peak_dbfs": round(20.0 * math.log10(max(peak, 1e-12)), 2),
        "rms": round(rms, 6),
        "rms_dbfs": round(20.0 * math.log10(max(rms, 1e-12)), 2),
        "clipped": peak > 1.00001,
    }


def write_stereo_wav(path: Path | str, samples: array, sample_rate: int = 48000) -> Path:
    """Write interleaved stereo float32 samples to a 16-bit PCM WAV file."""
    dst = Path(path)
    dst.parent.mkdir(parents=True, exist_ok=True)
    pcm = array("h")
    for v in samples:
        if v >= 1.0:
            pcm.append(32767)
        elif v <= -1.0:
            pcm.append(-32768)
        else:
            q = int(round(v * (32768.0 if v < 0 else 32767.0)))
            pcm.append(-32768 if q < -32768 else 32767 if q > 32767 else q)
    if os.sys.byteorder != "little":
        pcm.byteswap()
    with wave.open(str(dst), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm.tobytes())
    return dst


def run_ffmpeg_filter(
    src: Path | str,
    dst: Path | str,
    af: str,
    *,
    start_sec: float | None = None,
    duration_sec: float | None = None,
    sample_rate: int = 48000,
    channels: int = 2,
) -> Path:
    """Apply an ffmpeg audio filter chain to src and write a 16-bit PCM WAV at dst."""
    ffmpeg = _require_tool("ffmpeg")
    src_p = Path(src)
    dst_p = Path(dst)
    dst_p.parent.mkdir(parents=True, exist_ok=True)
    cmd = [ffmpeg, "-y", "-v", "error"]
    if start_sec is not None and start_sec > 0:
        cmd += ["-ss", f"{start_sec:.6f}"]
    cmd += ["-i", str(src_p)]
    if duration_sec is not None:
        cmd += ["-t", f"{duration_sec:.6f}"]
    if af:
        cmd += ["-af", af]
    cmd += ["-ar", str(sample_rate), "-ac", str(channels), "-c:a", "pcm_s16le", str(dst_p)]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg failed ({proc.returncode}): {proc.stderr.strip()}")
    if not dst_p.is_file() or dst_p.stat().st_size <= 44:
        raise RuntimeError(f"ffmpeg produced an empty file at {dst_p}")
    return dst_p


def _next_color(tracks: list[dict[str, Any]]) -> str:
    used = {c.lower(): 0 for c in PALETTE}
    for t in tracks:
        c = (t.get("color") or "").lower()
        if c in used:
            used[c] += 1
    return min(PALETTE, key=lambda c: used[c.lower()])


def _clip_envelope_gain(clip: dict[str, Any], offset_sec: float) -> float:
    length = clip["trimEnd"] - clip["trimStart"]
    fi = float(clip.get("fadeIn") or 0.0)
    fo = float(clip.get("fadeOut") or 0.0)
    left = float(clip.get("fadeInOffset") or 0.0)
    right = float(clip.get("fadeOutOffset") or 0.0)
    scale = 10.0 ** (float(clip.get("gainDb") or 0.0) / 20.0)
    g_in = (offset_sec + left) / fi if fi > 0 else 1.0
    g_out = (length - offset_sec + right) / fo if fo > 0 else 1.0
    return scale * max(0.0, min(1.0, g_in, g_out))


def _pan_gains(pan: float) -> tuple[float, float]:
    """Match WebAudio StereoPannerNode equal-power law for stereo input."""
    p = max(-1.0, min(1.0, float(pan or 0.0)))
    x = p + 1.0 if p <= 0 else p
    ang = x * math.pi * 0.5
    gl = math.cos(ang)
    gr = math.sin(ang)
    return (gl, gr)


def parse_pitch(pitch: int | str) -> int:
    """Parse a MIDI pitch from 0..127 int, note name (e.g. 'C4', 'F#3'), or drum name."""
    if isinstance(pitch, bool):
        raise ValueError("Pitch cannot be boolean")
    if isinstance(pitch, int):
        if 0 <= pitch <= 127:
            return pitch
        raise ValueError(f"MIDI pitch out of range 0..127: {pitch}")
    if isinstance(pitch, float) and pitch.is_integer():
        val = int(pitch)
        if 0 <= val <= 127:
            return val
        raise ValueError(f"MIDI pitch out of range 0..127: {pitch}")
    if isinstance(pitch, str):
        s = pitch.strip()
        low = s.lower()
        if low in DRUM_NAMES:
            return DRUM_NAMES[low]
        if s.isdigit():
            val = int(s)
            if 0 <= val <= 127:
                return val
            raise ValueError(f"MIDI pitch out of range 0..127: {pitch}")
        m = _NOTE_RE.match(s)
        if m:
            letter, acc, oct_str = m.groups()
            pc = _NOTE_OFFSETS[letter.upper()]
            if acc in ("#", "♯"):
                pc += 1
            elif acc in ("b", "♭"):
                pc -= 1
            midi = (int(oct_str) + 1) * 12 + pc
            if 0 <= midi <= 127:
                return midi
    raise ValueError(f"Invalid MIDI pitch: {pitch!r}")


def _midi_vlq(value: int) -> bytes:
    res = [value & 0x7F]
    value >>= 7
    while value:
        res.insert(0, (value & 0x7F) | 0x80)
        value >>= 7
    return bytes(res)


def _midi_track_chunk(body: bytes) -> bytes:
    return b"MTrk" + struct.pack(">I", len(body)) + body


def _midi_beat_to_seconds(beat: float, tempo_map: list[dict[str, float]]) -> float:
    seconds = 0.0
    previous = 0.0
    bpm = 120.0
    for entry in tempo_map:
        if entry["beat"] > beat:
            break
        seconds += (entry["beat"] - previous) * 60.0 / bpm
        previous = entry["beat"]
        bpm = entry["bpm"]
    return seconds + (beat - previous) * 60.0 / bpm


def parse_midi_bytes(data: bytes) -> dict[str, Any]:
    """Parse SMF Type 0/1 MIDI bytes into grouped piano/drums note lists matching StudioCore.parseMidi."""
    p = 0
    total = len(data)

    def need(n: int) -> None:
        if p + n > total:
            raise ValueError("Truncated MIDI file")

    def u8() -> int:
        nonlocal p
        need(1)
        v = data[p]
        p += 1
        return v

    def u16() -> int:
        return (u8() << 8) | u8()

    def u32() -> int:
        return (u16() << 16) | u16()

    def chunk_id() -> bytes:
        nonlocal p
        need(4)
        out = data[p:p + 4]
        p += 4
        return out

    def vlq() -> int:
        x = 0
        for _ in range(4):
            b = u8()
            x = x * 128 + (b & 0x7F)
            if not (b & 0x80):
                return x
        raise ValueError("Invalid MIDI variable-length value")

    if chunk_id() != b"MThd":
        raise ValueError("Not a standard MIDI file")
    header = u32()
    if header < 6:
        raise ValueError("Invalid MIDI header")
    fmt, count, division = u16(), u16(), u16()
    if fmt > 1 or not division or (division & 0x8000):
        raise ValueError("Use type 0/1 MIDI with beat-based timing (PPQN)")
    if count > 128:
        raise ValueError("MIDI has too many tracks")
    need(header - 6)
    p += header - 6

    groups: dict[str, dict[str, Any]] = {}
    tempos: list[dict[str, Any]] = []
    warnings: set[str] = set()

    for t in range(count):
        if chunk_id() != b"MTrk":
            raise ValueError("Missing MIDI track")
        size = u32()
        need(size)
        end = p + size
        tick = 0
        running = 0
        active: dict[tuple[int, int], list[dict[str, Any]]] = {}

        def close(key: tuple[int, int], at: int) -> None:
            queue = active.get(key)
            if not queue:
                return
            n = queue.pop(0)
            duration = (at - n["tick"]) / division
            if duration <= 0:
                return
            is_drum = n["channel"] == 9
            gkey = f"{t}:{n['channel']}"
            pitch = n["pitch"]
            if is_drum:
                if pitch in (35, 36):
                    pitch = 36
                elif pitch in (38, 40):
                    pitch = 38
                elif pitch in (42, 44, 46):
                    pitch = 42
                elif pitch != 39:
                    warnings.add("Unsupported percussion notes were skipped.")
                    return
            if gkey not in groups:
                groups[gkey] = {"kind": "drums" if is_drum else "piano", "notes": []}
            groups[gkey]["notes"].append({
                "id": str(uuid.uuid4()),
                "pitch": pitch,
                "beat": n["tick"] / division,
                "duration": duration,
                "velocity": n["velocity"] / 127.0,
            })

        while p < end:
            tick += vlq()
            status = u8()
            if status < 128:
                if not running:
                    raise ValueError("Invalid MIDI running status")
                p -= 1
                status = running
            elif status < 240:
                running = status
            if status == 255:
                mtype = u8()
                mlen = vlq()
                need(mlen)
                if mtype == 81 and mlen == 3:
                    micros = (data[p] << 16) | (data[p + 1] << 8) | data[p + 2]
                    if micros:
                        tempos.append({"tick": tick, "bpm": 60000000.0 / micros})
                if mtype == 88 and mlen >= 2 and (data[p] != 4 or data[p + 1] != 2):
                    warnings.add("The studio displays a 4/4 grid.")
                p += mlen
            elif status in (240, 247):
                slen = vlq()
                need(slen)
                p += slen
                running = 0
            else:
                if status >= 240:
                    raise ValueError("Unsupported MIDI system event")
                cmd = status >> 4
                channel = status & 15
                a = u8()
                b = 0 if cmd in (12, 13) else u8()
                if a > 127 or b > 127:
                    raise ValueError("Invalid MIDI event data")
                key = (channel, a)
                if cmd == 9 and b:
                    active.setdefault(key, []).append({"pitch": a, "tick": tick, "velocity": b, "channel": channel})
                elif cmd in (8, 9):
                    close(key, tick)
            if p > end:
                raise ValueError("MIDI event crosses track boundary")
        for key, queue in active.items():
            while queue:
                close(key, tick)

    tempos.sort(key=lambda item: item["tick"])
    tempo_map: list[dict[str, float]] = [{"beat": 0.0, "bpm": 120.0}]
    for tempo in tempos:
        entry = {"beat": tempo["tick"] / division, "bpm": float(tempo["bpm"])}
        if tempo_map[-1]["beat"] == entry["beat"]:
            tempo_map.pop()
        tempo_map.append(entry)
    if len(tempo_map) > 1:
        warnings.add("MIDI tempo changes preserved in note timing.")
    result = [g for g in groups.values() if g["notes"]]
    if not result:
        raise ValueError("No supported notes found in this MIDI file")
    return {
        "groups": result,
        "bpm": tempo_map[0]["bpm"],
        "tempoMap": tempo_map,
        "warnings": sorted(warnings),
    }


def export_midi_bytes(doc: dict[str, Any], *, clip_id: str | None = None) -> bytes:
    """Serialize either one piano clip (SMF Type 0) or all MIDI tracks (SMF Type 1)."""
    p = doc["project"]
    bpm = float(p["bpm"])
    ppqn = 9600
    tempo_us = int(round(60000000.0 / bpm))
    tempo_meta = bytes([0, 0xFF, 0x51, 3, (tempo_us >> 16) & 0xFF, (tempo_us >> 8) & 0xFF, tempo_us & 0xFF])
    timesig_meta = bytes([0, 0xFF, 0x58, 4, 4, 2, 24, 8])

    def track_events(clips: list[dict[str, Any]], channel: int, track_name: str, prefix: bytes) -> bytes:
        notes = []
        max_end = 0
        for clip in clips:
            cstart = float(clip["start"])
            clen = float(clip["length"])
            max_end = max(max_end, int(round((cstart + clen) * ppqn)))
            for n in clip["notes"]:
                notes.append({
                    "pitch": int(n["pitch"]),
                    "on": int(round((cstart + float(n["beat"])) * ppqn)),
                    "off": int(round((cstart + float(n["beat"]) + float(n["duration"])) * ppqn)),
                    "velocity": float(n["velocity"]),
                })
        notes.sort(key=lambda n: (n["on"], n["pitch"], n["off"], n["velocity"]))
        ends: dict[int, int] = {}
        events: list[tuple[int, int, int, bytes]] = []
        for n in notes:
            pitch = n["pitch"]
            if ends.get(pitch, -1) > n["on"]:
                raise ValueError(
                    f'Overlapping notes of the same pitch on "{track_name}" cannot be exported reliably. Shorten or move those notes first.'
                )
            ends[pitch] = n["off"]
            vel = max(1, int(round(n["velocity"] * 127)))
            events.append((n["on"], 1, pitch, bytes([0x90 | channel, pitch, vel])))
            events.append((n["off"], 0, pitch, bytes([0x80 | channel, pitch, 0])))
        events.sort(key=lambda e: (e[0], e[1], e[2]))
        buf = bytearray(prefix)
        tick = 0
        for e_tick, _, _, data_bytes in events:
            buf.extend(_midi_vlq(e_tick - tick))
            buf.extend(data_bytes)
            tick = e_tick
        eot_tick = max(tick, max_end)
        buf.extend(_midi_vlq(eot_tick - tick))
        buf.extend(b"\xff\x2f\x00")
        return bytes(buf)

    if clip_id is not None:
        target_t = None
        target_c = None
        for t in p["tracks"]:
            for c in t["clips"]:
                if c["id"] == clip_id:
                    target_t, target_c = t, c
                    break
        if not target_t or target_t["kind"] != "piano" or not target_c:
            raise ValueError("Select one piano region to export MIDI.")
        if not target_c["notes"]:
            raise ValueError("This piano region is empty. Add notes before exporting MIDI.")
        body = track_events([target_c], 0, target_t["name"], tempo_meta + timesig_meta)
        header = b"MThd" + struct.pack(">IHHH", 6, 0, 1, ppqn)
        return header + _midi_track_chunk(body)

    midi_tracks = [
        t for t in p["tracks"]
        if t.get("kind") in ("piano", "drums") and any(c.get("notes") for c in t.get("clips", []))
    ]
    if not midi_tracks:
        raise ValueError("No MIDI notes to export. Add notes to a piano or drums track first.")
    proj_name = str(p.get("name") or "Untitled")[:200].encode("utf-8")
    conductor = tempo_meta + timesig_meta + b"\x00\xff\x03" + _midi_vlq(len(proj_name)) + proj_name + b"\x00\xff\x2f\x00"
    chunks = [_midi_track_chunk(conductor)]
    melodic_channels = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15]
    melodic_idx = 0
    for t in midi_tracks:
        if t["kind"] == "drums":
            ch = 9
        else:
            ch = melodic_channels[melodic_idx % len(melodic_channels)]
            melodic_idx += 1
        tname = str(t.get("name") or t["kind"])[:200].encode("utf-8")
        prefix = b"\x00\xff\x03" + _midi_vlq(len(tname)) + tname
        body = track_events(t["clips"], ch, t["name"], prefix)
        chunks.append(_midi_track_chunk(body))
    header = b"MThd" + struct.pack(">IHHH", 6, 1, len(chunks), ppqn)
    return header + b"".join(chunks)


def _synth_midi_clip(
    clip: dict[str, Any],
    kind: str,
    bpm: float,
    sample_rate: int = 48000,
    start_sec: float = 0.0,
    end_sec: float | None = None,
) -> array:
    """Synthesize a piano or drums clip window into mono float32 samples matching StudioCore.synth."""
    seconds = float(clip["length"]) * 60.0 / bpm
    total = int(math.ceil(seconds * sample_rate))
    first = max(0, int(round(start_sec * sample_rate)))
    last = total if end_sec is None else min(total, int(round(end_sec * sample_rate)))
    out = array("f", [0.0]) * max(0, last - first)
    if last <= first:
        return out
    tau = 2.0 * math.pi
    for n in clip.get("notes", []):
        pitch = int(n["pitch"])
        beat = float(n["beat"])
        dur_beats = float(n["duration"])
        vel = float(n["velocity"])
        offset = int(round(beat * 60.0 / bpm * sample_rate))
        duration = dur_beats * 60.0 / bpm
        voice_len = (0.12 if pitch == 42 else 0.5) if kind == "drums" else duration + 0.12
        count = min(int(math.ceil(voice_len * sample_rate)), total - offset)
        begin = max(0, first - offset)
        finish = min(count, last - offset)
        if finish <= begin:
            continue
        seed = (pitch * 997 + int(round(beat * 1000)) + 17) & 0xFFFFFFFF
        if kind == "drums":
            for _ in range(begin):
                seed = (seed * 1664525 + 1013904223) & 0xFFFFFFFF
        freq = 440.0 * (2.0 ** ((pitch - 69) / 12.0))
        for i in range(begin, finish):
            s = i / float(sample_rate)
            if kind == "piano":
                attack = min(1.0, s / 0.004)
                release = 1.0 if s <= duration else max(0.0, 1.0 - (s - duration) / 0.12)
                value = (
                    math.sin(tau * freq * s) * math.exp(-s * 1.7)
                    + 0.32 * math.sin(tau * freq * 2.002 * s) * math.exp(-s * 4.0)
                    + 0.12 * math.sin(tau * freq * 3.005 * s) * math.exp(-s * 7.0)
                ) * attack * release * 0.27
            else:
                seed = (seed * 1664525 + 1013904223) & 0xFFFFFFFF
                noise = seed / 2147483648.0 - 1.0
                if pitch == 36:
                    phase = tau * (48.0 * s + 105.0 * 0.028 * (1.0 - math.exp(-s / 0.028)))
                    value = math.sin(phase) * math.exp(-s * 11.0) * 0.8
                elif pitch == 42:
                    value = noise * math.exp(-s * 48.0) * 0.25
                elif pitch == 39:
                    bursts = (0.4 + 0.6 * (math.sin(s * 650.0) ** 2)) if s < 0.035 else math.exp(-(s - 0.035) * 22.0)
                    value = noise * bursts * 0.4
                else:
                    value = (noise * 0.65 + math.sin(tau * 185.0 * s) * 0.35) * math.exp(-s * 17.0) * 0.6
                value *= min(1.0, s / 0.001) * min(1.0, (count - i) / (sample_rate * 0.005))
            out[offset + i - first] += value * vel
    return out


class WorkspaceProject:
    """Safe, non-destructive interface to a Simple DAW audio workspace folder."""

    def __init__(self, root: Path, doc: dict[str, Any]) -> None:
        self.root = root.resolve()
        self.manifest_path = self.root / "project.json"
        self.assets_dir = self.root / "assets"
        self.scripts_dir = self.root / "scripts"
        self.doc = doc

    @classmethod
    def open(cls, path: Path | str) -> "WorkspaceProject":
        p = Path(path).resolve()
        if p.is_file() and p.name == "project.json":
            p = p.parent
        manifest = p / "project.json"
        if not manifest.is_file():
            raise FileNotFoundError(f"Missing project.json in {p}")
        doc = json.loads(manifest.read_text(encoding="utf-8"))
        if doc.get("format") != "simple-daw-workspace" or doc.get("version") != 1:
            raise ValueError(f"Unsupported workspace format in {manifest}")
        return cls(p, doc)

    @classmethod
    def from_script(cls, script_file: Path | str) -> "WorkspaceProject":
        """Open the project owning a script located inside ``projects/<song>/scripts/``."""
        return cls.open(find_project_dir(script_file))

    @classmethod
    def create(
        cls,
        path: Path | str,
        name: str,
        *,
        bpm: float = 120,
        master: float = 0.8,
        notes: str = "",
    ) -> "WorkspaceProject":
        root = Path(path).resolve()
        root.mkdir(parents=True, exist_ok=True)
        (root / "assets").mkdir(exist_ok=True)
        (root / "scripts").mkdir(exist_ok=True)
        doc: dict[str, Any] = {
            "format": "simple-daw-workspace",
            "version": 1,
            "project": {
                "kind": "simple-daw",
                "version": 1,
                "name": name[:200],
                "bpm": bpm,
                "master": master,
                "loop": None,
                "tracks": [],
            },
            "range": None,
            "cycle": False,
            "assets": [],
        }
        if notes:
            doc["notes"] = notes
        proj = cls(root, doc)
        proj.save()
        return proj

    @property
    def project(self) -> dict[str, Any]:
        return self.doc["project"]

    @property
    def tracks(self) -> list[dict[str, Any]]:
        return self.project["tracks"]

    @property
    def assets(self) -> list[dict[str, Any]]:
        return self.doc["assets"]

    @property
    def bpm(self) -> float:
        return float(self.project["bpm"])

    @bpm.setter
    def bpm(self, value: float) -> None:
        v = float(value)
        if not (40.0 <= v <= 240.0):
            raise ValueError("bpm must be in [40, 240]")
        self.project["bpm"] = round(v, 4)

    @property
    def master(self) -> float:
        return float(self.project["master"])

    @master.setter
    def master(self, value: float) -> None:
        v = float(value)
        if not (0.0 <= v <= 1.0):
            raise ValueError("master must be in [0, 1]")
        self.project["master"] = round(v, 4)

    @property
    def name(self) -> str:
        return str(self.project["name"])

    @property
    def notes(self) -> str:
        return str(self.doc.get("notes") or "")

    def set_notes(self, text: str) -> None:
        if text:
            self.doc["notes"] = text
        else:
            self.doc.pop("notes", None)

    def append_notes(self, text: str) -> None:
        cur = self.notes.rstrip()
        self.set_notes((cur + "\n\n" + text.lstrip()) if cur else text)

    def sec_to_beats(self, sec: float) -> float:
        return round(float(sec) * self.bpm / 60.0, 6)

    def beats_to_sec(self, beat: float) -> float:
        return float(beat) * 60.0 / self.bpm

    def list_scripts(self) -> list[str]:
        if not self.scripts_dir.is_dir() or self.scripts_dir.is_symlink():
            return []
        items: list[str] = []
        for dirpath, dirs, files in os.walk(self.scripts_dir, followlinks=False):
            base = Path(dirpath)
            dirs[:] = sorted(
                d for d in dirs
                if not d.startswith(".") and d != "__pycache__" and not (base / d).is_symlink()
            )
            for fname in sorted(files):
                if fname.startswith(".") or fname.endswith((".pyc", ".pyo")):
                    continue
                fp = base / fname
                if fp.is_symlink() or not fp.is_file():
                    continue
                items.append(fp.relative_to(self.scripts_dir).as_posix())
        return sorted(items)

    def asset_entry(self, asset_id: str) -> dict[str, Any]:
        for entry in self.assets:
            if entry["id"] == asset_id:
                return entry
        raise KeyError(f"Asset ID not found: {asset_id}")

    def asset_path(self, asset_id: str) -> Path:
        entry = self.asset_entry(asset_id)
        return self.root / entry["path"]

    def clip_audio_path(self, clip: dict[str, Any]) -> Path:
        if "assetId" not in clip:
            raise ValueError("clip_audio_path() requires an audio clip")
        return self.asset_path(clip["assetId"])

    def clip_timing(self, clip: dict[str, Any]) -> dict[str, float]:
        start = self.beats_to_sec(clip["start"])
        if "trimEnd" in clip:
            dur = float(clip["trimEnd"]) - float(clip["trimStart"])
            return {
                "start_sec": round(start, 6),
                "end_sec": round(start + dur, 6),
                "duration_sec": round(dur, 6),
                "trim_start": float(clip["trimStart"]),
                "trim_end": float(clip["trimEnd"]),
            }
        length_beats = float(clip["length"])
        dur = self.beats_to_sec(length_beats)
        return {
            "start_sec": round(start, 6),
            "end_sec": round(start + dur, 6),
            "duration_sec": round(dur, 6),
            "start_beat": float(clip["start"]),
            "length_beats": length_beats,
        }

    def find_track(self, ref: str | int | dict[str, Any]) -> dict[str, Any]:
        if isinstance(ref, dict):
            return ref
        if isinstance(ref, int):
            if 1 <= ref <= len(self.tracks):
                return self.tracks[ref - 1]
            raise IndexError(f"Track index {ref} out of range (1..{len(self.tracks)})")
        s = str(ref).strip()
        for t in self.tracks:
            if t["id"] == s or t["name"] == s:
                return t
        if s.isdigit():
            idx = int(s)
            if 1 <= idx <= len(self.tracks):
                return self.tracks[idx - 1]
        low = s.lower()
        hits = [t for t in self.tracks if low in t["name"].lower()]
        if len(hits) == 1:
            return hits[0]
        if len(hits) > 1:
            names = ", ".join(t["name"] for t in hits[:5])
            raise ValueError(f"Ambiguous track '{ref}'; matched: {names}")
        raise KeyError(f"Track not found: '{ref}'")

    def find_clip(
        self,
        ref: str | int | dict[str, Any],
        *,
        track: str | int | dict[str, Any] | None = None,
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        if isinstance(ref, dict):
            for t in self.tracks:
                for c in t["clips"]:
                    if c["id"] == ref.get("id"):
                        return t, c
            raise KeyError(f"Clip dict not in project: {ref.get('id')}")
        scope = [self.find_track(track)] if track is not None else self.tracks
        if isinstance(ref, int):
            if len(scope) != 1:
                raise ValueError("Pass track=... when referencing a clip by 1-based index")
            clips = scope[0]["clips"]
            if 1 <= ref <= len(clips):
                return scope[0], clips[ref - 1]
            raise IndexError(f"Clip index {ref} out of range (1..{len(clips)})")
        s = str(ref).strip()
        for t in scope:
            for c in t["clips"]:
                if c["id"] == s or c["name"] == s:
                    return t, c
        if s.isdigit() and len(scope) == 1:
            idx = int(s)
            clips = scope[0]["clips"]
            if 1 <= idx <= len(clips):
                return scope[0], clips[idx - 1]
        low = s.lower()
        hits = [(t, c) for t in scope for c in t["clips"] if low in c["name"].lower()]
        if len(hits) == 1:
            return hits[0]
        if len(hits) > 1:
            preview = ", ".join(f"{t['name']} / {c['name']}" for t, c in hits[:5])
            raise ValueError(f"Ambiguous clip '{ref}' ({len(hits)} matches): {preview}")
        raise KeyError(f"Clip not found: '{ref}'")

    def add_asset(self, src_path: Path | str, display_name: str | None = None) -> dict[str, Any]:
        """Copy an audio file immutably into ``assets/<uuid><ext>`` and register it."""
        src = Path(src_path).resolve()
        if not src.is_file():
            raise FileNotFoundError(f"Audio file not found: {src}")
        ext = src.suffix.lower()
        if ext not in AUDIO_EXTS:
            raise ValueError(f"Unsupported audio extension '{ext}' for {src.name}")
        self.assets_dir.mkdir(parents=True, exist_ok=True)
        asset_id = str(uuid.uuid4())
        filename = f"{asset_id}{ext}"
        dest = self.assets_dir / filename
        shutil.copyfile(src, dest)
        st = dest.stat()
        if st.st_size != src.stat().st_size:
            dest.unlink(missing_ok=True)
            raise OSError(f"Incomplete copy of {src}")
        entry = {
            "id": asset_id,
            "name": (display_name or src.name)[:200],
            "path": f"assets/{filename}",
            "size": st.st_size,
            "modified": int(st.st_mtime * 1000),
        }
        self.assets.append(entry)
        return entry

    def extract_clip_wav(
        self,
        clip: dict[str, Any],
        dst_wav: Path | str,
        *,
        sample_rate: int = 48000,
        channels: int | None = None,
    ) -> Path:
        """Extract the active trimmed slice of a clip to a standalone PCM 16-bit WAV."""
        if "assetId" not in clip:
            raise ValueError("extract_clip_wav() only applies to audio clips")
        src = self.clip_audio_path(clip)
        dst = Path(dst_wav)
        dst.parent.mkdir(parents=True, exist_ok=True)
        t0 = float(clip["trimStart"])
        t1 = float(clip["trimEnd"])
        dur = t1 - t0
        if src.suffix.lower() == ".wav":
            try:
                with wave.open(str(src), "rb") as wf:
                    rate = wf.getframerate()
                    ch = wf.getnchannels()
                    sw = wf.getsampwidth()
                    if rate == sample_rate and sw == 2 and (channels is None or channels == ch):
                        f0 = max(0, int(round(t0 * rate)))
                        f1 = min(wf.getnframes(), int(round(t1 * rate)))
                        wf.setpos(f0)
                        frames = wf.readframes(max(0, f1 - f0))
                        with wave.open(str(dst), "wb") as out_wf:
                            out_wf.setnchannels(ch)
                            out_wf.setsampwidth(sw)
                            out_wf.setframerate(rate)
                            out_wf.writeframes(frames)
                        return dst
            except wave.Error:
                pass
        return run_ffmpeg_filter(
            src,
            dst,
            af="",
            start_sec=t0,
            duration_sec=dur,
            sample_rate=sample_rate,
            channels=channels or 2,
        )

    def _expand_sources(self, clip: dict[str, Any]) -> tuple[list[dict[str, Any]], float, int]:
        """Return (sources, period, active_index) aligned to the clip's active window."""
        orig_len = float(clip["trimEnd"]) - float(clip["trimStart"])
        takes = clip.get("takes")
        if not takes:
            return (
                [{
                    "assetId": clip["assetId"],
                    "trimStart": float(clip["trimStart"]),
                    "trimEnd": float(clip["trimEnd"]),
                }],
                orig_len,
                0,
            )
        if "sources" in takes:
            old_sources = takes["sources"]
            idx = int(takes["index"])
            active_src = old_sources[idx]
            offset = max(0.0, float(clip["trimStart"]) - float(active_src["trimStart"]))
            expanded: list[dict[str, Any]] = []
            new_idx = 0
            for i, s in enumerate(old_sources):
                s_start = float(s["trimStart"]) + offset
                s_end = min(float(s["trimEnd"]), s_start + orig_len)
                if s_end - s_start < 0.001:
                    continue
                if i == idx:
                    new_idx = len(expanded)
                item: dict[str, Any] = {
                    "assetId": s["assetId"],
                    "trimStart": round(s_start, 6),
                    "trimEnd": round(s_end, 6),
                }
                if isinstance(s.get("label"), str) and s["label"].strip():
                    item["label"] = s["label"].strip()
                expanded.append(item)
            return expanded, orig_len, new_idx
        # Legacy single-WAV cycle takes
        p = float(takes["period"])
        count = int(takes["count"])
        idx = int(takes["index"])
        total_dur = audio_duration(self.asset_path(clip["assetId"]))
        offset = max(0.0, float(clip["trimStart"]) - idx * p)
        expanded = []
        new_idx = 0
        for i in range(count):
            a = i * p
            b = min((i + 1) * p, total_dur)
            s_start = a + offset
            s_end = min(b, s_start + orig_len)
            if s_end - s_start < 0.001:
                continue
            if i == idx:
                new_idx = len(expanded)
            expanded.append({
                "assetId": clip["assetId"],
                "trimStart": round(s_start, 6),
                "trimEnd": round(s_end, 6),
            })
        return expanded, orig_len, new_idx

    def add_processed_take(
        self,
        clip_ref: str | int | dict[str, Any],
        processed_audio: Path | str,
        *,
        track: str | int | dict[str, Any] | None = None,
        label: str = "Processed",
        original_label: str = "Original",
        activate: bool = True,
        extend: bool = False,
        display_name: str | None = None,
    ) -> dict[str, Any]:
        """Attach processed audio as a new non-destructive take on an existing clip.

        The original audio stays selectable in Simple DAW's take picker (Takes),
        allowing instant sample-aligned A/B switching and swipe comping.
        """
        owner, clip = self.find_clip(clip_ref, track=track)
        if owner.get("kind") != "audio":
            raise ValueError("add_processed_take() only applies to audio clips")
        entry = self.add_asset(processed_audio, display_name=display_name)
        new_dur = audio_duration(self.root / entry["path"])
        if new_dur < 0.001:
            raise ValueError("Processed audio is shorter than 1 ms")

        sources, orig_len, old_idx = self._expand_sources(clip)
        if not sources[0].get("label") and original_label:
            sources[0]["label"] = original_label[:32]

        take_end = new_dur if extend else min(new_dur, orig_len)
        if take_end < 0.001:
            raise ValueError("Processed take duration is shorter than 1 ms")
        period = max(orig_len, take_end, *(s["trimEnd"] - s["trimStart"] for s in sources))
        clip_start_sec = self.beats_to_sec(clip["start"])
        if clip_start_sec + take_end > MAX_DURATION_SEC:
            raise ValueError("Adding this take would exceed the 10-minute project limit")

        new_source: dict[str, Any] = {
            "assetId": entry["id"],
            "trimStart": 0.0,
            "trimEnd": round(take_end, 6),
        }
        if label:
            new_source["label"] = label.strip()[:32]
        sources.append(new_source)
        new_idx = len(sources) - 1
        active_idx = new_idx if activate else old_idx
        active_src = sources[active_idx]

        clip["assetId"] = active_src["assetId"]
        clip["trimStart"] = active_src["trimStart"]
        clip["trimEnd"] = active_src["trimEnd"]
        clip["takes"] = {
            "sources": sources,
            "period": round(period, 6),
            "index": active_idx,
            "count": len(sources),
            "partial": (sources[-1]["trimEnd"] - sources[-1]["trimStart"]) < period - 0.000001,
        }
        return clip

    def add_track(
        self,
        name: str,
        *,
        kind: str = "audio",
        color: str | None = None,
        gain: float = 0.8,
        pan: float = 0.0,
        mute: bool = False,
        solo: bool = False,
    ) -> dict[str, Any]:
        if kind not in TRACK_KINDS:
            raise ValueError(f"Unsupported track kind: {kind!r}")
        if len(self.tracks) >= MAX_TRACKS:
            raise ValueError(f"Up to {MAX_TRACKS} tracks are supported")
        col = color or _next_color(self.tracks)
        if not COLOR_RE.match(col):
            raise ValueError(f"Invalid track color: {col}")
        track: dict[str, Any] = {
            "id": str(uuid.uuid4()),
            "kind": kind,
            "name": name[:200],
            "gain": round(max(0.0, min(1.5, float(gain))), 4),
            "mute": bool(mute),
            "solo": bool(solo),
            "color": col,
            "clips": [],
        }
        if pan:
            track["pan"] = round(max(-1.0, min(1.0, float(pan))), 4)
        self.tracks.append(track)
        return track

    def _build_notes(self, notes: list[dict[str, Any]], clip_length: float) -> list[dict[str, Any]]:
        built: list[dict[str, Any]] = []
        for item in notes:
            pitch = parse_pitch(item["pitch"])
            beat = float(item["beat"])
            dur = float(item.get("duration", 0.5))
            vel = float(item.get("velocity", 0.8))
            if not (0.0 <= beat <= clip_length - 0.001):
                raise ValueError(f"Note beat {beat} outside region length {clip_length}")
            if not (0.01 <= dur <= clip_length - beat + 1e-5):
                raise ValueError(f"Note duration {dur} exceeds region boundary")
            if not (0.01 <= vel <= 1.0):
                raise ValueError(f"Note velocity {vel} must be in [0.01, 1.0]")
            nid = item.get("id")
            if nid is None:
                nid = str(uuid.uuid4())
            elif not isinstance(nid, str) or not UUID_RE.match(nid):
                raise ValueError(f"Invalid note UUID: {nid}")
            built.append({
                "id": nid,
                "pitch": pitch,
                "beat": round(beat, 6),
                "duration": round(dur, 6),
                "velocity": round(vel, 6),
            })
        return built

    def add_midi_clip(
        self,
        track_ref: str | int | dict[str, Any],
        *,
        start_beat: float = 0.0,
        length_beats: float | None = None,
        name: str | None = None,
        notes: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        track = self.find_track(track_ref)
        if track["kind"] not in ("piano", "drums"):
            raise ValueError("add_midi_clip() requires a piano or drums track")
        if len(track["clips"]) >= MAX_CLIPS_PER_TRACK:
            raise ValueError(f"Track '{track['name']}' already has {MAX_CLIPS_PER_TRACK} clips")
        sb = float(start_beat)
        length = float(length_beats if length_beats is not None else (4.0 if track["kind"] == "drums" else 8.0))
        if sb < 0.0 or sb > 4096.0:
            raise ValueError("start_beat out of range")
        if not (0.25 <= length <= 256.0):
            raise ValueError("length_beats must be in [0.25, 256]")
        if self.beats_to_sec(sb + length) > MAX_DURATION_SEC:
            raise ValueError("MIDI clip exceeds 10-minute project limit")
        built = self._build_notes(notes, length) if notes else []
        if len(built) > MAX_NOTES_PER_CLIP:
            raise ValueError(f"Clip notes exceed {MAX_NOTES_PER_CLIP}")
        default_name = "Beat" if track["kind"] == "drums" else "Piano idea"
        clip: dict[str, Any] = {
            "id": str(uuid.uuid4()),
            "name": (name or default_name)[:200],
            "start": round(sb, 6),
            "length": round(length, 6),
            "notes": built,
        }
        track["clips"].append(clip)
        track["clips"].sort(key=lambda c: c["start"])
        return clip

    def add_notes(
        self,
        clip_ref: str | int | dict[str, Any],
        notes: list[dict[str, Any]],
        *,
        track: str | int | dict[str, Any] | None = None,
        replace: bool = False,
    ) -> list[dict[str, Any]]:
        owner, clip = self.find_clip(clip_ref, track=track)
        if owner["kind"] not in ("piano", "drums"):
            raise ValueError("add_notes() only applies to piano or drums clips")
        built = self._build_notes(notes, float(clip["length"]))
        total = len(built) if replace else len(clip["notes"]) + len(built)
        if total > MAX_NOTES_PER_CLIP:
            raise ValueError(f"Clip notes exceed {MAX_NOTES_PER_CLIP}")
        if replace:
            clip["notes"] = built
        else:
            clip["notes"].extend(built)
        return built

    def set_drum_pattern(
        self,
        clip_ref: str | int | dict[str, Any],
        pattern: dict[str, list[float]],
        *,
        track: str | int | dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        owner, clip = self.find_clip(clip_ref, track=track)
        if owner["kind"] != "drums":
            raise ValueError("set_drum_pattern() requires a drums clip")
        if not isinstance(pattern, dict):
            raise ValueError("pattern must be a dict mapping drum name to beat list")
        length = float(clip["length"])
        items: list[dict[str, Any]] = []
        for drum_name, beats_list in pattern.items():
            key = str(drum_name).strip().lower()
            if key not in DRUM_NAMES:
                raise ValueError(f"Unknown drum '{drum_name}'. Use: {', '.join(DRUM_NAMES)}")
            pitch = DRUM_NAMES[key]
            for beat in beats_list:
                b = float(beat)
                items.append({
                    "pitch": pitch,
                    "beat": b,
                    "duration": min(0.25, max(0.01, length - b)),
                    "velocity": 0.8,
                })
        built = self._build_notes(items, length)
        if len(built) > MAX_NOTES_PER_CLIP:
            raise ValueError(f"Clip notes exceed {MAX_NOTES_PER_CLIP}")
        clip["notes"] = built
        return clip

    def import_midi(self, midi_path: Path | str, *, start_beat: float = 0.0) -> list[dict[str, Any]]:
        """Parse a .mid file and append its piano/drums tracks non-destructively."""
        src = Path(midi_path).resolve()
        if not src.is_file():
            raise FileNotFoundError(f"MIDI file not found: {src}")
        parsed = parse_midi_bytes(src.read_bytes())
        if len(self.tracks) + len(parsed["groups"]) > MAX_TRACKS:
            raise ValueError(f"Importing requires {len(parsed['groups'])} tracks (max {MAX_TRACKS})")
        if not self.tracks:
            self.bpm = max(40.0, min(240.0, round(parsed["bpm"])))
        import_id = str(uuid.uuid4())
        color = _next_color(self.tracks)
        tempo_map = parsed.get("tempoMap") or [{"beat": 0.0, "bpm": parsed["bpm"]}]
        stem = src.stem[:100]
        created: list[dict[str, Any]] = []
        for group in parsed["groups"]:
            kind = group["kind"]
            converted = []
            for n in group["notes"]:
                beat = _midi_beat_to_seconds(n["beat"], tempo_map) * self.bpm / 60.0
                end = _midi_beat_to_seconds(n["beat"] + n["duration"], tempo_map) * self.bpm / 60.0
                converted.append({
                    "id": str(uuid.uuid4()),
                    "pitch": n["pitch"],
                    "beat": beat,
                    "duration": max(0.01, end - beat),
                    "velocity": max(0.01, n["velocity"]),
                })
            t_idx = len(self.tracks) + 1
            t = self.add_track(f"{stem} · {kind} {t_idx}", kind=kind, color=color, gain=0.75)
            t["midiImport"] = {"id": import_id, "name": src.name[:200]}
            end_b = max((n["beat"] + n["duration"] for n in converted), default=0.0)
            if self.beats_to_sec(start_beat + end_b) > MAX_DURATION_SEC:
                raise ValueError("Imported MIDI exceeds 10-minute project limit")
            offset = 0.0
            while offset < end_b:
                chunk_notes = [
                    {**n, "id": str(uuid.uuid4()), "beat": round(n["beat"] - offset, 6)}
                    for n in converted
                    if offset <= n["beat"] < offset + 64.0
                ]
                if chunk_notes:
                    region_end = max((n["beat"] + n["duration"] for n in chunk_notes), default=0.25)
                    rlen = max(0.25, math.ceil(region_end * 4.0) / 4.0)
                    t["clips"].append({
                        "id": str(uuid.uuid4()),
                        "name": src.name[:120],
                        "start": round(offset + start_beat, 6),
                        "length": round(rlen, 6),
                        "notes": chunk_notes,
                    })
                offset += 64.0
            created.append(t)
        return created

    def export_midi(
        self,
        dst_path: Path | str,
        *,
        clip_ref: str | int | dict[str, Any] | None = None,
        track: str | int | dict[str, Any] | None = None,
    ) -> Path:
        """Export one piano clip (Type 0) or all MIDI tracks (Type 1) to a .mid file."""
        self.validate()
        clip_id = None
        if clip_ref is not None:
            owner, clip = self.find_clip(clip_ref, track=track)
            if owner["kind"] != "piano":
                raise ValueError("Single-clip MIDI export requires a piano clip")
            clip_id = clip["id"]
        data = export_midi_bytes(self.doc, clip_id=clip_id)
        dst = Path(dst_path)
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(data)
        return dst

    def add_clip(
        self,
        track_ref: str | int | dict[str, Any],
        audio_path: Path | str,
        *,
        start_sec: float = 0.0,
        name: str | None = None,
        trim_start: float = 0.0,
        trim_end: float | None = None,
        gain_db: float | None = None,
        fade_in: float | None = None,
        fade_out: float | None = None,
    ) -> dict[str, Any]:
        track = self.find_track(track_ref)
        if track["kind"] != "audio":
            raise ValueError("add_clip() requires an audio track; use add_midi_clip() for piano/drums tracks")
        if len(track["clips"]) >= MAX_CLIPS_PER_TRACK:
            raise ValueError(f"Track '{track['name']}' already has {MAX_CLIPS_PER_TRACK} clips")
        entry = self.add_asset(audio_path, display_name=name)
        dur = audio_duration(self.root / entry["path"])
        t0 = max(0.0, float(trim_start))
        t1 = dur if trim_end is None else min(dur, float(trim_end))
        if t1 - t0 < 0.001:
            raise ValueError("Clip duration must be at least 1 ms")
        if start_sec < 0 or start_sec + (t1 - t0) > MAX_DURATION_SEC:
            raise ValueError("Clip exceeds 0..600s project bounds")
        clip: dict[str, Any] = {
            "id": str(uuid.uuid4()),
            "name": (name or Path(audio_path).stem)[:200],
            "assetId": entry["id"],
            "start": self.sec_to_beats(start_sec),
            "trimStart": round(t0, 6),
            "trimEnd": round(t1, 6),
        }
        if gain_db is not None and abs(gain_db) > 1e-6:
            clip["gainDb"] = round(max(-60.0, min(24.0, float(gain_db))), 2)
        if fade_in is not None and fade_in > 0:
            clip["fadeIn"] = round(min(600.0, float(fade_in)), 4)
        if fade_out is not None and fade_out > 0:
            clip["fadeOut"] = round(min(600.0, float(fade_out)), 4)
        track["clips"].append(clip)
        track["clips"].sort(key=lambda c: c["start"])
        return clip

    def validate(self) -> None:
        """Validate manifest against StudioCore and Simple DAW workspace invariants."""
        if self.doc.get("format") != "simple-daw-workspace" or self.doc.get("version") != 1:
            raise ValueError("Invalid workspace wrapper format/version")
        p = self.project
        if p.get("kind") != "simple-daw" or p.get("version") != 1:
            raise ValueError("Invalid project kind/version")
        if not isinstance(p.get("name"), str) or len(p["name"]) > 200:
            raise ValueError("Invalid project name")
        bpm = p.get("bpm")
        master = p.get("master")
        if not (isinstance(bpm, (int, float)) and 40 <= bpm <= 240):
            raise ValueError("Invalid BPM")
        if not (isinstance(master, (int, float)) and 0 <= master <= 1):
            raise ValueError("Invalid master volume")
        tracks = p.get("tracks")
        if not isinstance(tracks, list) or len(tracks) > MAX_TRACKS:
            raise ValueError("Invalid tracks list")

        assets_by_id = {a["id"]: a for a in self.assets}
        seen_ids: set[str] = set()
        dur_cache: dict[str, float] = {}

        def check_id(val: Any) -> None:
            if not isinstance(val, str) or not UUID_RE.match(val) or val in seen_ids:
                raise ValueError(f"Invalid or duplicate UUID: {val}")
            seen_ids.add(val)

        def check_asset(asset_id: str, trim_end: float) -> None:
            entry = assets_by_id.get(asset_id)
            if not entry:
                raise ValueError(f"Missing asset entry for {asset_id}")
            rel = entry.get("path", "")
            if not re.fullmatch(r"assets/[\w.-]+", rel):
                raise ValueError(f"Invalid asset path: {rel}")
            fp = self.root / rel
            if not fp.is_file() or fp.stat().st_size != entry.get("size"):
                raise ValueError(f"Missing or size-mismatched asset on disk: {rel}")
            if asset_id not in dur_cache:
                dur_cache[asset_id] = audio_duration(fp)
            if trim_end > dur_cache[asset_id] + 0.005:
                raise ValueError(
                    f"Clip trimEnd {trim_end:.4f}s exceeds asset duration {dur_cache[asset_id]:.4f}s ({entry['name']})"
                )

        max_end_sec = 0.0
        for t in tracks:
            check_id(t.get("id"))
            kind = t.get("kind")
            if kind not in TRACK_KINDS:
                raise ValueError(f"Unsupported track kind: {kind}")
            if len(t.get("clips", [])) > MAX_CLIPS_PER_TRACK:
                raise ValueError(f"Track '{t.get('name')}' exceeds {MAX_CLIPS_PER_TRACK} clips")
            for c in t["clips"]:
                check_id(c.get("id"))
                cstart = float(c["start"])
                if cstart < 0 or cstart > 4096:
                    raise ValueError(f"Invalid clip start on '{c.get('name')}'")
                if kind == "audio":
                    ts, te = float(c["trimStart"]), float(c["trimEnd"])
                    if ts < 0 or te - ts < 0.001 or te > MAX_DURATION_SEC:
                        raise ValueError(f"Invalid trim on clip '{c.get('name')}'")
                    check_asset(c["assetId"], te)
                    end_sec = self.beats_to_sec(cstart) + (te - ts)
                    if end_sec > max_end_sec:
                        max_end_sec = end_sec
                    if "takes" in c:
                        tk = c["takes"]
                        period = float(tk["period"])
                        count = int(tk["count"])
                        idx = int(tk["index"])
                        if count < 2 or not (0 <= idx < count) or not (0.001 <= period <= MAX_DURATION_SEC):
                            raise ValueError(f"Invalid takes metadata on clip '{c.get('name')}'")
                        if "sources" in tk:
                            sources = tk["sources"]
                            if len(sources) != count:
                                raise ValueError(f"takes.sources length mismatch on clip '{c.get('name')}'")
                            active = sources[idx]
                            if active["assetId"] != c["assetId"]:
                                raise ValueError(f"Active take assetId mismatch on clip '{c.get('name')}'")
                            if ts < active["trimStart"] - 0.001 or te > active["trimEnd"] + 0.001:
                                raise ValueError(f"Clip trim outside active take bounds on '{c.get('name')}'")
                            for s in sources:
                                sts, ste = float(s["trimStart"]), float(s["trimEnd"])
                                if sts < 0 or ste - sts < 0.00099 or ste - sts > period + 0.001:
                                    raise ValueError(f"Invalid take source bounds on '{c.get('name')}'")
                                check_asset(s["assetId"], ste)
                else:
                    clen = float(c["length"])
                    notes = c.get("notes")
                    if not (0.25 <= clen <= 256.0) or not isinstance(notes, list) or len(notes) > MAX_NOTES_PER_CLIP:
                        raise ValueError(f"Invalid note region '{c.get('name')}'")
                    for n in notes:
                        check_id(n.get("id"))
                        pitch = n.get("pitch")
                        beat = float(n["beat"])
                        dur = float(n["duration"])
                        vel = float(n["velocity"])
                        if not isinstance(pitch, int) or isinstance(pitch, bool) or not (0 <= pitch <= 127):
                            raise ValueError(f"Invalid note pitch on '{c.get('name')}'")
                        if not (0.0 <= beat <= clen - 0.001) or not (0.01 <= dur <= clen - beat + 1e-5) or not (0.01 <= vel <= 1.0):
                            raise ValueError(f"Invalid note timing or velocity on '{c.get('name')}'")
                    end_sec = self.beats_to_sec(cstart + clen)
                    if end_sec > max_end_sec:
                        max_end_sec = end_sec
        if max_end_sec > MAX_DURATION_SEC + 1e-6:
            raise ValueError(f"Project duration {max_end_sec:.2f}s exceeds 10-minute limit")

    def save(self) -> str:
        """Validate and atomically write ``project.json``; returns its SHA-256 revision."""
        self.validate()
        self.root.mkdir(parents=True, exist_ok=True)
        raw = (json.dumps(self.doc, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
        fd, tmp_name = tempfile.mkstemp(dir=self.root, prefix=".project-", suffix=".tmp")
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(raw)
            os.replace(tmp_name, self.manifest_path)
        except BaseException:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise
        return hashlib.sha256(raw).hexdigest()

    def summary(self) -> str:
        lines = [
            f"Project: {self.name} ({self.root.name})",
            f"BPM: {self.bpm:g} | Master: {self.master:.3f} | Tracks: {len(self.tracks)} | Assets: {len(self.assets)}",
        ]
        scripts = self.list_scripts()
        if scripts:
            lines.append(f"Scripts ({len(scripts)}): " + ", ".join(scripts))
        for i, t in enumerate(self.tracks, 1):
            flags = []
            if t.get("mute"):
                flags.append("M")
            if t.get("solo"):
                flags.append("S")
            flag_s = f" [{','.join(flags)}]" if flags else ""
            pan = float(t.get("pan") or 0.0)
            pan_s = f" pan={pan:+.2f}" if abs(pan) > 1e-4 else ""
            takes_n = sum(1 for c in t["clips"] if c.get("takes"))
            takes_s = f" ({takes_n} multi-take)" if takes_n else ""
            kind = t.get("kind", "audio")
            kind_s = f" [{kind}]" if kind != "audio" else ""
            notes_s = f" notes={sum(len(c.get('notes', [])) for c in t['clips'])}" if kind != "audio" else ""
            lines.append(
                f"  {i:02d}. {t['name']}{kind_s} | clips={len(t['clips'])}{takes_s}{notes_s} | gain={t['gain']:.2f}{pan_s}{flag_s}"
            )
        return "\n".join(lines)


def mix_project(
    proj: WorkspaceProject,
    dst_wav: Path | str | None = None,
    *,
    start_sec: float | None = None,
    end_sec: float | None = None,
    track_refs: list[str | int | dict[str, Any]] | None = None,
    include_muted: bool = False,
    sample_rate: int = 48000,
) -> dict[str, Any]:
    """Offline-sum active tracks (audio + synthesized MIDI) and report levels."""
    if track_refs is not None:
        selected = [proj.find_track(r) for r in track_refs]
    else:
        has_solo = any(t.get("solo") for t in proj.tracks)
        selected = [
            t for t in proj.tracks
            if (include_muted or (not t.get("mute") and (not has_solo or t.get("solo"))))
            and float(t.get("gain", 0.0)) > 0.0
            and any(t.get("kind") == "audio" or c.get("notes") for c in t.get("clips", []))
        ]

    if not selected:
        raise ValueError("No audible tracks to mix")

    auto_end = max(
        proj.clip_timing(c)["end_sec"]
        for t in selected
        for c in t["clips"]
        if t.get("kind") == "audio" or c.get("notes")
    )
    t_from = max(0.0, float(start_sec or 0.0))
    t_to = auto_end if end_sec is None else float(end_sec)
    if t_to <= t_from:
        raise ValueError(f"Empty mix range [{t_from}, {t_to}]")

    total_frames = int(round((t_to - t_from) * sample_rate))
    mix = array("f", [0.0]) * (total_frames * 2)
    decoded_cache: dict[str, array] = {}
    clips_rendered = 0

    for t in selected:
        t_gain = float(t["gain"])
        pan = float(t.get("pan") or 0.0)
        gl, gr = _pan_gains(pan)
        kind = t.get("kind", "audio")
        for c in t["clips"]:
            if kind != "audio":
                if not c.get("notes"):
                    continue
                c_start = proj.beats_to_sec(c["start"])
                c_len = proj.beats_to_sec(c["length"])
                a = max(t_from, c_start)
                b = min(t_to, c_start + c_len)
                if b <= a:
                    continue
                src = _synth_midi_clip(c, kind, proj.bpm, sample_rate, a - c_start, b - c_start)
                d0 = int(round((a - t_from) * sample_rate))
                n_frames = min(len(src), total_frames - d0)
                if d0 < 0 or n_frames <= 0:
                    continue
                clips_rendered += 1
                for f in range(n_frames):
                    m = src[f] * t_gain
                    di = (d0 + f) * 2
                    if pan <= 0:
                        mix[di] += m + m * gl
                        mix[di + 1] += m * gr
                    else:
                        mix[di] += m * gl
                        mix[di + 1] += m + m * gr
                continue
            c_start = proj.beats_to_sec(c["start"])
            c_len = float(c["trimEnd"]) - float(c["trimStart"])
            a = max(t_from, c_start)
            b = min(t_to, c_start + c_len)
            if b <= a:
                continue
            aid = c["assetId"]
            if aid not in decoded_cache:
                decoded_cache[aid], _ = _decode_stereo_float(proj.asset_path(aid), sample_rate=sample_rate)
            src = decoded_cache[aid]
            src_frames = len(src) // 2
            s0 = int(round((float(c["trimStart"]) + (a - c_start)) * sample_rate))
            d0 = int(round((a - t_from) * sample_rate))
            n_frames = min(int(round((b - a) * sample_rate)), src_frames - s0, total_frames - d0)
            if s0 < 0 or d0 < 0 or n_frames <= 0:
                continue
            clips_rendered += 1
            has_fades = bool(c.get("fadeIn") or c.get("fadeOut"))
            base_g = t_gain * (10.0 ** (float(c.get("gainDb") or 0.0) / 20.0))
            rel_start = a - c_start
            for f in range(n_frames):
                env = _clip_envelope_gain(c, rel_start + f / sample_rate) * t_gain if has_fades else base_g
                si = (s0 + f) * 2
                di = (d0 + f) * 2
                l_in = src[si] * env
                r_in = src[si + 1] * env
                if pan <= 0:
                    mix[di] += l_in + r_in * gl
                    mix[di + 1] += r_in * gr
                else:
                    mix[di] += l_in * gl
                    mix[di + 1] += r_in + l_in * gr

    raw_peak = max((abs(v) for v in mix), default=0.0)
    master = proj.master
    if master != 1.0:
        for i in range(len(mix)):
            mix[i] *= master
    final_peak = raw_peak * master
    step = 4 if len(mix) > 400_000 else 1
    sq = sum(mix[i] * mix[i] for i in range(0, len(mix), step))
    rms = math.sqrt(sq / max(1, (len(mix) + step - 1) // step))

    if dst_wav is not None:
        write_stereo_wav(dst_wav, mix, sample_rate=sample_rate)

    return {
        "start_sec": round(t_from, 6),
        "end_sec": round(t_to, 6),
        "duration": round(total_frames / float(sample_rate), 6),
        "sample_rate": sample_rate,
        "tracks_rendered": len(selected),
        "clips_rendered": clips_rendered,
        "master": master,
        "raw_peak": round(raw_peak, 6),
        "peak": round(final_peak, 6),
        "peak_dbfs": round(20.0 * math.log10(max(final_peak, 1e-12)), 2),
        "rms_dbfs": round(20.0 * math.log10(max(rms, 1e-12)), 2),
        "clipped": final_peak > 1.00001,
        "output": str(Path(dst_wav).resolve()) if dst_wav is not None else None,
    }
