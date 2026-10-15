"""Record a real agent session once, then replay it as often as you like.

Replays let you build and test the dashboard without spending plan usage.

    python server/replay.py sessions                         # list recorded sessions
    python server/replay.py record <session_id> -o fixtures/my-run.jsonl
    python server/replay.py play fixtures/my-run.jsonl --speed 5
"""

import argparse
import json
import sys
import time
import urllib.request
from datetime import datetime

SERVER = "http://127.0.0.1:4000"


def get(path):
    with urllib.request.urlopen(f"{SERVER}{path}", timeout=10) as resp:
        return resp.read()


def post(payload):
    req = urllib.request.Request(f"{SERVER}/events", data=json.dumps(payload).encode(),
                                 headers={"Content-Type": "application/json"}, method="POST")
    urllib.request.urlopen(req, timeout=10).read()


def cmd_sessions(_args):
    for s in json.loads(get("/sessions")):
        started = datetime.fromtimestamp(s["started_at"]).strftime("%Y-%m-%d %H:%M")
        print(f"{s['session_id']}  {started}  {s['events']:>5} events  {s['subagents']} subagents")


def cmd_record(args):
    body = get(f"/events?session={args.session}&limit=100000&format=jsonl")
    if not body:
        sys.exit(f"no events for session {args.session}")
    with open(args.out, "wb") as f:
        f.write(body)
    print(f"wrote {body.count(b'\n')} events to {args.out}")


def cmd_play(args):
    with open(args.file) as f:
        rows = [json.loads(line) for line in f if line.strip()]
    if not rows:
        sys.exit("empty recording")
    session = args.session or f"replay-{datetime.now():%H%M%S}"
    print(f"replaying {len(rows)} events as session {session} at {args.speed}x")
    prev = rows[0]["received_at"]
    for row in rows:
        gap = (row["received_at"] - prev) / args.speed
        time.sleep(min(gap, args.max_gap))
        prev = row["received_at"]
        post({**row["payload"], "session_id": session})
    print("done")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("sessions").set_defaults(fn=cmd_sessions)
    r = sub.add_parser("record")
    r.add_argument("session")
    r.add_argument("-o", "--out", required=True)
    r.set_defaults(fn=cmd_record)
    pl = sub.add_parser("play")
    pl.add_argument("file")
    pl.add_argument("--speed", type=float, default=1.0, help="2 = twice as fast")
    pl.add_argument("--max-gap", type=float, default=3.0, help="cap any pause, in seconds")
    pl.add_argument("--session", help="session id to replay under (default: replay-HHMMSS)")
    pl.set_defaults(fn=cmd_play)
    args = p.parse_args()
    args.fn(args)


if __name__ == "__main__":
    main()
