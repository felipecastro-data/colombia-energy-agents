#!/bin/sh
# Forwards a Claude Code hook payload (JSON on stdin) to the local event server.
# Never slows down or breaks Claude Code: 1s timeout, all errors ignored, exit 0.
curl -s -m 1 -X POST -H 'Content-Type: application/json' --data-binary @- \
  "${AGENT_EVENTS_URL:-http://127.0.0.1:4000/events}" >/dev/null 2>&1
exit 0
