"""MP3 export endpoint tests. Encoding tests are skipped when ffmpeg is not installed."""
import io
import json
import math
import struct
import unittest
from unittest.mock import patch

import serve


def tone_wav(seconds=1.0, rate=44100):
    frames = int(seconds * rate)
    data = b"".join(struct.pack("<hh", *(int(12000 * math.sin(2 * math.pi * 440 * i / rate)),) * 2)
                    for i in range(frames))
    return (b"RIFF" + struct.pack("<I", 36 + len(data)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 2, rate, rate * 4, 4, 16)
            + b"data" + struct.pack("<I", len(data)) + data)


class ExportMp3Tests(unittest.TestCase):
    def request(self, body, path="/api/export/mp3?title=Demo", headers=None):
        handler = object.__new__(serve.H)
        handler.path = path
        handler.headers = {"Content-Length": str(len(body)), "Host": "127.0.0.1:8094", **(headers or {})}
        handler.rfile = io.BytesIO(body)
        result = {}
        handler._send_bytes = lambda status, content, kind: result.update(status=status, body=content, type=kind)
        handler.send_error = lambda status, *args: result.update(status=status)
        handler.do_POST()
        return result

    def test_missing_ffmpeg_is_reported_not_crashed(self):
        with patch.object(serve, "find_ffmpeg", return_value=None):
            result = self.request(tone_wav(.1))
        self.assertEqual(result["status"], 503)
        self.assertIn("ffmpeg", json.loads(result["body"])["error"])

    def test_cross_origin_and_bad_bodies_are_rejected(self):
        with patch.object(serve, "find_ffmpeg", return_value="/usr/bin/true"):
            self.assertEqual(self.request(tone_wav(.1), headers={"Origin": "http://evil.example"})["status"], 403)
            self.assertEqual(self.request(b"not a wav file at all")["status"], 400)
            self.assertEqual(self.request(b"", headers={"Content-Length": "0"})["status"], 400)
            self.assertEqual(self.request(b"RIFF", headers={"Content-Length": str(serve.MAX_EXPORT_WAV_BYTES + 1)})["status"], 400)

    def test_failed_encoder_returns_error_and_keeps_server_alive(self):
        with patch.object(serve, "find_ffmpeg", return_value="/usr/bin/false"):
            result = self.request(tone_wav(.1))
        self.assertEqual(result["status"], 500)

    @unittest.skipUnless(serve.find_ffmpeg(), "ffmpeg not installed")
    def test_wav_becomes_small_mp3_with_title(self):
        wav = tone_wav(2.0)
        result = self.request(wav, "/api/export/mp3?title=" + "My%20Song%0A")
        self.assertEqual(result["status"], 200)
        self.assertEqual(result["type"], "audio/mpeg")
        mp3 = result["body"]
        self.assertTrue(mp3.startswith(b"ID3") or mp3[:2] == b"\xff\xfb" or mp3[0] == 0xFF)
        self.assertLess(len(mp3), len(wav) / 6, "128 kbps MP3 should be far smaller than PCM.")
        self.assertIn(b"My Song", mp3[:512])


if __name__ == "__main__":
    unittest.main()
