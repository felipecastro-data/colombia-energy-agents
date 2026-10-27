#!/bin/sh
# Create (first run) or update the Google Apps Script web app with clasp.
#
#   sh apps_script/deploy.sh
#
# The same code is deployed twice (see Web.js):
#   dashboard: access = only you (Google login), serves the dashboard
#   mac-api:   access = anyone, token-protected, used by scripts/web_bridge.py
# Deployment ids and URLs are saved to data/web_app.json.

set -eu
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/node/bin:$PATH"
CLASP="npx -y @google/clasp@3.4.1"
STATE=data/web_app.json
MANIFEST=apps_script/appsscript.json

if [ ! -f .clasp.json ]; then
  $CLASP create-script --type sheets --title "Colombia Energy Dashboard" --rootDir apps_script
fi

set_access() {
  python3 -I - "$MANIFEST" "$1" <<'EOF'
import json, sys
path, access = sys.argv[1], sys.argv[2]
m = json.load(open(path))
m["webapp"]["access"] = access
open(path, "w").write(json.dumps(m, indent=2) + "\n")
EOF
}

state_get() { python3 -I -c "import json,sys; print(json.load(open('$STATE')).get('$1',{}).get('id',''))" 2>/dev/null || true; }

deploy() {  # name access
  set_access "$2"
  $CLASP push --force >/dev/null
  id="$(state_get "$1")"
  if [ -n "$id" ]; then
    $CLASP update-deployment "$id" --description "$1" >/dev/null
  else
    id="$($CLASP create-deployment --description "$1" | grep -oE 'AKfy[A-Za-z0-9_-]+' | head -1)"
    [ -n "$id" ] || { echo "could not read the new deployment id" >&2; exit 1; }
  fi
  python3 -I - "$STATE" "$1" "$id" <<'EOF'
import json, os, sys
path, name, dep = sys.argv[1:]
state = json.load(open(path)) if os.path.exists(path) else {}
state[name] = {"id": dep, "url": f"https://script.google.com/macros/s/{dep}/exec"}
clasp = json.load(open(".clasp.json"))
state["script_id"] = clasp.get("scriptId")
state["sheet_id"] = clasp.get("parentId", state.get("sheet_id"))
os.makedirs(os.path.dirname(path), exist_ok=True)
open(path, "w").write(json.dumps(state, indent=2) + "\n")
EOF
  echo "$1: https://script.google.com/macros/s/$id/exec"
}

trap 'set_access MYSELF' EXIT   # the repo copy of the manifest always stays private
deploy dashboard MYSELF
deploy mac-api ANYONE_ANONYMOUS
set_access MYSELF
$CLASP push --force >/dev/null
