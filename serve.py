"""Tiny server for the timeline editor and MIDI JSON projects.

Run: python3 serve.py [project_folder]  ->  http://127.0.0.1:8094/
(default folder: projects/untitled)
"""
import argparse
import http.server
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import uuid
import shared_sessions
from new import create_project
from datetime import datetime, timezone
from urllib.parse import parse_qs, unquote, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
MIDI_DIR = os.path.join(HERE, "midi_projects")
SESSION_FILE = os.path.join(HERE, "session.json")
COMMANDS_FILE = os.path.join(HERE, "agent_commands.jsonl")
MIDI_NAME_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}\.json$")
MAX_MIDI_BYTES = 2_000_000
MAX_AUDIO_BYTES = 80_000_000
MAX_SESSION_BYTES = 4_000_000
MAX_COMMAND_BYTES = 64_000
MAX_COMMANDS_KEPT = 500
MAX_EXPORT_WAV_BYTES = 112_000_000  # ten minutes of 44.1 kHz stereo 16-bit PCM plus header
EXPORT_TIMEOUT_SECONDS = 120
COMMAND_OPS = {"setTempo", "setMaster", "rename", "setLoop", "addTrack",
               "addRegion", "addNote", "setPattern", "moveClip", "resizeClip",
               "trimClip", "setGain", "setColor", "mute", "solo", "removeClip", "removeTrack",
               "duplicateClip", "select", "seek", "play", "stop", "zoom"}
AUDIO_TYPES = {
    ".wav": "audio/wav", ".mp3": "audio/mpeg", ".m4a": "audio/mp4",
    ".aif": "audio/aiff", ".aiff": "audio/aiff", ".ogg": "audio/ogg", ".flac": "audio/flac",
}
AUDIO_FILE_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,180}$")
MELODY_ASSETS = {
    "worker.js": "text/javascript; charset=utf-8",
    "model/model.json": "application/json",
    "model/group1-shard1of1.bin": "application/octet-stream",
    "tfjs-backend-wasm.wasm": "application/wasm",
    "tfjs-backend-wasm-simd.wasm": "application/wasm",
    "tfjs-backend-wasm-threaded-simd.wasm": "application/wasm",
    "LICENSES.txt": "text/plain; charset=utf-8",
}


def find_ffmpeg():
    return os.environ.get("SIMPLE_DAW_FFMPEG") or shutil.which("ffmpeg")


def wav_to_mp3(ffmpeg, wav, title=""):
    """Encode a WAV held in memory to 128 kbps MP3. Nothing touches disk or the network."""
    command = [ffmpeg, "-hide_banner", "-loglevel", "error", "-f", "wav", "-i", "pipe:0", "-vn",
               "-codec:a", "libmp3lame", "-b:a", "128k", "-id3v2_version", "3"]
    if title:
        command += ["-metadata", "title=" + title]
    done = subprocess.run(command + ["-f", "mp3", "pipe:1"], input=wav,
                          capture_output=True, timeout=EXPORT_TIMEOUT_SECONDS)
    return done.stdout if done.returncode == 0 else b""


def audio_directory(create=False):
    root = os.path.join(HERE, "midi_audio")
    if create:
        os.makedirs(root, exist_ok=True)
    return os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)


def utc_now():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def midi_rel(name):
    base = os.path.basename(name or "")
    if not MIDI_NAME_RE.match(base):
        return None
    path = os.path.realpath(os.path.join(MIDI_DIR, base))
    root = os.path.realpath(MIDI_DIR)
    if os.path.dirname(path) != root:
        return None
    return path


def slug_midi_name(name):
    name = os.path.basename((name or "").strip())
    if name.lower().endswith(".json"):
        name = name[:-5]
    slug = re.sub(r"[^a-zA-Z0-9._-]+", "-", name).strip("-._")
    return (slug[:48] if slug else "") + (".json" if slug else "")


def next_sketch_name():
    os.makedirs(MIDI_DIR, exist_ok=True)
    existing = {name.lower() for name in os.listdir(MIDI_DIR) if name.endswith(".json")}
    n = 1
    while True:
        candidate = f"sketch-{n:02d}.json"
        if candidate.lower() not in existing:
            return candidate
        n += 1


def blank_midi(name, tempo=120, bars=8):
    label = name[:-5] if name.endswith(".json") else name
    return {
        "schema_version": 1,
        "kind": "midi",
        "name": label,
        "tempo_bpm": tempo,
        "time_signature": [4, 4],
        "bars": bars,
        "notes": [],
        "saved_at": utc_now(),
    }


