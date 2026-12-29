"""Local audio workspace. Run python3 workspace_server.py from any directory."""
import argparse
import hashlib
import json
import mimetypes
import os
import re
import shutil
import tempfile
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

HERE = Path(__file__).resolve().parent
STATIC = {"workspace.html", "workspace.css", "workspace.js", "workspace-midi.js", "workspace-files.js",
          "workspace-projects.js", "workspace-demo.js", "studio-core.js", "studio-capture.js", "capture-worklet.js"}
AUDIO = {".wav", ".mp3", ".m4a", ".flac", ".ogg", ".aac", ".aiff", ".aif", ".opus", ".webm", ".audio", ".mp4"}
SCRIPTS_MAX_FILES = 200
SCRIPTS_MAX_BYTES = 25_000_000
LOCK = threading.Lock()


def child(parent, name):
    if not name or name.startswith(".") or any(c in name for c in "/\\\0"):
        raise ValueError("Invalid filename")
    path = parent / name
    if path.is_symlink():
        raise ValueError("Symlinks are not allowed")
    return path


def manifest(directory):
    path = child(directory, "project.json")
    if path.is_file():
        doc = json.loads(path.read_bytes())
        if doc.get("format") != "simple-daw-workspace" or doc.get("version") != 1:
            raise ValueError("Unknown project format")
        data = doc["project"]
        if any(t.get("kind") not in ("audio", "piano", "drums") for t in data["tracks"]):
            raise ValueError("Unsupported project tracks")
        return path, data["name"], len(data["tracks"]), False
    path = child(directory, "timeline.json")
    data = json.loads(path.read_bytes())
    if not data.get("clips") or not all(set(c) <= {"stem","start","track","gain_db"} and
                                        not c.get("gain_db") for c in data["clips"]):
        raise ValueError("No compatible clips")
    if data.get("track_gains") or data.get("muted_tracks"):
        raise ValueError("Unsupported legacy mix")
    return path, directory.name.replace("-", " ").capitalize(), data["n_tracks"], True


def source(directory, rel):
    parts = rel.split("/")
    if len(parts) == 2 and parts[0] in ("assets", "imported"):
        directory = child(directory, parts[0])
    elif len(parts) != 1:
        raise ValueError("Path not allowed")
    path = child(directory, parts[-1])
    if path.suffix.lower() not in AUDIO:
        raise ValueError("Unsupported audio format")
    return path


def list_scripts(directory):
    root = directory / "scripts"
    if not root.is_dir() or root.is_symlink():
        return []
    items = []
    for dirpath, dirs, files in os.walk(root, followlinks=False):
        base = Path(dirpath)
        dirs[:] = sorted(d for d in dirs if not d.startswith(".") and d != "__pycache__" and not (base / d).is_symlink())
        for name in sorted(files):
            if name.startswith(".") or name.endswith((".pyc", ".pyo")):
                continue
            path = base / name
            if path.is_symlink() or not path.is_file():
                continue
            items.append(path.relative_to(root).as_posix())
    return sorted(items)


def copy_scripts(src_project, dst_project):
    src_root = src_project / "scripts"
    if not src_root.is_dir() or src_root.is_symlink():
        return 0
    rel_files = list_scripts(src_project)
    if len(rel_files) > SCRIPTS_MAX_FILES:
        raise ValueError("Too many files in scripts/")
    total = sum((src_root / rel).stat().st_size for rel in rel_files)
    if total > SCRIPTS_MAX_BYTES:
        raise ValueError("The scripts/ folder exceeds the allowed size")
    dst_root = dst_project / "scripts"
    dst_root.mkdir(exist_ok=True)
    for rel in rel_files:
        src = src_root / rel
        dst = dst_root / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)
    return len(rel_files)


