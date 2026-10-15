"""Local event server for Claude Code hook events (standard library only).

Hooks POST their JSON payload here; the server stores it in SQLite and pushes it
live to any dashboard listening on the Server-Sent Events stream.

    python server/event_server.py [--port 4000]

Endpoints:
    POST /events                         store one hook payload
    GET  /events?session=&after=&limit=  stored events (add format=jsonl to export)
    GET  /sessions                       sessions with event counts and time range
    GET  /sessions/<id>/graph            nodes/edges for the canvas
    GET  /sessions/<id>/metrics          durations, tool calls, token usage per agent
    GET  /stream?session=                live events (Server-Sent Events)
    GET  /agents                         subagents defined in .claude/agents
    GET  /workflows, /workflows/<name>   saved workflows (workflows/*.json)
    PUT  /workflows/<name>               save a workflow
    POST /runs {"workflow": name}        run a saved workflow with `claude -p`
    GET  /runs, /runs/<id>/log           run history and output
    POST /runs/<id>/stop                 stop a run
    GET  /health

Cross-origin access is limited to the dashboard (DASHBOARD_ORIGINS to add more).
"""

import argparse
import json
import os
import queue
import sqlite3
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from workflows import (Runner, WorkflowError, list_agents, list_workflows, load_workflow,
                       save_workflow)

