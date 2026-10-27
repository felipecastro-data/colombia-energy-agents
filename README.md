# Colombia Energy Agents

A budget-friendly multi-agent system built on Claude Code. A team of agents
answers questions about Colombia's wholesale energy market using XM's free
public API, and every step they take is streamed to a local event server that
powers a live node-graph dashboard with metrics and a workflow builder.

Runs entirely on a Claude Pro plan: no API key, no paid data.

```
Claude Code session (orchestrator)  ◀── claude -p, started by a workflow run
  ├─ data-engineer (Sonnet)  → scripts/xm_fetch.py → data/energy.duckdb
  ├─ analyst       (Haiku)   → scripts/query.py (read-only SQL)
  ├─ reporter      (Haiku)   → reports/*.md
  └─ fact-checker  (Haiku)   → re-runs the SQL behind every number
        │
        │ hooks (.claude/settings.json → .claude/hooks/emit.sh)
        ▼
server/event_server.py :4000 → data/events.sqlite
  ├─ /sessions, /events, /sessions/<id>/graph, /sessions/<id>/metrics
  ├─ /stream   (Server-Sent Events, live)
  └─ /workflows, /runs  (server/workflows.py)   ⇄  web/ dashboard :5173
                                                   Graph · Metrics · Workflows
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

## Daily data refresh (automatic, no AI)

A macOS launchd job runs `scripts/refresh_daily.sh` once a day: at 10:00, or as
soon as the Mac is on or awakes if it was off or asleep at 10:00. It runs
`xm_fetch.py --preset core --catch-up`, which resumes each metric from its last
loaded day (re-fetching the newest 3 days, which XM may revise), so gaps from
days the Mac was off are filled. Failed runs (e.g. no network yet) retry every
30 minutes. It uses no Claude usage.

```bash
sh scripts/install_refresh_schedule.sh             # install / update
sh scripts/install_refresh_schedule.sh uninstall   # remove
FORCE=1 sh scripts/refresh_daily.sh                # run now, even before 10:00
```

Logs: `data/logs/refresh-YYYY-MM-DD.log` (last 30 kept) and
`~/Library/Logs/energy-market-refresh.log` (launchd's own output).

Keep the project outside `~/Documents`, `~/Desktop` and `~/Downloads`: macOS
blocks background jobs from those folders ("Operation not permitted").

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
| agent | `label` (orchestrator or agent type), `status` (idle, running, waiting for approval, done), `tool_calls` |
| tool | `label`, `calls`, `errors`, `denied`, `total_ms`, `status`, `last_input` |

Edges are `delegates` (orchestrator → subagent) and `uses` (agent → tool, with `count`).

## Dashboard

`web/` is a live node-graph view of the agent sessions (Vite + React +
React Flow + Tailwind). Needs Node 20+.

```bash
python3 server/event_server.py           # terminal 1
cd web && npm install && npm run dev     # terminal 2 → http://localhost:5173
python3 server/replay.py play fixtures/sample-session.jsonl --speed 5   # terminal 3
```

- **Left:** sessions, newest first. With *follow new* on, a session that starts
  while the page is open is selected automatically, so a replay draws itself.
- **Center:** orchestrator → subagents (`delegates`) → tools (`uses`, with call
  counts), laid out left to right. Running nodes pulse; colours show
  idle / running / waiting / done / error / denied.
- **Right:** click a node for its counts, durations, last tool input and the raw
  payload of its latest event.
- **Bottom:** the session's event log, auto-scrolling; click a row to inspect its node.

The page keeps one SSE connection to `/stream` and refetches the graph
(debounced) on every event of the selected session. Point it at another server
with `VITE_EVENT_SERVER=http://host:port npm run dev` (and start the server with
`DASHBOARD_ORIGINS=http://host:port` so it accepts that origin). In the Claude
desktop app, `.claude/launch.json` has `dashboard` and `event-server` entries for
the preview pane.

### Metrics tab

Per session: duration, tool calls and failures, total tokens, and Claude Code's
own API-equivalent cost estimate (not billed on a Pro plan, but a good gauge of
how much usage a run takes). Per agent: model, wall time, tool calls and real
token usage (fresh input, output, cache read/write) read from the transcripts
the hook payloads point to (`/sessions/<id>/metrics`). Hover a bar for details.

A full weekly brief (Sonnet orchestrator, 5 subagent runs) took ~5 minutes and
~1M tokens, two thirds of them in the orchestrator: pick a Haiku orchestrator for
routine workflows.

### Workflows tab

Design a workflow as a graph of steps, each done by one of the subagents in
`.claude/agents/`. Drag from a step's right handle to another step to make it
wait; steps without a path between them may run in parallel. Workflows are saved
as JSON in `workflows/` (two examples included: `weekly-brief`, `price-snapshot`).

**Run** saves the workflow, compiles it into an orchestrator prompt and starts
`claude -p --model <orchestrator> --permission-mode acceptEdits --session-id <id>`
on your Claude login, then opens that session's live graph. One run at a time;
output goes to `data/runs/<id>.log`.

Because the server can launch Claude, writes (`POST`, `PUT`) are only accepted
from local tools (no `Origin` header) or the dashboard origin, with a localhost
`Host` header, and only the dashboard may read responses cross-origin.

## Next ideas

- An always-on Google Apps Script dashboard with an "Ask" queue answered by the Mac.
- Workflow templates per question type, and a "compare two runs" metrics view.

## Data source

[XM](https://www.xm.com.co) public API (`https://servapibi.xm.com.co`). Recent
days can be preliminary; XM publishes with a 1–3 day lag.
