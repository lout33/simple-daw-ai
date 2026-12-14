#!/bin/zsh
set -eu
cd "${0:A:h}"
url=http://127.0.0.1:8096
if curl -fsS --max-time 2 "$url/workspace-projects.js" 2>/dev/null | grep -q 'function setupProjects'; then
  open "$url/"
  exit 0
fi
exec python3 workspace_server.py --open
