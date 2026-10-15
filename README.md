# Colombia Energy Agents

A budget-friendly multi-agent system built on Claude Code. A team of agents
answers questions about Colombia's wholesale energy market using XM's free
public API, and every step they take is streamed to a local event server that
will power a live node-graph dashboard.

Runs entirely on a Claude Pro plan: no API key, no paid data.

```
Claude Code session (orchestrator)
  ├─ data-engineer (Sonnet)  → scripts/xm_fetch.py → data/energy.duckdb
  ├─ analyst       (Haiku)   → scripts/query.py (read-only SQL)
  ├─ reporter      (Haiku)   → reports/*.md
  └─ fact-checker  (Haiku)   → re-runs the SQL behind every number
        │
        │ hooks (.claude/settings.json → .claude/hooks/emit.sh)
        ▼
server/event_server.py :4000 → data/events.sqlite
  ├─ GET /sessions, /events, /sessions/<id>/graph
  └─ GET /stream   (Server-Sent Events, live)    → dashboard (next phase)
```

## Setup

Requires Python 3.10+ and the Claude desktop app (or the `claude` CLI).

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python scripts/xm_fetch.py --preset core --days 45
```

The core preset loads hourly spot price, demand, per-plant generation and the
grid emission factor, plus daily reservoir levels and hydro inflows
(about 350k rows, ~20 seconds).

## Run

1. Start the event server (optional; hooks stay silent when it is down):

   ```bash
   python3 server/event_server.py
   ```

2. Open this folder in the Claude desktop app (Code tab) and ask something like:

   > Write a weekly market brief: spot price trend, demand, hydro vs thermal
   > share, and how reservoir levels moved.

   The main session follows `CLAUDE.md` and delegates to the agents in
   `.claude/agents/`. Reports land in `reports/`.

3. Watch the events:

   ```bash
   python3 server/replay.py sessions
   curl -N http://127.0.0.1:4000/stream
   curl http://127.0.0.1:4000/sessions/<session_id>/graph
   ```

Headless runs work too, and are what the future "Run" button will call:

```bash
claude -p --model haiku "Use the analyst subagent to compare this week's average spot price with last week's."
```

## Record once, replay for free

Build the dashboard against replays instead of live runs, so UI work uses no
plan usage:

```bash
python3 server/replay.py record <session_id> -o fixtures/my-run.jsonl
python3 server/replay.py play fixtures/my-run.jsonl --speed 5
```

`fixtures/sample-session.jsonl` is a real recorded run (orchestrator → analyst,
13 tool calls) to start with.

## Keeping usage low on Pro

- Raw data never passes through a model: agents run scripts and read short outputs.
- `query.py` caps output at 40 rows; agents aggregate in SQL.
- Workers run Haiku; only data-engineer runs Sonnet.
- Agents run one at a time, and replies are capped at ~200 words.
- Pre-approved commands (in `.claude/settings.json`) only match the exact
  relative form `.venv/bin/python scripts/...`, so agents are told to use it.

## Graph model (`/sessions/<id>/graph`)

| Node kind | Fields |
|---|---|
| agent | `label` (orchestrator or agent type), `status` (idle, running, waiting, done), `tool_calls` |
| tool | `label`, `calls`, `errors`, `denied`, `total_ms`, `status`, `last_input` |

Edges are `delegates` (orchestrator → subagent) and `uses` (agent → tool, with `count`).

## Next phases

3. Dashboard: Vite + React + React Flow, reading `/sessions`, `/graph` and `/stream`.
4. Metrics: time per agent, tool counts, failures, estimated tokens.
5. Workflow builder: design a graph on the canvas and run it through `claude -p`.

## Data source

[XM](https://www.xm.com.co) public API (`https://servapibi.xm.com.co`). Recent
days can be preliminary; XM publishes with a 1–3 day lag.
