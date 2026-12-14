"""Atomic local session storage. Complete portable payloads, optimistic revisions."""
from contextlib import closing
import base64
import json
import os
from pathlib import Path
import sqlite3
import uuid

MAX_BUNDLE = 115_000_000


def connect():
    root = Path(os.environ.get('SIMPLE_DAW_DATA_DIR', Path.home() / '.local/share/simple-daw'))
    root.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(root / 'sessions.sqlite3', timeout=15)
    db.execute('CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, name TEXT NOT NULL, body TEXT NOT NULL, updated TEXT NOT NULL)')
    return db


def validate(bundle):
    if not isinstance(bundle, dict) or not isinstance(bundle.get('project'), dict) or not isinstance(bundle.get('assets'), list):
        raise ValueError('Expected project and embedded assets')
    project = bundle['project']
    if project.get('kind') != 'simple-daw' or project.get('version') != 1:
        raise ValueError('Expected Simple DAW v1')
    if not isinstance(project.get('tracks'), list) or len(project['tracks']) > 32:
        raise ValueError('Invalid tracks')
    media = {}
    total = 0
    for asset in bundle['assets']:
        if not isinstance(asset, dict) or not isinstance(asset.get('id'), str) or asset['id'] in media:
            raise ValueError('Invalid or duplicate audio ID')
        data = base64.b64decode(asset['data'], validate=True)
        if not data:
            raise ValueError('Empty audio')
        total += len(data)
        media[asset['id']] = True
    if total > 80_000_000 or len(media) > 128:
        raise ValueError('Audio exceeds limit')
    for track in project['tracks']:
        if not isinstance(track, dict) or not isinstance(track.get('clips'), list):
            raise ValueError('Invalid track')
        if track.get('kind') == 'audio':
            for clip in track['clips']:
                if not isinstance(clip, dict):
                    raise ValueError('Invalid clip')
                if clip.get('assetId') not in media:
                    raise ValueError('Missing embedded audio')
    return str(project.get('name', 'Untitled session'))[:120]


def handle(handler):
    from urllib.parse import urlparse
    path = urlparse(handler.path).path
    if path != '/api/sessions' and not path.startswith('/api/sessions/'):
        return False
    # No cross-origin writes, including form submissions or DNS-rebound hosts.
    host = handler.headers.get('Host', '')
    origin = handler.headers.get('Origin')
    if host.split(':')[0] not in ('127.0.0.1', 'localhost') or (origin and origin != 'http://' + host):
        handler._send_json(403, {'error': 'Local same-origin access required'})
        return True
    ident = path.removeprefix('/api/sessions/').strip('/') if path != '/api/sessions' else None
    try:
        with closing(connect()) as db:
            if handler.command == 'GET':
                if ident:
                    row = db.execute('SELECT revision, body FROM sessions WHERE id=?', (ident,)).fetchone()
                    if not row:
                        handler._send_json(404, {'error': 'Session not found'})
                    else:
                        handler._send_json(200, {'id': ident, 'revision': row[0], 'bundle': json.loads(row[1])})
                else:
                    rows = db.execute('SELECT id, revision, name, updated FROM sessions ORDER BY updated DESC, id').fetchall()
                    handler._send_json(200, {'storage': 'simple-daw-sqlite-v1', 'sessions': [dict(zip(('id','revision','name','updated'), row)) for row in rows]})
            elif handler.command == 'POST' and not ident:
                if handler.headers.get('Content-Type', '').split(';')[0] != 'application/json':
                    raise ValueError('JSON required')
                body = handler._read_body(MAX_BUNDLE)
                if body is None:
                    raise ValueError('Missing or oversized session')
                payload = json.loads(body)
                bundle = payload['bundle']
                name = validate(bundle)
                ident = payload.get('id') or str(uuid.uuid4())
                revision = payload.get('revision', 0)
                if not isinstance(ident, str) or len(ident) > 100 or type(revision) is not int or revision < 0:
                    raise ValueError('Invalid session revision')
                db.execute('BEGIN IMMEDIATE')
                row = db.execute('SELECT revision FROM sessions WHERE id=?', (ident,)).fetchone()
                if (row[0] if row else 0) != revision:
                    handler._send_json(409, {'error': 'A newer save exists. Save a separate copy or reopen the server version.'})
                    return True
                revision += 1
                db.execute("INSERT OR REPLACE INTO sessions VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))", (ident, revision, name, json.dumps(bundle, separators=(',', ':'))))
                db.commit()  # Acknowledge only after the durable transaction.
                handler._send_json(200, {'id': ident, 'revision': revision})
            else:
                handler._send_json(405, {'error': 'Method not supported'})
    except (ValueError, KeyError, TypeError) as error:
        handler._send_json(400, {'error': str(error)})
    except (OSError, sqlite3.Error):
        handler._send_json(503, {'error': 'Local storage unavailable. Keep this tab open and download a session file.'})
    return True
