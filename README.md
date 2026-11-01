# Colombia Energy Agents

A budget-friendly multi-agent system built on Claude Code. A team of agents
answers questions about Colombia's wholesale energy market using XM's free
public API. Questions are asked from a private, always-on web dashboard
(Cloudflare Workers, `dashboard/`) and answered by the agents on this Mac.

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

## Web dashboard (Cloudflare, always on, private)

`dashboard/` is one Cloudflare Worker (TypeScript, Vite, no UI framework) with a D1
database: https://colombia-energy.colombia-energy.workers.dev. It works from any
device, even with the Mac off, and can be added to the iPhone home screen.

- **3D grid world (Three.js):** month-to-date figures for the chosen month. Each
  plant type (hydro, thermal, solar, wind, cogeneration) feeds the central energy
  hub through animated conduits; the hub feeds a substation whose transmission line
  reaches the city (demand). Click any facility for a card with its figures: hydro
  adds reservoir level and inflows, every type lists its largest plants. Below:
  market-wide panels and charts. On phones, a bottom tab bar (World, Trends, Ask,
  Reports) shows one section at a time.
- **Its own data refresh:** a cron every 10 minutes fetches one day from XM
  (missing days newest first, then re-fetches the last 4 days every 6 hours, since
  XM revises them) into the `daily` table (daily totals) and `plant_gen` (one JSON
  row per day with each plant's kWh), keeping 120 days. One day per run keeps
  it inside the free plan's CPU limit. `npm run check:xm -- START END` checks the
  aggregation against the Mac's DuckDB.
- **Ask the agent team:** questions go to the `questions` table. The Mac
  (`scripts/web_bridge.py`, polled every minute by launchd) picks them up, runs
  the agents with `claude -p` (*Quick* = Haiku orchestrator, *Thorough* = Sonnet)
  and posts the answer and report back. While the Mac is off or asleep,
  questions wait in the queue; the header shows whether the Mac is online.
- **Budget:** at most 5 question units per Bogotá day (Quick = 1, Thorough = 3;
  `DAILY_QUESTION_UNITS` in `wrangler.jsonc`).

```
phone / browser ──▶ Cloudflare Access (only you) ──▶ Worker ──▶ D1 ◀── cron: XM refresh
                                                        ▲   │
          Mac: web_bridge.py ── service token + bearer ─┘   └─ queued questions
                    └─▶ claude -p ─▶ agent team ─▶ answer + report
```

**Who can get in.** Cloudflare Access sits in front of the whole Worker: you sign
in with a one-time code sent to your email. The Mac gets through with an Access
service token. The Worker also verifies the Access token on every request
(`src/worker/access.ts`): it serves the page and `/api/*` only to `OWNER_EMAIL`,
answers `/api/mac` only with the Mac's bearer token, and refuses everything while
`ACCESS_TEAM_DOMAIN` / `ACCESS_AUD` are empty. The Mac API can read queued
questions and write answers, never queue one, so it cannot make the Mac run a prompt.

```bash
cd dashboard
npm install
npm test                       # unit tests (pure modules)
npm run deploy                 # build, apply D1 migrations, deploy
npm run dev                    # local: http://localhost:8787 (needs .dev.vars, below)
```

Local development uses `dashboard/.dev.vars` (git-ignored) with `DEV_AUTH_BYPASS=1`,
which skips Access on localhost only. Run `npm run db:migrate:local` once, and
trigger the cron with `curl "http://127.0.0.1:8787/__scheduled"`.
`.claude/launch.json` has a `dashboard` entry for the preview pane.

Pair the Mac (once, after Access is set up):

```bash
.venv/bin/python scripts/web_bridge.py pair --url https://colombia-energy.colombia-energy.workers.dev
.venv/bin/python scripts/web_bridge.py set-access-token     # Client ID + hidden Client Secret
.venv/bin/python scripts/web_bridge.py push-reports         # upload existing reports/
claude setup-token                                          # long-lived sign-in for background jobs
.venv/bin/python scripts/web_bridge.py set-claude-token     # paste it at the hidden prompt
sh scripts/launchd.sh install bridge                        # answer dashboard questions automatically
```

`pair` creates a new bearer token and stores its SHA-256 as the Worker secret
`MAC_TOKEN_SHA256`; run it again to rotate the token.

Background jobs can't use the desktop app's sign-in, and the terminal CLI's own
login expires, so the bridge uses the token from `claude setup-token`, stored
in `data/.claude_token` (owner-only, git-ignored). It runs on your Claude plan,
not an API key.

## Data source

[XM](https://www.xm.com.co) public API (`https://servapibi.xm.com.co`). Recent
days can be preliminary; XM publishes with a 1–3 day lag.
