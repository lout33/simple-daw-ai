"""Optional melody assets are served only from explicit local paths."""
import functools
import http.server
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.request import Request, urlopen
from urllib.error import HTTPError
import serve


class MelodyServerTests(unittest.TestCase):
    def test_asset_routes_get_head_and_missing_install(self):
        root = Path(tempfile.mkdtemp(prefix="simple-daw-melody-server-"))
        media = root / "vendor" / "melody"
        (media / "model").mkdir(parents=True)
        (media / "worker.js").write_text("// fixture")
        (media / "tfjs-backend-wasm.wasm").write_bytes(b"fixture")
        (root / "private.txt").write_text("not a public model")
        (root / "studio-capture.js").write_text("// recorder")
        handler = functools.partial(serve.H, directory=str(root / "model"))
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        try:
            with patch.object(serve, "HERE", str(root)):
                thread.start()
                base = f"http://127.0.0.1:{server.server_port}"
                with urlopen(Request(base + "/vendor/melody/worker.js", method="HEAD")) as r:
                    self.assertEqual(r.status, 200)
                    self.assertEqual(r.read(), b"")
                    self.assertEqual(int(r.headers["Content-Length"]), 10)
                with urlopen(base + "/vendor/melody/tfjs-backend-wasm.wasm") as r:
                    self.assertEqual(r.headers["Content-Type"], "application/wasm")
                    self.assertEqual(r.read(), b"fixture")
                with urlopen(base + "/studio-capture.js") as r:
                    self.assertEqual(r.read(), b"// recorder")
                for path in ["model/model.json", "../../private.txt", "%2e%2e/private.txt", "LICENSE"]:
                    with self.assertRaises(HTTPError) as error:
                        urlopen(base + "/vendor/melody/" + path)
                    self.assertEqual(error.exception.code, 404)
                    error.exception.close()
        finally:
            server.shutdown(); thread.join(timeout=5); server.server_close()
