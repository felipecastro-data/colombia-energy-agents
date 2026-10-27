#!/bin/sh
# Install or remove this project's macOS launchd jobs.
#
#   sh scripts/launchd.sh install refresh     # daily XM data refresh (10:00 or first time on after)
#   sh scripts/launchd.sh install bridge      # web dashboard questions, polled every minute
#   sh scripts/launchd.sh uninstall <job>
#   sh scripts/launchd.sh status
#
# Keep the project outside ~/Documents, ~/Desktop and ~/Downloads: macOS blocks
# background jobs from those folders.

set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DOMAIN="gui/$(id -u)"
ACTION="${1:-}"
JOB="${2:-}"

label() { echo "com.energy-market.$1"; }
plist() { echo "$HOME/Library/LaunchAgents/$(label "$1").plist"; }

job_body() {
  case "$1" in
    refresh) cat <<EOF
  <key>ProgramArguments</key>
  <array><string>/bin/sh</string><string>$ROOT/scripts/refresh_daily.sh</string></array>
  <!-- At login, at 10:00 (run on wake if asleep then), and every 30 min as a catch-up;
       refresh_daily.sh makes sure the refresh happens at most once a day. -->
  <key>RunAtLoad</key><true/>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>10</integer><key>Minute</key><integer>0</integer></dict>
  <key>StartInterval</key><integer>1800</integer>
EOF
    ;;
    bridge) cat <<EOF
  <key>ProgramArguments</key>
  <array><string>$ROOT/.venv/bin/python</string><string>$ROOT/scripts/web_bridge.py</string><string>poll</string></array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>60</integer>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin</string></dict>
EOF
    ;;
    *) echo "unknown job: $1 (refresh | bridge)" >&2; exit 2 ;;
  esac
}

case "$ACTION" in
  install)
    body="$(job_body "$JOB")"
    mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
    launchctl bootout "$DOMAIN/$(label "$JOB")" 2>/dev/null || true
    cat > "$(plist "$JOB")" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$(label "$JOB")</string>
$body
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/energy-market-$JOB.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/energy-market-$JOB.log</string>
</dict>
</plist>
EOF
    plutil -lint "$(plist "$JOB")" >/dev/null
    launchctl bootstrap "$DOMAIN" "$(plist "$JOB")"
    echo "installed $(label "$JOB")"
    ;;
  uninstall)
    job_body "$JOB" >/dev/null
    launchctl bootout "$DOMAIN/$(label "$JOB")" 2>/dev/null || true
    rm -f "$(plist "$JOB")"
    echo "removed $(label "$JOB")"
    ;;
  status)
    for j in refresh bridge; do
      info="$(launchctl print "$DOMAIN/$(label "$j")" 2>/dev/null | grep -E "last exit code" | head -1 | xargs)"
      echo "$j: ${info:-not installed}"
    done
    ;;
  *) sed -n '2,10p' "$0"; exit 2 ;;
esac
