#!/bin/sh
# Daily XM data refresh, run by launchd (see scripts/install_refresh_schedule.sh).
#
# launchd calls this at login, at 10:00, and every 30 minutes. It does the work
# at most once a day, and not before 10:00, so the effect is: "every day at
# 10:00, or as soon as the Mac is on/awake if it was off or asleep at 10:00".
# A failed run (e.g. no network yet right after login) is retried on the next tick.
# No AI involved: this only runs the Python fetch script.

set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STAMP="$ROOT/data/.last_refresh"
LOG_DIR="$ROOT/data/logs"
RUN_AFTER_HOUR=10

today="$(date +%Y-%m-%d)"
[ -f "$STAMP" ] && [ "$(cat "$STAMP")" = "$today" ] && exit 0   # already done today
[ "$(date +%H)" -lt "$RUN_AFTER_HOUR" ] && [ "${FORCE:-0}" != "1" ] && exit 0  # too early

mkdir -p "$LOG_DIR"
log="$LOG_DIR/refresh-$today.log"
echo "== $(date '+%Y-%m-%d %H:%M:%S') refresh start" >> "$log"
if "$ROOT/.venv/bin/python" "$ROOT/scripts/xm_fetch.py" --preset core --catch-up --days 30 >> "$log" 2>&1; then
  echo "$today" > "$STAMP"
  echo "== $(date '+%H:%M:%S') ok" >> "$log"
  # Keep the last 30 daily logs.
  ls -1t "$LOG_DIR"/refresh-*.log 2>/dev/null | tail -n +31 | while read -r old; do rm -f "$old"; done
else
  echo "== $(date '+%H:%M:%S') failed (will retry on the next tick)" >> "$log"
  exit 1
fi