DB_PATH = Path(__file__).resolve().parent.parent / "data" / "events.sqlite"
MAX_STRING = 4000  # tool outputs can be huge; keep the dashboard DB small
MAIN = "main"      # node id for the orchestrator (the main session)
ALLOWED_ORIGINS = {"http://localhost:5173", "http://127.0.0.1:5173",
                   *filter(None, os.environ.get("DASHBOARD_ORIGINS", "").split(","))}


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
            CREATE TABLE IF NOT EXISTS runs (
                id          TEXT PRIMARY KEY,
                workflow    TEXT,
                title       TEXT,
                session_id  TEXT,
                status      TEXT,
                started_at  REAL,
                ended_at    REAL,
                exit_code   INTEGER
            );
            -- Runs still marked running belonged to a previous server process.
            UPDATE runs SET status = 'unknown' WHERE status = 'running';
        """)
        self.subscribers = []

    def save_run(self, run):
        with self.lock:
            self.con.execute(
                "INSERT OR REPLACE INTO runs VALUES (:id, :workflow, :title, :session_id, "
                ":status, :started_at, :ended_at, :exit_code)", run)
            self.con.commit()

    def get_run(self, run_id):
        with self.lock:
            row = self.con.execute("SELECT * FROM runs WHERE id = ?", (run_id,)).fetchone()
        return dict(row) if row else None

    def runs(self, limit=50):
        with self.lock:
            rows = self.con.execute(
                "SELECT * FROM runs ORDER BY started_at DESC LIMIT ?", (limit,)).fetchall()
        return [dict(r) for r in rows]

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

        # Any later tool event from the same agent means the approval dialog was
        # answered (approved or denied), so it is working again.
        if (nodes[owner]["status"] == "waiting"
                and kind in ("PreToolUse", "PostToolUse", "PostToolUseFailure", "PermissionDenied")):
            nodes[owner]["status"] = "running"

    return {"nodes": list(nodes.values()), "edges": list(edges.values())}


def read_transcript(path):
    """Token usage and model from a Claude Code transcript (JSONL), plus the latest
    cost-state record if it has one. Missing or unreadable files yield None."""
    if not path or not Path(path).is_file():
        return None
    # Subagent transcripts mark every line as sidechain; in the main transcript,
    # sidechain lines (older versions) belong to subagents, so skip them there.
    is_subagent = "/subagents/" in path
    usage_by_msg, model, cost = {}, None, None
    try:
        with open(path) as f:
            for line in f:
                try:
                    rec = json.loads(line)
                except json.JSONDecodeError:
                    continue
                kind = rec.get("type")
                if kind == "assistant" and (is_subagent or not rec.get("isSidechain")):
                    msg = rec.get("message") or {}
                    if msg.get("usage"):
                        # One message is written as several lines; keep its final usage.
                        usage_by_msg[msg.get("id") or len(usage_by_msg)] = msg["usage"]
                        model = msg.get("model") or model
                elif kind == "cost-state":
                    cost = rec
    except OSError:
        return None
    tokens = {"input": 0, "output": 0, "cache_read": 0, "cache_write": 0}
    for u in usage_by_msg.values():
        tokens["input"] += u.get("input_tokens", 0)
        tokens["output"] += u.get("output_tokens", 0)
        tokens["cache_read"] += u.get("cache_read_input_tokens", 0)
        tokens["cache_write"] += u.get("cache_creation_input_tokens", 0)
    return {"model": model, "messages": len(usage_by_msg), "tokens": tokens, "cost_state": cost}


def build_metrics(events):
    """Per-session and per-agent metrics: durations, tool calls, failures, and real
    token usage read from the transcripts the hook payloads point to."""
    if not events:
        return None
    graph = build_graph(events)
    agents = {n["id"]: n for n in graph["nodes"] if n["kind"] == "agent"}
    tools = [n for n in graph["nodes"] if n["kind"] == "tool"]

    main_path = next((e["payload"].get("transcript_path") for e in events
                      if e["payload"].get("transcript_path")), None)
    sub_paths = {}
    for e in events:
        if e["agent_id"]:
            p = e["payload"].get("agent_transcript_path")
            if p:
                sub_paths[e["agent_id"]] = p
            elif e["agent_id"] not in sub_paths and main_path:
                # Not stopped yet: Claude Code keeps subagent transcripts here.
                sub_paths[e["agent_id"]] = str(Path(main_path).with_suffix("")
                                               / "subagents" / f"agent-{e['agent_id']}.jsonl")

    start, end = events[0]["received_at"], events[-1]["received_at"]
    stop_t = next((e["received_at"] for e in reversed(events) if e["event"] == "Stop"), end)

    rows = []
    for agent_id, node in agents.items():
        info = read_transcript(main_path if agent_id == MAIN else sub_paths.get(agent_id))
        a_start = start if agent_id == MAIN else node.get("started_at", start)
        a_end = stop_t if agent_id == MAIN else node.get("ended_at", end)
        mine = [t for t in tools if t["id"].startswith(f"{agent_id}:")]
        rows.append({
            "id": agent_id,
            "label": node["label"],
            "status": node["status"],
            "model": info and info["model"],
            "duration_s": round(a_end - a_start, 1),
            "tool_calls": node["tool_calls"],
            "tool_ms": sum(t["total_ms"] for t in mine),
            "errors": sum(t["errors"] for t in mine),
            "denied": sum(t["denied"] for t in mine),
            "messages": info and info["messages"],
            "tokens": info and info["tokens"],
        })

    main_info = read_transcript(main_path)
    cost = main_info and main_info["cost_state"]
    totals = {"input": 0, "output": 0, "cache_read": 0, "cache_write": 0}
    for r in rows:
        for k in totals:
            totals[k] += (r["tokens"] or {}).get(k, 0)

    return {
        "session": {
            "started_at": start,
            "duration_s": round(end - start, 1),
            "events": len(events),
            "subagents": len(agents) - 1,
            "tool_calls": sum(r["tool_calls"] for r in rows),
            "errors": sum(r["errors"] for r in rows),
            "denied": sum(r["denied"] for r in rows),
            "tokens": totals,
            # Claude Code's own API-equivalent estimate; not billed on a Pro plan.
            "api_equivalent_usd": cost and cost.get("totalCostUSD"),
        },
        "agents": rows,
        "tools": sorted(
            ({"id": t["id"], "label": t["label"],
              "agent": agents.get(t["id"].split(":", 1)[0], {}).get("label", "?"),
              "calls": t["calls"], "errors": t["errors"], "denied": t["denied"],
              "total_ms": t["total_ms"]} for t in tools),
            key=lambda t: -t["total_ms"]),
    }


class Handler(BaseHTTPRequestHandler):
    store: Store = None
    runner: Runner = None

    def log_message(self, fmt, *args):
        pass  # hooks fire constantly; keep the terminal quiet

    def cors(self):
        # Only the dashboard may read responses cross-origin: events hold prompts
        # and file paths, and other websites must not see them.
        origin = self.headers.get("Origin")
        if origin in ALLOWED_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")

    def trusted(self):
        """Writes (and especially launching Claude) only from local tools or the dashboard.
        Hooks and scripts send no Origin; a browser always does. The Host check
        blocks DNS-rebinding pages that pretend to be localhost."""
        origin = self.headers.get("Origin")
        host = self.headers.get("Host", "").rsplit(":", 1)[0]
        return (origin is None or origin in ALLOWED_ORIGINS) and host in ("127.0.0.1", "localhost")

    def send(self, status, body, content_type="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.cors()
        self.end_headers()
        self.wfile.write(data)

    def read_json(self):
        length = int(self.headers.get("Content-Length", 0))
        return json.loads(self.rfile.read(length) or b"{}")

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_POST(self):
        if not self.trusted():
            return self.send(403, {"error": "forbidden origin"})
        path = urlparse(self.path).path
        parts = path.strip("/").split("/")
        try:
            body = self.read_json()
        except (ValueError, json.JSONDecodeError):
            return self.send(400, {"error": "invalid JSON"})
        try:
            if path == "/events":
                row = self.store.add(body)
                return self.send(201, {"id": row["id"]})
            if path == "/runs":
                return self.send(201, self.runner.start(body.get("workflow", "")))
            if len(parts) == 3 and parts[0] == "runs" and parts[2] == "stop":
                self.runner.stop(parts[1])
                return self.send(200, {"ok": True})
        except WorkflowError as exc:
            return self.send(400, {"error": str(exc)})
        self.send(404, {"error": "not found"})

    def do_PUT(self):
        if not self.trusted():
            return self.send(403, {"error": "forbidden origin"})
        parts = urlparse(self.path).path.strip("/").split("/")
        if len(parts) != 2 or parts[0] != "workflows":
            return self.send(404, {"error": "not found"})
        try:
            return self.send(200, save_workflow(parts[1], self.read_json()))
        except (ValueError, json.JSONDecodeError) as exc:  # WorkflowError is a ValueError
            return self.send(400, {"error": str(exc)})

    def do_GET(self):
        url = urlparse(self.path)
        qs = {k: v[0] for k, v in parse_qs(url.query).items()}
        parts = url.path.strip("/").split("/")

        if url.path == "/health":
            return self.send(200, {"ok": True})
        try:
            if url.path == "/agents":
                return self.send(200, list_agents())
            if url.path == "/workflows":
                return self.send(200, list_workflows())
            if len(parts) == 2 and parts[0] == "workflows":
                return self.send(200, load_workflow(parts[1]))
            if url.path == "/runs":
                return self.send(200, self.store.runs())
            if len(parts) == 3 and parts[0] == "runs" and parts[2] == "log":
                return self.send(200, {"log": self.runner.log_tail(parts[1])})
        except WorkflowError as exc:
            return self.send(404, {"error": str(exc)})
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
        if len(parts) == 3 and parts[0] == "sessions" and parts[2] == "metrics":
            metrics = build_metrics(self.store.events(parts[1], limit=100000))
            return self.send(200 if metrics else 404, metrics or {"error": "unknown session"})
        if url.path == "/stream":
            return self.stream(qs.get("session"))
        self.send(404, {"error": "not found"})

    def stream(self, session):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.cors()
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
    Handler.runner = Runner(Handler.store)
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    server.daemon_threads = True
    print(f"event server on http://{args.host}:{args.port}  (db: {DB_PATH})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
