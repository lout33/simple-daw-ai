"""Standalone extraction checks; synthetic fixture directories are retained."""
import functools
import http.server
import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.request import Request, urlopen
from urllib.error import HTTPError

import numpy as np
import soundfile as sf

from new import create_project
import serve
from timeline import render


class StandaloneTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="simple-daw-test-"))

    def test_blank_project_and_nonoverwrite(self):
        folder = self.root / "blank"
        data = create_project(folder)
        self.assertEqual(data["clips"], [])
        self.assertEqual(data["vocal_anchor"], 1)
        self.assertEqual(data["n_tracks"], 3)
        before = (folder / "timeline.json").read_bytes()
        with self.assertRaises(FileExistsError):
            create_project(folder)
        self.assertEqual((folder / "timeline.json").read_bytes(), before)

    def make_audio(self, name="tone.wav", sr=44100):
        path = self.root / name
        samples = .1 * np.sin(2 * np.pi * 440 * np.arange(sr // 4) / sr)
        sf.write(path, samples, sr)
        return str(path)

    def test_import_tracks_are_zero_based(self):
        data = create_project(self.root / "song", [self.make_audio()])
        self.assertEqual(data["clips"][0]["track"], 0)

    def test_import_does_not_overwrite_media(self):
        folder = self.root / "song"
        folder.mkdir()
        existing = folder / "tone.wav"
        existing.write_bytes(b"existing media")
        with self.assertRaises(FileExistsError):
            create_project(folder, [self.make_audio()])
        self.assertEqual(existing.read_bytes(), b"existing media")

    def test_export_resamples_and_preserves_inputs(self):
        source = self.make_audio()
        folder = self.root / "song"
        create_project(folder, [source])
        before = (folder / "tone.wav").read_bytes()
        destination = render(folder)
        audio, sr = sf.read(destination)
        self.assertEqual(sr, 48000)
        self.assertEqual(audio.shape[1], 2)
        self.assertAlmostEqual(len(audio) / sr, .25, places=3)
        self.assertGreater(float(np.max(np.abs(audio))), .02)
        self.assertLess(float(np.max(np.abs(audio))), .04)
        self.assertEqual((folder / "tone.wav").read_bytes(), before)
        with self.assertRaises(FileExistsError):
            render(folder, "tone.wav")
        with self.assertRaises(FileExistsError):
            render(folder)

    def test_empty_and_muted_exports_are_explicit(self):
        folder = self.root / "empty"
        create_project(folder)
        with self.assertRaisesRegex(ValueError, "No audible"):
            render(folder)
        song = self.root / "muted"
        data = create_project(song, [self.make_audio()])
        data["muted_tracks"] = [0]
        (song / "timeline.json").write_text(json.dumps(data))
        with self.assertRaisesRegex(ValueError, "No audible"):
            render(song)
        self.assertFalse((song / "mix.wav").exists())

    def test_export_respects_trim_placement_and_gain(self):
        song = self.root / "trim"
        data = create_project(song, [self.make_audio(sr=48000)])
        data["clips"][0].update(start=.1, trim_start=.05, trim_end=.15, gain_db=-6)
        (song / "timeline.json").write_text(json.dumps(data))
        samples, sr = sf.read(render(song))
        self.assertAlmostEqual(len(samples) / sr, .2, places=3)
        self.assertTrue(np.all(samples[:4800] == 0))
        self.assertAlmostEqual(float(np.max(np.abs(samples))), .1 * .32 * 10 ** (-6 / 20), places=4)

    def test_server_round_trip_and_unique_imports(self):
        folder = self.root / "session"
        create_project(folder)
        handler = functools.partial(serve.H, directory=str(folder))
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        previous = os.getcwd()
        try:
            os.chdir(folder)
            with patch.object(serve, "MIDI_DIR", str(self.root / "midi_projects")):
                thread.start()
                base = f"http://127.0.0.1:{server.server_port}"

                def request(path, data=None, method=None):
                    with urlopen(Request(base + path, data=data, method=method), timeout=5) as response:
                        return response.read()

                self.assertIn(b"Simple DAW", request("/editor.html"))
                self.assertIn(b"Simple DAW", request("/midi_editor.html"))
                first = request("/upload?name=tone.wav", b"first", "POST").decode()
                second = request("/upload?name=tone.wav", b"second", "POST").decode()
                self.assertNotEqual(first, second)
                self.assertEqual(request("/" + first), b"first")
                self.assertEqual(request("/" + second), b"second")
                created = json.loads(request("/midi_projects.json", b'{"name":"test"}', "POST"))
                path = "/" + created["path"]
                project = json.loads(request(path))
                project["notes"] = [{"layer": "lead", "midi": 60, "beat": 0, "duration": 1, "velocity": .7}]
                request(path, json.dumps(project).encode(), "PUT")
                self.assertEqual(json.loads(request(path))["notes"], project["notes"])
                with self.assertRaises(HTTPError) as error:
                    request("/openutau", b"{}", "POST")
                self.assertEqual(error.exception.code, 403)
                error.exception.close()
        finally:
            if thread.is_alive():
                server.shutdown()
                thread.join(timeout=5)
            server.server_close()
            os.chdir(previous)


if __name__ == "__main__":
    unittest.main()
