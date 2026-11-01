# Colombia Energy Agents

A budget-friendly multi-agent system built on Claude Code. A team of agents
answers questions about Colombia's wholesale energy market using XM's free
public API. Questions are asked from an always-on web dashboard (Google Apps
Script) and answered by the agents on this Mac.

Runs entirely on a Claude Pro plan: no API key, no paid data.

```
Claude Code session (orchestrator)  ◀── claude -p, started by scripts/web_bridge.py
  ├─ data-engineer (Sonnet)  → scripts/xm_fetch.py → data/energy.duckdb
  ├─ analyst       (Haiku)   → scripts/query.py (read-only SQL)
  ├─ reporter      (Haiku)   → reports/*.md  → shown in the dashboard
  └─ fact-checker  (Haiku)   → re-runs the SQL behind every number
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

Ask from the web dashboard (see below), or open this folder in the Claude
desktop app (Code tab) and ask something like:

> Write a weekly market brief: spot price trend, demand, hydro vs thermal
> share, and how reservoir levels moved.

The main session follows `CLAUDE.md` and delegates to the agents in
`.claude/agents/`. Reports land in `reports/`.

Headless runs work too (this is what the dashboard bridge does):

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
sh scripts/launchd.sh install refresh              # install / update
sh scripts/launchd.sh uninstall refresh            # remove
sh scripts/launchd.sh status
FORCE=1 sh scripts/refresh_daily.sh                # run now, even before 10:00
```

Logs: `data/logs/refresh-YYYY-MM-DD.log` (last 30 kept) and
`~/Library/Logs/energy-market-refresh.log` (launchd's own output).

Keep the project outside `~/Documents`, `~/Desktop` and `~/Downloads`: macOS
blocks background jobs from those folders ("Operation not permitted").

## Keeping usage low on Pro

- Raw data never passes through a model: agents run scripts and read short outputs.
- `query.py` caps output at 40 rows; agents aggregate in SQL.
- Workers run Haiku; only data-engineer runs Sonnet.
- Agents run one at a time, and replies are capped at ~200 words.
- Pre-approved commands (in `.claude/settings.json`) only match the exact
  relative form `.venv/bin/python scripts/...`, so agents are told to use it.

## Web dashboard (Google Apps Script, always on)

`apps_script/` is a Google Apps Script web app bound to a Google Sheet. It is
available from any device, even with the Mac off:

- **Market dashboard:** spot price (with daily min–max band), generation mix,
  reservoir level and hydro inflows vs. the historical mean, plus a data table.
- **Its own data refresh:** a daily 06:00 (Bogotá) trigger fetches the last 10
  days from XM and aggregates them to one row per day in the `daily` sheet
  (`Xm.js`; checked against the Mac's DuckDB by `apps_script/test/xm_test.js`).
- **Ask the agent team:** questions go to the `questions` sheet. The Mac
  (`scripts/web_bridge.py`, polled every minute by launchd) picks them up, runs
  the agents with `claude -p` (*Quick* = Haiku orchestrator, *Thorough* = Sonnet)
  and posts the answer and report back. While the Mac is off or asleep,
  questions wait in the queue; the header shows whether the Mac is online.

```
phone / browser ──▶ dashboard web app (only you) ──▶ Google Sheet ◀── daily XM refresh
                                                       ▲   │
               Mac: web_bridge.py ──▶ mac-api web app ─┘   └─ queued questions
                    └─▶ claude -p ─▶ agent team ─▶ answer + report
```

The same code is deployed twice: `dashboard` (access: only you) and `mac-api`
(access: anyone, but every call needs the token the Mac registered when paired,
and it can only read queued questions and write answers, never queue them).

```bash
sh apps_script/deploy.sh                            # create (first time) or update both deployments
.venv/bin/python apps_script/test/preview.py        # preview the page locally with DuckDB data
.venv/bin/python scripts/web_bridge.py pair --api-url "<mac-api URL from data/web_app.json>"
claude setup-token                                  # long-lived sign-in for background jobs
.venv/bin/python scripts/web_bridge.py set-claude-token   # paste it at the hidden prompt
sh scripts/launchd.sh install bridge                # answer dashboard questions automatically
```

Background jobs can't use the desktop app's sign-in, and the terminal CLI's own
login expires, so the bridge uses the token from `claude setup-token`, stored
in `data/.claude_token` (owner-only, git-ignored). It runs on your Claude plan, not an API key.

First run: open the dashboard URL (in `data/web_app.json`) signed in to Google
and approve the permissions; the first load creates the sheets and loads 120
days of XM data. To pair a different Mac, click *Unpair* in Apps Script
(`unpairMac`) and pair again.

## Data source

[XM](https://www.xm.com.co) public API (`https://servapibi.xm.com.co`). Recent
days can be preliminary; XM publishes with a 1–3 day lag.
