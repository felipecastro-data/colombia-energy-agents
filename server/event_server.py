"""Local event server for Claude Code hook events (standard library only).

Hooks POST their JSON payload here; the server stores it in SQLite and pushes it
live to any dashboard listening on the Server-Sent Events stream.

    python server/event_server.py [--port 4000]

Endpoints:
    POST /events                         store one hook payload
    GET  /events?session=&after=&limit=  stored events (add format=jsonl to export)
    GET  /sessions                       sessions with event counts and time range
    GET  /sessions/<id>/graph            nodes/edges for the canvas
    GET  /stream?session=                live events (Server-Sent Events)
    GET  /health
"""

import argparse
import json
import queue
import sqlite3
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

DB_PATH = Path(__file__).resolve().parent.parent / "data" / "events.sqlite"
MAX_STRING = 4000  # tool outputs can be huge; keep the dashboard DB small
MAIN = "main"      # node id for the orchestrator (the main session)


def truncate(value):
    if isinstance(value, str) and len(value) > MAX_STRING:
        return value[:MAX_STRING] + f"... [{len(value) - MAX_STRING} chars truncated]"
    if isinstance(value, dict):
        return {k: truncate(v) for k, v in value.items()}
    if isinstance(value, list):
        return [truncate(v) for v in value]
    return value