def list_midi_files():
    os.makedirs(MIDI_DIR, exist_ok=True)
    files = []
    for name in sorted(os.listdir(MIDI_DIR)):
        path = midi_rel(name)
        if not path or not os.path.isfile(path):
            continue
        entry = {
            "name": name[:-5],
            "path": f"midi_projects/{name}",
            "modified": datetime.fromtimestamp(os.path.getmtime(path), tz=timezone.utc)
            .replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        }
        try:
            with open(path, encoding="utf-8") as handle:
                payload = json.load(handle)
            entry["tempo_bpm"] = payload.get("tempo_bpm")
            entry["bars"] = payload.get("bars")
            notes = payload.get("notes")
            entry["notes"] = len(notes) if isinstance(notes, list) else 0
            if payload.get("name"):
                entry["title"] = payload["name"]
        except (OSError, json.JSONDecodeError, TypeError):
            entry["notes"] = 0
        files.append(entry)
    return files


class H(http.server.SimpleHTTPRequestHandler):
    def _melody_asset(self, head=False):
        path = urlparse(self.path).path
        if not path.startswith("/vendor/melody/"):
            return False
        name = path[len("/vendor/melody/"):]
        ctype = MELODY_ASSETS.get(name)
        full = os.path.join(HERE, "vendor", "melody", name) if ctype else None
        if not full or not os.path.isfile(full):
            self.send_error(404)
            return True
        with open(full, "rb") as handle:
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(os.fstat(handle.fileno()).st_size))
            self.end_headers()
            if not head:
                self.wfile.write(handle.read())
        return True

    def do_HEAD(self):
        if not self._melody_asset(head=True):
            super().do_HEAD()

    def _send_bytes(self, code, body, content_type):
        data = body if isinstance(body, bytes) else body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _send_json(self, code, payload):
        self._send_bytes(code, json.dumps(payload, indent=2) + "\n", "application/json; charset=utf-8")

    def _read_body(self, limit=MAX_MIDI_BYTES):
        try:
            length = int(self.headers.get("Content-Length") or "0")
        except ValueError:
            return None
        if length <= 0 or length > limit:
            return None
        body = self.rfile.read(length)
        return body if len(body) == length else None

    def _commands_since(self, since):
        try:
            with open(COMMANDS_FILE, encoding="utf-8") as handle:
                rows = [json.loads(line) for line in handle if line.strip()]
        except (OSError, json.JSONDecodeError):
            rows = []
        newer = [r for r in rows if isinstance(r.get("seq"), int) and r["seq"] > since]
        return {"commands": newer, "latest": rows[-1]["seq"] if rows else 0}

    def do_GET(self):
        if shared_sessions.handle(self):
            return
        if self._melody_asset():
            return
        path = urlparse(self.path).path.lstrip("/")
        if path == "api/session":
            if not os.path.isfile(SESSION_FILE):
                self.send_error(404)
                return
            with open(SESSION_FILE, "rb") as handle:
                self._send_bytes(200, handle.read(), "application/json; charset=utf-8")
            return
        if path == "api/commands":
            try:
                since = int(parse_qs(urlparse(self.path).query).get("since", ["0"])[0])
            except ValueError:
                since = 0
            self._send_json(200, self._commands_since(max(0, since)))
            return
        if path == "api/ops":
            self._send_json(200, {"ops": sorted(COMMAND_OPS),
                                  "docs": "docs/AGENT-API.md"})
            return
        if path == "midi_audio" or path.startswith("midi_audio/"):
            name = unquote(path[len("midi_audio/"):])
            extension = os.path.splitext(name)[1].lower()
            if not AUDIO_FILE_RE.fullmatch(name) or extension not in AUDIO_TYPES:
                self.send_error(404)
                return
            try:
                root_fd = audio_directory()
                try:
                    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=root_fd)
                    with os.fdopen(fd, "rb") as handle:
                        if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
                            self.send_error(404)
                            return
                        self._send_bytes(200, handle.read(), AUDIO_TYPES[extension])
                finally:
                    os.close(root_fd)
            except OSError:
                self.send_error(404)
            return
        if path in ("midi_projects.json", "midi_projects"):
            self._send_json(200, {"files": list_midi_files()})
            return
        midi = midi_rel(path[len("midi_projects/"):] if path.startswith("midi_projects/") else "")
        if path.startswith("midi_projects/") and midi and os.path.isfile(midi):
            with open(midi, "rb") as handle:
                self._send_bytes(200, handle.read(), "application/json; charset=utf-8")
            return
        repo_asset = {
            "workspace.html": ("workspace.html", "text/html; charset=utf-8"),
            "workspace.css": ("workspace.css", "text/css; charset=utf-8"),
            "workspace-files.js": ("workspace-files.js", "text/javascript; charset=utf-8"),
            "workspace.js": ("workspace.js", "text/javascript; charset=utf-8"),
            "": ("studio.html", "text/html; charset=utf-8"),
            "studio.html": ("studio.html", "text/html; charset=utf-8"),
            "studio.js": ("studio.js", "text/javascript; charset=utf-8"),
            "studio-core.js": ("studio-core.js", "text/javascript; charset=utf-8"),
            "studio-melody.js": ("studio-melody.js", "text/javascript; charset=utf-8"),
            "studio-capture.js": ("studio-capture.js", "text/javascript; charset=utf-8"),
            "capture-worklet.js": ("capture-worklet.js", "text/javascript; charset=utf-8"),
            "studio.css": ("studio.css", "text/css; charset=utf-8"),
            "editor.html": ("editor.html", "text/html; charset=utf-8"),
            "midi_editor.html": ("midi_editor.html", "text/html; charset=utf-8"),
            "midi_vocal.js": ("midi_vocal.js", "text/javascript; charset=utf-8"),
        }.get(path)
        if repo_asset:
            repo_file, ctype = repo_asset
            full = os.path.join(HERE, repo_file)
            if os.path.isfile(full):
                with open(full, "rb") as handle:
                    self._send_bytes(200, handle.read(), ctype)
                return
        super().do_GET()

    def do_PUT(self):
        path = urlparse(self.path).path.lstrip("/")
        if path == "api/session":
            body = self._read_body(limit=MAX_SESSION_BYTES)
            if body is None:
                self.send_error(400)
                return
            try:
                payload = json.loads(body.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self.send_error(400)
                return
            project = (payload or {}).get("project")
            if not isinstance(project, dict) or project.get("kind") != "simple-daw":
                self._send_json(400, {"error": "Expected a Simple DAW session payload"})
                return
            payload["server_saved_at"] = utc_now()
            tmp = SESSION_FILE + ".tmp"
            with open(tmp, "w", encoding="utf-8") as handle:
                json.dump(payload, handle)
            os.replace(tmp, SESSION_FILE)
            self._send_json(200, {"saved": True})
            return
        midi = midi_rel(path[len("midi_projects/"):] if path.startswith("midi_projects/") else "")
        targets = {
            "timeline.json": os.path.join(os.getcwd(), "timeline.json"),
            "midi.json": os.path.join(os.getcwd(), "midi.json"),
        }
        target = midi if path.startswith("midi_projects/") else targets.get(path)
        if path.startswith("midi_projects/") and not midi:
            self.send_error(400)
            return
        if not target:
            self.send_error(403)
            return
        body = self._read_body()
        if body is None:
            self.send_error(400)
            return
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, "wb") as handle:
            handle.write(body)
        self.send_response(200)
        self.end_headers()

    def _export_mp3(self, u):
        origin = self.headers.get("Origin")
        if origin and urlparse(origin).netloc != self.headers.get("Host"):
            self._send_json(403, {"error": "Cross-origin exports are not allowed"})
            return
        ffmpeg = find_ffmpeg()
        if not ffmpeg:
            self._send_json(503, {"error": "MP3 export needs ffmpeg on the computer running serve.py (macOS: brew install ffmpeg)."})
            return
        body = self._read_body(limit=MAX_EXPORT_WAV_BYTES)
        if body is None or body[:4] != b"RIFF" or body[8:12] != b"WAVE":
            self._send_json(400, {"error": "Send one rendered WAV file to encode."})
            return
        title = re.sub(r"[\x00-\x1f\x7f]", "", parse_qs(u.query).get("title", [""])[0])[:120]
        try:
            mp3 = wav_to_mp3(ffmpeg, body, title)
        except (OSError, subprocess.SubprocessError):
            mp3 = b""
        if not mp3:
            self._send_json(500, {"error": "ffmpeg could not encode this mix. The WAV export is unaffected."})
            return
        self._send_bytes(200, mp3, "audio/mpeg")

    def do_POST(self):
        if shared_sessions.handle(self):
            return
        u = urlparse(self.path)
        path = u.path.lstrip("/")
        if path == "api/command":
            body = self._read_body(limit=MAX_COMMAND_BYTES)
            if body is None:
                self.send_error(400)
                return
            try:
                cmd = json.loads(body.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self.send_error(400)
                return
            if (not isinstance(cmd, dict) or cmd.get("op") not in COMMAND_OPS
                    or not isinstance(cmd.get("args", {}), dict)):
                self._send_json(400, {"error": "Command needs a known op and an args object",
                                      "ops": sorted(COMMAND_OPS)})
                return
            entry = {"op": cmd["op"], "args": cmd.get("args", {}), "at": utc_now()}
            existing = self._commands_since(0)
            entry["seq"] = existing["latest"] + 1
            rows = existing["commands"] + [entry]
            with open(COMMANDS_FILE, "w", encoding="utf-8") as handle:
                for row in rows[-MAX_COMMANDS_KEPT:]:
                    handle.write(json.dumps(row) + "\n")
            self._send_json(201, {"queued": entry})
            return
        if path == "api/export/mp3":
            self._export_mp3(u)
            return
        if path == "midi_audio":
            origin = self.headers.get("Origin")
            if origin and urlparse(origin).netloc != self.headers.get("Host"):
                self._send_json(403, {"error": "Cross-origin uploads are not allowed"})
                return
            name = parse_qs(u.query).get("name", [""])[0]
            extension = os.path.splitext(name)[1].lower()
            if (not name or len(name) > 180 or "/" in name or "\\" in name
                    or any(ord(c) < 32 for c in name) or extension not in AUDIO_TYPES):
                self._send_json(400, {"error": "Choose a supported audio filename"})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                length = 0
            if length <= 0 or length > MAX_AUDIO_BYTES:
                self._send_json(413 if length > MAX_AUDIO_BYTES else 400,
                                {"error": "Audio must be between 1 byte and 80 MB"})
                return
            body = self.rfile.read(length)
            if len(body) != length:
                self._send_json(400, {"error": "Incomplete upload"})
                return
            safe_name = uuid.uuid4().hex + extension
            try:
                root_fd = audio_directory(create=True)
                try:
                    fd = os.open(safe_name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                                 0o600, dir_fd=root_fd)
                    with os.fdopen(fd, "wb") as handle:
                        handle.write(body)
                finally:
                    os.close(root_fd)
            except OSError:
                self._send_json(500, {"error": "Could not store audio safely; existing takes are unchanged"})
                return
            self._send_json(201, {"path": "midi_audio/" + safe_name, "name": name})
            return
        if path in ("midi_projects.json", "midi_projects"):
            raw = self._read_body() or b"{}"
            try:
                payload = json.loads(raw.decode("utf-8") or "{}")
            except json.JSONDecodeError:
                self.send_error(400)
                return
            requested = slug_midi_name((payload or {}).get("name") or "")
            os.makedirs(MIDI_DIR, exist_ok=True)
            if requested:
                dest = midi_rel(requested)
                if dest and os.path.exists(dest):
                    self._send_json(409, {"error": "exists", "path": f"midi_projects/{requested}"})
                    return
                filename = requested
            else:
                filename = next_sketch_name()
            dest = midi_rel(filename)
            with open(dest, "w", encoding="utf-8") as handle:
                json.dump(blank_midi(filename), handle, indent=2)
                handle.write("\n")
            self._send_json(201, {"path": f"midi_projects/{filename}", "name": filename[:-5]})
            return
        if u.path != "/upload":
            self.send_error(403)
            return
        name = unquote(parse_qs(u.query).get("name", [""])[0])
        name = os.path.basename(name)
        if not name.lower().endswith((".wav", ".aif", ".aiff", ".mp3", ".m4a",
                                      ".mp4", ".mov", ".webm", ".png", ".jpg", ".jpeg", ".gif")):
            self.send_error(400)
            return
        os.makedirs("imported", exist_ok=True)
        body = self._read_body(limit=80_000_000)
        if body is None:
            self.send_error(400)
            return
        name = uuid.uuid4().hex + os.path.splitext(name)[1].lower()
        with open(os.path.join("imported", name), "xb") as handle:
            handle.write(body)
        self.send_response(200)
        self.end_headers()
        self.wfile.write(("imported/" + name).encode())

    def do_DELETE(self):
        path = urlparse(self.path).path.lstrip("/")
        if not path.startswith("midi_projects/"):
            self.send_error(403)
            return
        midi = midi_rel(path[len("midi_projects/"):])
        if not midi or not os.path.isfile(midi):
            self.send_error(404)
            return
        os.remove(midi)
        self._send_json(200, {"deleted": path})

    def log_message(self, *a):
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", nargs="?", default="projects/untitled")
    parser.add_argument("--port", type=int, default=int(os.environ.get("SIMPLE_DAW_PORT", "8094")))
    args = parser.parse_args()
    folder = os.path.join(HERE, args.folder)
    if not os.path.exists(os.path.join(folder, "timeline.json")):
        create_project(folder)
    os.chdir(folder)
    os.makedirs(MIDI_DIR, exist_ok=True)
    print(f"studio: http://127.0.0.1:{args.port}/")
    print(f"legacy audio: http://127.0.0.1:{args.port}/editor.html")
    print(f"midi:   http://127.0.0.1:{args.port}/midi_editor.html")
    http.server.ThreadingHTTPServer(("127.0.0.1", args.port), H).serve_forever()


if __name__ == "__main__":
    main()
