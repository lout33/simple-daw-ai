# Local session storage

Use `python3 serve.py` and open its loopback URL. **Save session** writes the
whole arrangement and embedded audio to SQLite on this computer. Another browser
using the server sees the same saved list; a fresh browser opens the latest save.
Edits are not server-autosaved: click Save session before closing or switching.

Default database: `~/.local/share/simple-daw/sessions.sqlite3`. Override the data
directory with `SIMPLE_DAW_DATA_DIR`. Restarting the server preserves saves.
This is a single trusted local workspace, not accounts or cloud collaboration.
The database is outside the checkout by default and SQLite files are gitignored.
Copy the database with the server stopped for an external backup.

Each save carries the revision that browser opened. SQLite checks and updates it
in one transaction. A stale browser receives a conflict; the newer save remains
untouched. **Save a separate copy** appears for that conflict. Alternatively,
reopen the saved version to discard the stale edits. Failed writes stay visible;
the current arrangement remains in memory. A lost network response may leave a
successful server save: refresh the list and reopen it, or save a separate copy.

IndexedDB remains an internal browser recovery cache. Existing drafts are restored
without uploading or overwriting a server session; their first Save session creates
a new server entry. Browser recovery entries are no longer the session list.
Portable `.simpledaw` import still works and creates an independent session when
saved. The former portable download is no longer the primary save UI. Undo remains
local to the open arrangement; opening a session clears its editing history.

A static `python -m http.server` cannot save shared sessions. The page reports this
and directs the user to `serve.py`; it does not claim a browser cache is a shared
save. Existing loaded static pages must be reopened on the supported server to
use the new UI. For an existing draft that matters, use its old Save session file
button before changing origins, then Open that file on the supported server and
Save session. No automatic migration from another browser or origin is possible.

The existing port 8096 static process and live music were not modified during this
implementation. To use that exact origin, stop its static server and start
`python3 serve.py --port 8096`; otherwise use the default 8094 URL. Existing browser
storage is retained on the same origin. Reload only after saving work you need.

## Validation

`test_shared_sessions.cjs` creates its own temporary database, loopback server,
and independent Chromium contexts. It never accepts a live server URL and keeps
the Agent API mirror in its temporary directory. Run with an installed Playwright:

```
PLAYWRIGHT_MODULE=/path/to/playwright node test_shared_sessions.cjs
```

Uses installed Chrome. Covers exact embedded synthetic WAV bytes, session discovery
and reopen, conflicting revisions, separate-copy recovery, browser reload revision
retention, missing-media rejection, cross-origin rejection, and server restart.
These are persistence checks, not human listening approval or real-draft migration.