class Store:
    def __init__(self, path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.lock = threading.Lock()
        self.con = sqlite3.connect(path, check_same_thread=False)
        self.con.row_factory = sqlite3.Row
        self.con.executescript("""
            PRAGMA journal_mode = WAL;
            CREATE TABLE IF NOT EXISTS events (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                received_at REAL NOT NULL,
                session_id  TEXT,
                event       TEXT,
                agent_id    TEXT,
                agent_type  TEXT,
                tool_name   TEXT,
                tool_use_id TEXT,
                payload     TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS events_session ON events (session_id, id);
        """)
        self.subscribers = []

    def add(self, payload, received_at=None):
        payload = truncate(payload)
        row = {
            "received_at": received_at or time.time(),
            "session_id": payload.get("session_id"),
            "event": payload.get("hook_event_name"),
            "agent_id": payload.get("agent_id"),
            "agent_type": payload.get("agent_type"),
            "tool_name": payload.get("tool_name"),
            "tool_use_id": payload.get("tool_use_id"),
        }
        with self.lock:
            cur = self.con.execute(
                "INSERT INTO events (received_at, session_id, event, agent_id, agent_type, "
                "tool_name, tool_use_id, payload) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (*row.values(), json.dumps(payload)),
            )
            self.con.commit()
            row = {"id": cur.lastrowid, **row, "payload": payload}
            for q in list(self.subscribers):
                q.put(row)
        return row

    def events(self, session=None, after=0, limit=1000):
        sql = "SELECT * FROM events WHERE id > ?"
        args = [after]
        if session:
            sql += " AND session_id = ?"
            args.append(session)
        sql += " ORDER BY id LIMIT ?"
        args.append(limit)
        with self.lock:
            rows = self.con.execute(sql, args).fetchall()
        return [{**dict(r), "payload": json.loads(r["payload"])} for r in rows]

    def sessions(self):
        with self.lock:
            rows = self.con.execute("""
                SELECT session_id, count(*) AS events,
                       count(DISTINCT agent_id) AS subagents,
                       min(received_at) AS started_at, max(received_at) AS last_event_at
                FROM events GROUP BY session_id ORDER BY last_event_at DESC
            """).fetchall()
        return [dict(r) for r in rows]

    def subscribe(self):
        q = queue.Queue()
        with self.lock:
            self.subscribers.append(q)
        return q

    def unsubscribe(self, q):
        with self.lock:
            self.subscribers.remove(q)


def build_graph(events):
    """Turn a session's events into canvas nodes and edges.

    Nodes: the orchestrator, one per subagent run, and one per (agent, tool) pair.
    Edges: orchestrator -> subagent (delegation), agent -> tool (with call counts).
    """
    nodes = {MAIN: {"id": MAIN, "kind": "agent", "label": "orchestrator",
                    "status": "idle", "tool_calls": 0}}
    edges = {}
    pending = {}  # tool_use_id -> PreToolUse time

    for e in events:
        owner = e["agent_id"] or MAIN
        kind, t = e["event"], e["received_at"]

        if e["agent_id"] and e["agent_id"] not in nodes:
            nodes[e["agent_id"]] = {"id": e["agent_id"], "kind": "agent",
                                    "label": e["agent_type"] or "subagent",
                                    "status": "running", "tool_calls": 0, "started_at": t}
            edges[(MAIN, e["agent_id"])] = {"source": MAIN, "target": e["agent_id"],
                                            "kind": "delegates"}

        if kind in ("SessionStart", "UserPromptSubmit"):
            nodes[MAIN]["status"] = "running"
        elif kind == "Stop":
            nodes[MAIN]["status"] = "done"
        elif kind == "SubagentStop" and e["agent_id"]:
            nodes[e["agent_id"]].update(status="done", ended_at=t)
        elif kind == "PreToolUse":
            pending[e["tool_use_id"]] = t
            tool_id = f"{owner}:{e['tool_name']}"
            node = nodes.setdefault(tool_id, {"id": tool_id, "kind": "tool",
                                              "label": e["tool_name"], "calls": 0,
                                              "errors": 0, "denied": 0,
                                              "total_ms": 0, "status": "running"})
            node["calls"] += 1
            node["status"] = "running"
            node["last_input"] = e["payload"].get("tool_input")
            nodes[owner]["tool_calls"] += 1
            edge = edges.setdefault((owner, tool_id), {"source": owner, "target": tool_id,
                                                       "kind": "uses", "count": 0})
            edge["count"] += 1
        elif kind in ("PostToolUse", "PostToolUseFailure"):
            tool_id = f"{owner}:{e['tool_name']}"
            if tool_id in nodes:
                started = pending.pop(e["tool_use_id"], None)
                if started is not None:
                    nodes[tool_id]["total_ms"] += round((t - started) * 1000)
                if kind == "PostToolUseFailure":
                    nodes[tool_id]["errors"] += 1
                    nodes[tool_id]["status"] = "error"
                else:
                    nodes[tool_id]["status"] = "done"
        elif kind == "PermissionRequest":
            nodes[owner]["status"] = "waiting"  # an approval dialog is open
        elif kind == "PermissionDenied":
            tool_id = f"{owner}:{e['tool_name']}"
            pending.pop(e["tool_use_id"], None)
            if tool_id in nodes:
                nodes[tool_id]["denied"] += 1
                nodes[tool_id]["status"] = "denied"

    return {"nodes": list(nodes.values()), "edges": list(edges.values())}


class Handler(BaseHTTPRequestHandler):
    store: Store = None

    def log_message(self, fmt, *args):
        pass  # hooks fire constantly; keep the terminal quiet

    def send(self, status, body, content_type="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_POST(self):
        if urlparse(self.path).path != "/events":
            return self.send(404, {"error": "not found"})
        try:
            length = int(self.headers.get("Content-Length", 0))
            payload = json.loads(self.rfile.read(length) or b"{}")
        except (ValueError, json.JSONDecodeError):
            return self.send(400, {"error": "invalid JSON"})
        row = self.store.add(payload)
        self.send(201, {"id": row["id"]})

    def do_GET(self):
        url = urlparse(self.path)
        qs = {k: v[0] for k, v in parse_qs(url.query).items()}
        parts = url.path.strip("/").split("/")

        if url.path == "/health":
            return self.send(200, {"ok": True})
        if url.path == "/sessions":
            return self.send(200, self.store.sessions())
        if url.path == "/events":
            rows = self.store.events(qs.get("session"), int(qs.get("after", 0)),
                                     int(qs.get("limit", 1000)))
            if qs.get("format") == "jsonl":
                body = "".join(json.dumps(r) + "\n" for r in rows).encode()
                return self.send(200, body, "application/x-ndjson")
            return self.send(200, rows)
        if len(parts) == 3 and parts[0] == "sessions" and parts[2] == "graph":
            return self.send(200, build_graph(self.store.events(parts[1], limit=100000)))
        if url.path == "/stream":
            return self.stream(qs.get("session"))
        self.send(404, {"error": "not found"})

    def stream(self, session):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        q = self.store.subscribe()
        try:
            while True:
                try:
                    row = q.get(timeout=15)
                except queue.Empty:
                    self.wfile.write(b": keep-alive\n\n")  # also detects closed clients
                else:
                    if session and row["session_id"] != session:
                        continue
                    self.wfile.write(f"id: {row['id']}\ndata: {json.dumps(row)}\n\n".encode())
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            self.store.unsubscribe(q)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--port", type=int, default=4000)
    p.add_argument("--host", default="127.0.0.1")
    args = p.parse_args()

    Handler.store = Store(DB_PATH)
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    server.daemon_threads = True
    print(f"event server on http://{args.host}:{args.port}  (db: {DB_PATH})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
