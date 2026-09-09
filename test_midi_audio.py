"""Dependency-free endpoint tests. Scratch fixtures are retained, not deleted."""
import io
import json
import os
import tempfile
import unittest
from unittest.mock import patch
from urllib.parse import quote

import serve


class AudioUploadTests(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="music-edit-audio-test-")
        self.patch = patch.object(serve, "HERE", self.root)
        self.patch.start()
        self.addCleanup(self.patch.stop)

    def request(self, method, path, body=b"", headers=None):
        handler = object.__new__(serve.H)
        handler.path = path
        handler.headers = {"Content-Length": str(len(body)), "Host": "127.0.0.1:8093", **(headers or {})}
        handler.rfile = io.BytesIO(body)
        handler.wfile = io.BytesIO()
        result = {}

        def send_bytes(status, content, content_type):
            result.update(status=status, body=content, content_type=content_type)

        handler._send_bytes = send_bytes
        handler.send_error = lambda status, *args: result.update(status=status)
        getattr(handler, "do_" + method)()
        return result

    def upload(self, name="vocal.wav", body=b"RIFF-test"):
        result = self.request("POST", "/midi_audio?name=" + quote(name), body)
        self.assertEqual(result["status"], 201)
        return json.loads(result["body"])

    def test_upload_and_read_from_repo_not_cwd(self):
        value = self.upload("my vocal.wav")
        self.assertEqual(value["name"], "my vocal.wav")
        self.assertTrue(value["path"].startswith("midi_audio/"))
        self.assertTrue(os.path.isfile(os.path.join(self.root, value["path"])))
        result = self.request("GET", "/" + value["path"])
        self.assertEqual(result["status"], 200)
        self.assertEqual(result["body"], b"RIFF-test")
        self.assertEqual(result["content_type"], "audio/wav")

    def test_duplicate_names_keep_both_takes(self):
        first = self.upload(body=b"first")
        second = self.upload(body=b"second")
        self.assertNotEqual(first["path"], second["path"])
        self.assertEqual(self.request("GET", "/" + first["path"])["body"], b"first")
        self.assertEqual(self.request("GET", "/" + second["path"])["body"], b"second")

    def test_bad_names_and_extensions(self):
        for name in ["", "../secret.wav", "nested/file.wav", "nested\\file.wav", "app.html", "x\x00.wav"]:
            with self.subTest(name=name):
                result = self.request("POST", "/midi_audio?name=" + quote(name), b"test")
                self.assertEqual(result["status"], 400)

    def test_bad_lengths_and_incomplete_body(self):
        for length, expected in [("0", 400), ("-1", 400), ("no", 400), ("80000001", 413), ("12", 400)]:
            result = self.request("POST", "/midi_audio?name=v.wav", b"",
                                  {"Content-Length": length})
            self.assertEqual(result["status"], expected)

    def test_directory_and_traversal_not_served(self):
        for path in ["/midi_audio", "/midi_audio/", "/midi_audio/../serve.py",
                     "/midi_audio/%2e%2e%2fsecret.wav", "/midi_audio/a/b.wav"]:
            self.assertEqual(self.request("GET", path)["status"], 404)

    def test_missing_file(self):
        self.assertEqual(self.request("GET", "/midi_audio/missing.wav")["status"], 404)

    def test_symlink_file_and_directory_rejected(self):
        outside = os.path.join(self.root, "outside.wav")
        with open(outside, "wb") as handle:
            handle.write(b"private fixture")
        os.mkdir(os.path.join(self.root, "midi_audio"))
        os.symlink(outside, os.path.join(self.root, "midi_audio", "linked.wav"))
        self.assertEqual(self.request("GET", "/midi_audio/linked.wav")["status"], 404)
        other_root = tempfile.mkdtemp(prefix="music-edit-symlink-test-")
        os.symlink(os.path.join(self.root, "midi_audio"), os.path.join(other_root, "midi_audio"))
        with patch.object(serve, "HERE", other_root):
            self.assertEqual(self.request("GET", "/midi_audio/linked.wav")["status"], 404)
            result = self.request("POST", "/midi_audio?name=test.wav", b"test")
            self.assertEqual(result["status"], 500)

    def test_cross_origin_upload_rejected(self):
        result = self.request("POST", "/midi_audio?name=test.wav", b"test",
                              {"Origin": "https://unrelated.example"})
        self.assertEqual(result["status"], 403)

    def test_javascript_served_from_repo(self):
        with open(os.path.join(self.root, "midi_vocal.js"), "w") as handle:
            handle.write("/* fixture */")
        result = self.request("GET", "/midi_vocal.js")
        self.assertEqual(result["status"], 200)
        self.assertEqual(result["content_type"], "text/javascript; charset=utf-8")


if __name__ == "__main__":
    unittest.main()
