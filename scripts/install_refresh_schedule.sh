#!/bin/sh
# Install (or remove) the macOS launchd job that runs scripts/refresh_daily.sh.
#
#   sh scripts/install_refresh_schedule.sh            # install / update
#   sh scripts/install_refresh_schedule.sh uninstall  # remove
#
# Status:  launchctl print gui/$(id -u)/com.energy-market.refresh | grep -E 'state|last exit'
# Run now: FORCE=1 sh scripts/refresh_daily.sh   (or launchctl kickstart, after 10:00)

set -eu
LABEL="com.energy-market.refresh"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"

launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
if [ "${1:-}" = "uninstall" ]; then
  rm -f "$PLIST"
  echo "removed $LABEL"
  exit 0
fi

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/sh</string>
    <string>$ROOT/scripts/refresh_daily.sh</string>
  </array>
  <!-- At login, at 10:00 (run on wake if asleep then), and every 30 min as a catch-up;
       the script itself makes sure the refresh happens at most once a day. -->
  <key>RunAtLoad</key><true/>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>10</integer><key>Minute</key><integer>0</integer></dict>
  <key>StartInterval</key><integer>1800</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/energy-market-refresh.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/energy-market-refresh.log</string>
</dict>
</plist>
EOF
plutil -lint "$PLIST" >/dev/null
launchctl bootstrap "$DOMAIN" "$PLIST"
echo "installed $LABEL -> $PLIST"
