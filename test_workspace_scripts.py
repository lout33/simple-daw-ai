"""Tests for project scripts/ folder support, Save As preservation, status API,
and reusable WorkspaceProject non-destructive Python helpers.

Uses only disposable temporary directories and isolated loopback ports.
"""
from __future__ import annotations

import hashlib
import json
import math
import subprocess
import tempfile
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
import uuid
import wave
from array import array
from http.server import ThreadingHTTPServer
from pathlib import Path

import workspace_helper as wh
import workspace_server as ws

HERE = Path(__file__).resolve().parent


def make_sine_wav(path: Path, freq: float, duration: float, amp: float = 0.25, rate: int = 44100, channels: int = 1) -> Path:
    n = int(round(duration * rate))
    samples = array("h")
    for i in range(n):
        v = int(round(amp * math.sin(2.0 * math.pi * freq * i / rate) * 32767))
        for _ in range(channels):
            samples.append(v)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        wf.writeframes(samples.tobytes())
    return path


def validate_with_studio_core(project_json: Path) -> None:
    code = (
        f"const fs=require('fs'), C=require({json.dumps(str(HERE / 'studio-core.js'))});"
        f"const doc=JSON.parse(fs.readFileSync({json.dumps(str(project_json))},'utf8'));"
        "C.validate(doc.project);"
    )
    res = subprocess.run(["node", "-e", code], capture_output=True, text=True)
    if res.returncode != 0:
        raise AssertionError(f"StudioCore.validate failed: {res.stderr or res.stdout}")


class WorkspaceHelperTests(unittest.TestCase):
    def test_create_add_takes_validate_and_mix(self) -> None:
        with tempfile.TemporaryDirectory(prefix="sdaw-helper-") as tmp:
            root = Path(tmp)
            proj_dir = root / "demo-song"
            proj = wh.WorkspaceProject.create(proj_dir, "Demo Song", bpm=120, master=0.8)
            self.assertTrue((proj_dir / "assets").is_dir())
            self.assertTrue((proj_dir / "scripts").is_dir())

            # Create script inside scripts/ and resolve project via from_script()
            script = proj_dir / "scripts" / "enhance.py"
            script.write_text("# demo\n", encoding="utf-8")
            nested = proj_dir / "scripts" / "lib" / "eq.py"
            nested.parent.mkdir(parents=True, exist_ok=True)
            nested.write_text("# eq\n", encoding="utf-8")
            (proj_dir / "scripts" / ".hidden.py").write_text("skip", encoding="utf-8")
            pycache = proj_dir / "scripts" / "__pycache__"
            pycache.mkdir()
            (pycache / "enhance.cpython-312.pyc").write_bytes(b"123")

            reopened = wh.WorkspaceProject.from_script(nested)
            self.assertEqual(reopened.root, proj_dir.resolve())
            self.assertEqual(reopened.list_scripts(), ["enhance.py", "lib/eq.py"])

            orig_wav = make_sine_wav(root / "orig.wav", 440.0, 2.0, amp=0.20)
            proc1_wav = make_sine_wav(root / "proc1.wav", 880.0, 1.5, amp=0.40)
            proc2_wav = make_sine_wav(root / "proc2.wav", 660.0, 1.8, amp=0.30)

            track = reopened.add_track("Voz Lead", pan=-0.25)
            clip = reopened.add_clip(track, orig_wav, start_sec=0.5, name="Frase 1", trim_start=0.25, trim_end=1.75)
            orig_asset_id = clip["assetId"]
            orig_asset_bytes = (proj_dir / reopened.asset_entry(orig_asset_id)["path"]).read_bytes()

            # Extract active trimmed slice via stdlib WAV path (no ffmpeg needed for matching rate)
            sliced = reopened.extract_clip_wav(clip, root / "sliced.wav", sample_rate=44100)
            self.assertAlmostEqual(wh.audio_duration(sliced), 1.5, places=3)

            # Attach first processed take -> 2 takes, new take active, original preserved intact
            reopened.add_processed_take(clip, proc1_wav, label="Clean Vocal", original_label="Original")
            self.assertEqual(clip["takes"]["count"], 2)
            self.assertEqual(clip["takes"]["index"], 1)
            self.assertEqual(clip["takes"]["sources"][0]["assetId"], orig_asset_id)
            self.assertEqual(clip["takes"]["sources"][0]["label"], "Original")
            self.assertEqual(clip["takes"]["sources"][1]["label"], "Clean Vocal")
            self.assertAlmostEqual(clip["trimEnd"] - clip["trimStart"], 1.5, places=4)
            self.assertEqual((proj_dir / reopened.asset_entry(orig_asset_id)["path"]).read_bytes(), orig_asset_bytes)

            # Attach second processed take without activating (keep Clean Vocal active)
            reopened.add_processed_take(clip, proc2_wav, label="Hall", activate=False)
            self.assertEqual(clip["takes"]["count"], 3)
            self.assertEqual(clip["takes"]["index"], 1)
            self.assertEqual(clip["takes"]["sources"][2]["label"], "Hall")
            # Default extend=False keeps timing clamped to original clip length (1.5s)
            self.assertAlmostEqual(clip["takes"]["sources"][2]["trimEnd"], 1.5, places=4)

            rev = reopened.save()
            self.assertEqual(rev, hashlib.sha256((proj_dir / "project.json").read_bytes()).hexdigest())
            validate_with_studio_core(proj_dir / "project.json")

            # Offline mix check (pure stdlib WAV decode at matching 44100 Hz)
            out_wav = root / "mix.wav"
            stats = wh.mix_project(reopened, dst_wav=out_wav, sample_rate=44100)
            self.assertEqual(stats["tracks_rendered"], 1)
            self.assertEqual(stats["clips_rendered"], 1)
            self.assertFalse(stats["clipped"])
            self.assertGreater(stats["peak"], 0.1)
            self.assertAlmostEqual(wh.audio_duration(out_wav), 2.0, places=2)


class WorkspaceServerScriptsTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="sdaw-srv-")
        self.projects = Path(self._tmp.name)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), ws.Handler)
        self.server.projects = self.projects.resolve()
        self.port = self.server.server_port
        self.base = f"http://127.0.0.1:{self.port}"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self._tmp.cleanup()

    def _req(self, path: str, method: str = "GET", body: bytes | None = None, headers: dict[str, str] | None = None):
        hdrs = dict(headers or {})
        if method != "GET":
            hdrs.setdefault("Origin", self.base)
            hdrs.setdefault("X-DAW", "workspace")
        req = urllib.request.Request(self.base + path, data=body, headers=hdrs, method=method)
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode("utf-8", errors="replace")

    def test_status_catalog_and_save_as_copies_scripts(self) -> None:
        src_name = "Canción Ñ"
        src_dir = self.projects / src_name
        proj = wh.WorkspaceProject.create(src_dir, src_name)
        wav = make_sine_wav(self.projects / "_tmp.wav", 440.0, 1.0)
        t = proj.add_track("Voz")
        proj.add_clip(t, wav, start_sec=0.0, name="Toma")
        rev1 = proj.save()

        # Populate scripts/ including nested file, ignored files, and a symlink that must be ignored
        (src_dir / "scripts" / "mix.py").write_text("print('mix')\n", encoding="utf-8")
        (src_dir / "scripts" / "fx").mkdir(parents=True, exist_ok=True)
        (src_dir / "scripts" / "fx" / "reverb.py").write_text("print('rev')\n", encoding="utf-8")
        (src_dir / "scripts" / ".secret.py").write_text("nope", encoding="utf-8")
        (src_dir / "scripts" / "__pycache__").mkdir()
        (src_dir / "scripts" / "__pycache__" / "mix.pyc").write_bytes(b"00")
        outside = self.projects / "_outside.txt"
        outside.write_text("outside", encoding="utf-8")
        (src_dir / "scripts" / "link.py").symlink_to(outside)

        # Catalog lists script count accurately (2 real scripts)
        code, items = self._req("/api/projects")
        self.assertEqual(code, 200)
        entry = next(i for i in items if i["id"] == src_name)
        self.assertEqual(entry["scripts"], 2)

        # Status endpoint returns exact SHA-256 revision & sorted scripts list
        enc_src = urllib.parse.quote(src_name, safe="")
        code, st = self._req(f"/api/projects/{enc_src}/status")
        self.assertEqual(code, 200)
        self.assertEqual(st["revision"], rev1)
        self.assertEqual(st["scripts"], ["fx/reverb.py", "mix.py"])

        # Save As via staging + X-Copy-Scripts-From copies scripts cleanly
        dst_name = "Canción Ñ copia"
        enc_dst = urllib.parse.quote(dst_name, safe="")
        token = str(uuid.uuid4())
        asset = proj.assets[0]
        asset_bytes = (src_dir / asset["path"]).read_bytes()
        code, _ = self._req(
            f"/api/projects/{enc_dst}/{asset['path']}",
            method="PUT",
            body=asset_bytes,
            headers={"X-Staging": token},
        )
        self.assertEqual(code, 200)

        manifest_bytes = (src_dir / "project.json").read_bytes()
        code, _ = self._req(
            f"/api/projects/{enc_dst}/project.json",
            method="PUT",
            body=manifest_bytes,
            headers={
                "X-Staging": token,
                "X-Revision": "new",
                "X-Copy-Scripts-From": enc_src,
            },
        )
        self.assertEqual(code, 200)

        dst_dir = self.projects / dst_name
        self.assertTrue((dst_dir / "scripts" / "mix.py").is_file())
        self.assertTrue((dst_dir / "scripts" / "fx" / "reverb.py").is_file())
        self.assertEqual((dst_dir / "scripts" / "mix.py").read_text(encoding="utf-8"), "print('mix')\n")
        self.assertFalse((dst_dir / "scripts" / ".secret.py").exists())
        self.assertFalse((dst_dir / "scripts" / "__pycache__").exists())
        self.assertFalse((dst_dir / "scripts" / "link.py").exists())

        # Traversal in X-Copy-Scripts-From is rejected
        bad_token = str(uuid.uuid4())
        code, _ = self._req(
            "/api/projects/traversal-test/project.json",
            method="PUT",
            body=json.dumps({
                "format": "simple-daw-workspace",
                "version": 1,
                "project": {"kind": "simple-daw", "version": 1, "name": "T", "bpm": 120, "master": 0.8, "loop": None, "tracks": []},
                "range": None,
                "cycle": False,
                "assets": [],
            }).encode("utf-8"),
            headers={
                "X-Staging": bad_token,
                "X-Revision": "new",
                "X-Copy-Scripts-From": "..%2Fetc",
            },
        )
        self.assertEqual(code, 400)
        self.assertFalse((self.projects / "traversal-test").exists())

        # Brand-new project creates empty scripts/ folder automatically
        new_token = str(uuid.uuid4())
        code, _ = self._req(
            "/api/projects/fresh-proj/project.json",
            method="PUT",
            body=json.dumps({
                "format": "simple-daw-workspace",
                "version": 1,
                "project": {"kind": "simple-daw", "version": 1, "name": "Fresh", "bpm": 120, "master": 0.8, "loop": None, "tracks": []},
                "range": None,
                "cycle": False,
                "assets": [],
            }).encode("utf-8"),
            headers={"X-Staging": new_token, "X-Revision": "new"},
        )
        self.assertEqual(code, 200)
        self.assertTrue((self.projects / "fresh-proj" / "scripts").is_dir())


if __name__ == "__main__":
    unittest.main()