class Handler(BaseHTTPRequestHandler):
    def reply(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        super().end_headers()

    def serve_file(self, path):
        with path.open("rb") as f:
            self.send_response(200)
            self.send_header("Content-Type", mimetypes.guess_type(path.name)[0] or "application/octet-stream")
            self.send_header("Content-Length", str(os.fstat(f.fileno()).st_size))
            self.end_headers()
            shutil.copyfileobj(f, self.wfile)

    def do_GET(self):
        self.dispatch(False)

    def do_PUT(self):
        self.dispatch(True)

    def dispatch(self, writing):
        host = self.headers.get("Host")
        port = self.server.server_port
        if host not in (f"127.0.0.1:{port}", f"localhost:{port}"):
            return self.send_error(403)
        if writing and (self.headers.get("Origin") != "http://" + host or
                        self.headers.get("X-DAW") != "workspace"):
            return self.send_error(403)
        root = self.server.projects
        route = unquote(urlsplit(self.path).path).removeprefix("/")
        try:
            if not writing:
                if not route or route in STATIC:
                    return self.serve_file(HERE / (route or "workspace.html"))
                if route == "api/projects":
                    items = []
                    for d in root.iterdir():
                        if not d.is_dir() or d.is_symlink() or d.name.startswith("."):
                            continue
                        try:
                            path, name, count, legacy = manifest(d)
                            items.append(dict(id=d.name, name=name, count=count, legacy=legacy,
                                              scripts=len(list_scripts(d)), modified=path.stat().st_mtime))
                        except (OSError, KeyError, TypeError, ValueError, AttributeError):
                            continue
                    return self.reply(sorted(items, key=lambda i: (i["legacy"], -i["modified"])))
            parts = route.split("/", 3)
            if len(parts) != 4 or parts[:2] != ["api","projects"]:
                return self.send_error(404)
            directory = child(root, parts[2])
            rel = parts[3]
            if not writing:
                if rel == "status":
                    p = child(directory, "project.json")
                    raw = p.read_bytes()
                    return self.reply({
                        "revision": hashlib.sha256(raw).hexdigest(),
                        "modified": p.stat().st_mtime,
                        "scripts": list_scripts(directory),
                    })
                if rel in ("project.json","timeline.json"):
                    return self.serve_file(child(directory, rel))
                return self.serve_file(source(directory, rel))
            size = int(self.headers.get("Content-Length", "-1"))
            if not 0 < size <= (4_000_000 if rel == "project.json" else 512_000_000):
                return self.reply("Unsupported file size", 413)
            body = self.rfile.read(size)
            if len(body) != size:
                return self.reply("Incomplete upload", 400)
            with LOCK:
                token = self.headers.get("X-Staging")
                if token:
                    if not re.fullmatch(r"[a-f0-9-]{36}",token) or directory.exists():
                        return self.reply("That folder already exists. Choose another name.",409)
                    target = directory
                    directory = child(root, "pending-" + token)
                    directory.mkdir(exist_ok=True)
                path = child(directory, "project.json")
                if rel == "project.json":
                    doc = json.loads(body)
                    if doc.get("format") != "simple-daw-workspace" or doc.get("version") != 1:
                        raise ValueError("Invalid format")
                    tracks = doc["project"]["tracks"]
                    if not isinstance(tracks, list) or any(t.get("kind") not in ("audio", "piano", "drums") for t in tracks):
                        raise ValueError("Unsupported track kind")
                    digest = hashlib.sha256(path.read_bytes()).hexdigest() if path.exists() else "new"
                    if self.headers.get("X-Revision") != digest:
                        return self.reply("Project changed in another window. Use Save As.", 409)
                    if digest == "new" and directory.exists() and not token:
                        return self.reply("That folder already exists. Choose another name.", 409)
                    for item in doc["assets"]:
                        if source(directory, item["path"]).stat().st_size != item["size"]:
                            raise ValueError("Incomplete audio")
                    directory.mkdir(exist_ok=True)
                    with tempfile.NamedTemporaryFile(dir=directory, delete=False) as f:
                        f.write(body)
                    os.replace(f.name, path)
                    if token:
                        copy_from = self.headers.get("X-Copy-Scripts-From")
                        if copy_from:
                            src_dir = child(root, unquote(copy_from))
                            if src_dir.is_dir():
                                copy_scripts(src_dir, directory)
                        (directory / "scripts").mkdir(exist_ok=True)
                        if target.exists():
                            return self.reply("Folder already exists.",409)
                        directory.rename(target)
                    return self.reply(True)
                if (not token and not path.is_file()) or not re.fullmatch(r"assets/[a-f0-9-]{36}\.[A-Za-z0-9]{1,8}", rel):
                    return self.send_error(404)
                dest = source(directory, rel)
                dest.parent.mkdir(exist_ok=True)
                with dest.open("xb") as f:
                    f.write(body)
                return self.reply(True)
        except FileNotFoundError:
            return self.reply("Project file not found.", 404)
        except (BrokenPipeError, ConnectionResetError):
            return
        except (OSError, ValueError, TypeError, KeyError, AttributeError):
            return self.reply("Could not read or save the project file.", 400)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--open", action="store_true", help="Open the catalog in the default browser")
    parser.add_argument("--port", type=int, default=8096)
    parser.add_argument("--projects", type=Path, default=HERE / "projects")
    args = parser.parse_args()
    args.projects.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    server.projects = args.projects.resolve()
    print(f"Simple DAW http://127.0.0.1:{server.server_port}/", flush=True)
    if args.open:
        webbrowser.open(f"http://127.0.0.1:{server.server_port}/")
    server.serve_forever()
