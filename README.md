# Colombia Energy Agents: a multi-agent wholesale market analyst

A Claude Code multi-agent system that answers questions about **Colombia's wholesale
energy market** using XM's free public API. Four specialized agents load the data,
compute the numbers, write a report and re-check every figure against the database.
Questions are asked from an always-on 3D dashboard on Cloudflare (public and read-only;
only the owner can ask) and answered by the agents on a Mac.

It runs entirely on a Claude Pro plan: no API key and no paid data.

![The dashboard's 3D world, showing October 2026 month to date](docs/images/world.jpg)

![Claude Code](https://img.shields.io/badge/Claude%20Code-multi--agent-D97757)
![Python](https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white)
![DuckDB](https://img.shields.io/badge/DuckDB-1.4%2B-FFF000?logo=duckdb&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-7-3178C6?logo=typescript&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers%20%2B%20D1%20%2B%20Access-F38020?logo=cloudflare&logoColor=white)
![three.js](https://img.shields.io/badge/three.js-0.186-000000?logo=threedotjs&logoColor=white)
![Tests](https://img.shields.io/badge/tests-30%20passing-2EA44F)

---

## Contents

- [What it does](#what-it-does)
- [At a glance](#at-a-glance)
- [Features](#features)
- [Architecture](#architecture)
- [The agents](#the-agents)
- [A question, step by step](#a-question-step-by-step)
- [Market results](#market-results)
- [Reports written by the agents](#reports-written-by-the-agents)
- [Web dashboard](#web-dashboard)
- [Keeping usage low on Pro](#keeping-usage-low-on-pro)
- [Tech stack](#tech-stack)
- [Project layout](#project-layout)
- [Run it yourself](#run-it-yourself)
- [Security and privacy](#security-and-privacy)
- [Known limitations](#known-limitations)
- [Author & Certifications](#-author--certifications)

## What it does

Colombia's grid is mostly hydro, so reservoir levels, inflows and thermal backup all
shape the spot price. XM, the market operator, publishes this data for free, but as raw
hourly series per plant. This project turns a plain question such as *"Why did the spot
price rise last week?"* into a short, sourced report:

- **Raw data never goes through a model.** Scripts load it into DuckDB, and agents only
  read short, aggregated SQL results.
- **Every number gets checked.** A separate agent re-runs the SQL behind each figure in
  the report, and failures go back for one round of corrections.
- **The agents can push back.** One report opens by correcting the question: the weekly
  average price had fallen, and only the last days of the week rose.
- **Preliminary data gets flagged.** XM publishes with a 1–3 day lag, and recent days can
  be incomplete, so reports call them out.

## At a glance

Database snapshot from 2026-11-06.

| Metric | Value |
|---|---:|
| Observations in DuckDB | **539,814** |
| XM metrics in the core preset | **7** |
| Dates loaded | 2026-08-30 to 2026-11-05 |
| Database size | 25 MB |
| Agents | **4** (1 Sonnet, 3 Haiku) |
| Reports in the repo | **5** |
| Output cap per query | 40 rows |
| Unit tests | **30 passing** across 5 files |
| Code | ~670 lines of Python, ~4,200 lines of TypeScript |
| Data cost | **$0** (XM public API) |

## Features

| Area | Feature |
|---|---|
| **Orchestration** | The main Claude Code session follows `CLAUDE.md`, splits a question into steps and delegates to subagents one at a time |
| **Data loading** | `xm_fetch.py` loads presets (`core`, `prices`, `hydrology`) or single metrics, and `--catch-up` resumes each metric from its last loaded day |
| **Revisions** | The catch-up run re-fetches the newest 3 days, because XM may revise them |
| **Safe querying** | `query.py` runs read-only SQL and caps output at 40 rows, so agents aggregate in SQL instead of reading raw data |
| **Fact-checking** | An independent agent re-runs the SQL behind every number and returns `PASS` or `FAIL` with the correct value |
| **Traceable reports** | The analyst's SQL is carried verbatim into the report's appendix |
| **Automation** | A launchd job refreshes data daily without using AI, and fills gaps from days the Mac was off |
| **Dashboard** | A 3D isometric grid world (Three.js), market panels, charts and a phone layout with a bottom tab bar |
| **Ask queue** | Questions wait in D1 and run on the Mac when it is online. The header shows whether it is |
| **Daily budget** | At most 5 question units per Bogotá day (Quick = 1, Thorough = 3) |
| **Fail-closed access** | Cloudflare Access in front, and the Worker verifies the Access token itself on every request |

## Architecture

```mermaid
flowchart TB
    USER(["Owner<br/>phone or browser"])
    XM[("XM public API")]

    subgraph CF["Cloudflare, always on"]
        ACCESS["Cloudflare Access"]
        WORKER["Worker<br/>page · API · cron"]
        D1[("D1<br/>daily · plant_gen · questions · reports")]
        ACCESS --> WORKER --> D1
    end

    subgraph MAC["Mac, on a Claude Pro plan"]
        LD["launchd"]
        BRIDGE["web_bridge.py"]
        FETCH["xm_fetch.py"]
        ORCH{{"Orchestrator<br/>claude -p + CLAUDE.md"}}
        DE["data-engineer<br/>Sonnet"]
        AN["analyst<br/>Haiku"]
        RE["reporter<br/>Haiku"]
        FC["fact-checker<br/>Haiku"]
        DUCK[("DuckDB")]
        REPORTS[/"reports/*.md"/]

        LD --> BRIDGE --> ORCH
        LD -->|"daily, no AI"| FETCH
        ORCH --> DE & AN & RE & FC
        DE --> FETCH --> DUCK
        AN -->|"read-only SQL"| DUCK
        FC -->|"read-only SQL"| DUCK
        RE --> REPORTS
    end

    USER --> ACCESS
    XM -->|"cron, one day per run"| WORKER
    XM --> FETCH
    BRIDGE -->|"service token + bearer"| ACCESS
```

Two copies of the data exist on purpose. The dashboard keeps its own daily totals in D1,
so it works with the Mac off. The agents use the hourly, per-plant data in DuckDB.
`npm run check:xm -- START END` compares the Worker's aggregation with DuckDB.

## The agents

| Agent | Model | Tools | Job | Output |
|---|---|---|---|---|
| **Orchestrator** | Quick: Haiku · Thorough: Sonnet | Agent delegation | Splits the question and runs the team in order | Short reply |
| **data-engineer** | Sonnet | Bash, Read, Edit, Glob, Grep | Makes sure the metrics and date range are loaded, and adds new metrics | Row counts and ranges |
| **analyst** | Haiku | Bash, Read | Answers each sub-question with SQL over DuckDB | Findings + `sql` block |
| **reporter** | Haiku | Read, Write, Edit, Glob | Writes a short brief for a non-specialist reader, and does not query data | `reports/*.md` |
| **fact-checker** | Haiku | Bash, Read | Re-runs the SQL behind every number, and never edits the report | `PASS` or `FAIL` per number |

Agent prompts live in [`.claude/agents/`](.claude/agents), and the orchestration rules in
[`CLAUDE.md`](CLAUDE.md).

## A question, step by step

```mermaid
sequenceDiagram
    autonumber
    actor Owner
    participant W as Worker + D1
    participant B as web_bridge.py
    participant O as Orchestrator
    participant DE as data-engineer
    participant AN as analyst
    participant RE as reporter
    participant FC as fact-checker

    Owner->>W: Ask (Quick or Thorough)
    W->>W: Check daily budget, queue question
    B->>W: Poll every minute
    W-->>B: Oldest queued question
    B->>O: claude -p
    O->>DE: Are the metrics and dates loaded?
    DE-->>O: Loaded ranges
    O->>AN: One call per sub-question
    AN-->>O: Findings + SQL
    O->>RE: Findings + SQL, verbatim
    RE-->>O: reports/name.md
    O->>FC: Verify every number
    alt A number fails
        FC-->>O: FAIL + correct values
        O->>RE: Corrections (once only)
    else All numbers match
        FC-->>O: PASS
    end
    O-->>B: Answer
    B->>W: Post answer and report
    Owner->>W: Read answer in the dashboard
```

Lifecycle of a question in the `questions` table:

```mermaid
stateDiagram-v2
    [*] --> queued: Owner asks, within budget
    queued --> running: Mac picks up the oldest
    running --> done: Answer posted
    running --> failed: Error or 20 minute timeout
    done --> [*]
    failed --> [*]
    note right of queued: Waits here while the Mac is off or asleep
```

### Measured run

The dashboard has logged one question through the full bridge so far, so treat this as
one sample rather than an average.

| Mode | Duration | Cost reported by Claude Code | Report |
|---|--:|--:|---|
| Quick | 57 s | $0.0107 (notional, runs on the Pro plan) | [`spot-price-2026-10-27.md`](reports/spot-price-2026-10-27.md) |

The daily refresh uses no AI. Its 12 successful runs in the kept logs took a median of
12 s, with a slowest run of 113 s.

## Market results

All figures come from `data/energy.duckdb`. The analysis window is **2026-08-30 to
2026-10-31 (63 days)**. November is left out because demand on Nov 2–3 reads about 60 GWh
against the usual ~240 GWh/day, so those days look preliminary.

### Spot price trend

```mermaid
%%{init: {"themeVariables": {"xyChart": {"plotColorPalette": "#0E9F8E"}}}}%%
xychart-beta
    title "Weekly average spot price (COP/kWh, week starting)"
    x-axis ["Aug 31", "Sep 7", "Sep 14", "Sep 21", "Sep 28", "Oct 5", "Oct 12", "Oct 19", "Oct 26"]
    y-axis "COP/kWh" 0 --> 1000
    line [925.7, 578.1, 561.9, 665.5, 720.9, 681.3, 581.9, 553.0, 520.1]
```

| Month | Days | Avg price | Lowest day | Highest day | Highest hour | Avg demand |
|---|--:|--:|--:|--:|--:|--:|
| Sep 2026 | 30 | **677.0** | 443.1 | 1,008.1 | 1,846.7 | 249.0 GWh/day |
| Oct 2026 | 31 | **603.3** | 406.4 | 848.0 | 2,001.7 | 239.3 GWh/day |

Prices in COP/kWh. The October average was **10.9% below** September's.

### The evening peak

```mermaid
%%{init: {"themeVariables": {"xyChart": {"plotColorPalette": "#0E9F8E"}}}}%%
xychart-beta
    title "Average spot price by hour of day (COP/kWh)"
    x-axis ["1","2","3","4","5","6","7","8","9","10","11","12","13","14","15","16","17","18","19","20","21","22","23","24"]
    y-axis "COP/kWh" 0 --> 1200
    bar [510.1, 526.5, 539.1, 555.1, 564.5, 577.3, 568.1, 533.6, 509.6, 510.4, 520.0, 544.6, 542.7, 569.4, 611.2, 675.0, 764.8, 806.4, 1112.7, 1014.1, 886.8, 818.4, 688.7, 636.3]
```

Hour 19 averages **1,112.7 COP/kWh**, about 2.2× the cheapest hour (hour 9, at 509.6).
A daily average hides most of this.

### Generation mix

```mermaid
%%{init: {"themeVariables": {"pie1": "#3B82F6", "pie2": "#F4714E", "pie3": "#F5B83D", "pie4": "#7BD672", "pie5": "#A78BFA"}}}%%
pie showData
    title Generation by source (GWh, 15,575 total)
    "Hydro" : 8852
    "Thermal" : 5323
    "Solar" : 1223
    "Cogeneration + wind" : 177
```

| Source | GWh | Share |
|---|--:|--:|
| Hydro | 8,852 | **56.8%** |
| Thermal | 5,323 | **34.2%** |
| Solar | 1,223 | 7.9% |
| Cogeneration | 148 | 0.9% |
| Wind | 29 | 0.2% |

### Hydrology

```mermaid
%%{init: {"themeVariables": {"xyChart": {"plotColorPalette": "#0E9F8E"}}}}%%
xychart-beta
    title "Inflows as % of historical mean, by week"
    x-axis ["Aug 31", "Sep 7", "Sep 14", "Sep 21", "Sep 28", "Oct 5", "Oct 12", "Oct 19", "Oct 26"]
    y-axis "% of historical mean" 0 --> 100
    bar [90.2, 63.5, 59.6, 50.9, 61.9, 55.7, 66.7, 60.5, 62.7]
```

| Week starting | Aug 31 | Sep 7 | Sep 14 | Sep 21 | Sep 28 | Oct 5 | Oct 12 | Oct 19 | Oct 26 |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| Reservoir level (%) | 79.7 | 79.1 | 78.6 | 77.0 | 76.3 | 74.9 | 75.9 | 76.4 | 77.1 |

Inflows stayed below the historical mean in all nine weeks, and reservoirs fell from
79.7% to a low of 74.9% before recovering slightly.

### Does hydrology explain the price here?

Not in this window, at least not on its own:

| Daily correlation with spot price (n = 63) | r |
|---|--:|
| Reservoir level | +0.26 |
| Inflows | +0.40 |

Both are positive, while the usual expectation for a hydro grid is that more water means
lower prices. Nine weeks of one dry season is too short to test that relationship, and
the highest prices fell at the start of the window, when inflows were closest to normal.
It is a useful reminder not to report the expected explanation as a finding, which is
also how the agents treat it: [one report](reports/2026-10-27-price-drivers-week.md) calls
the thermal-replacing-hydro story *"a hypothesis, not a confirmed cause"*.

## Reports written by the agents

Reports are kept as written. Their figures reflect the data on the day they ran, and XM
revises recent days, so some differ slightly from today's database.

| Report | Question it answers | Headline |
|---|---|---|
| [Weekly brief, Oct 3–9](reports/2026-10-03-to-2026-10-09-weekly-brief.md) | How did the market move this week? | Inflows at 52.9% of the historical mean, hydro at 56.4% of the mix |
| [Spot price snapshot, Oct 14](reports/2026-10-14-spot-price-snapshot.md) | What happened to the price this week? | Peak of 847.97 COP/kWh on Oct 9, then 541.29 by Oct 11 |
| [Price drivers, Oct 18–24](reports/2026-10-27-price-drivers-week.md) | Why did the price rise? | **Corrects the premise:** the weekly average fell 4.6%, and only the last days rose |
| [Spot price week, Oct 18–24](reports/2026-10-27-spot-price-week.md) | What was the average? | 562.56 COP/kWh, with hourly peaks above 1,200 |
| [Spot price, Oct 27](reports/spot-price-2026-10-27.md) | What was the price that day? | 556.22 COP/kWh, in a daily range of 393.95 to 1,494.21 |

## Web dashboard

`dashboard/` is one Cloudflare Worker (TypeScript, Vite, no UI framework) with a D1
database. It works from any device, even with the Mac off, and can be added to the iPhone
home screen.

> Screenshots come from a local dev server with a partial data copy (October through
> Oct 27, Mac bridge not connected). That is why the October average here reads 618 rather
> than the full-month 603.3 above, and why the header says "Mac offline".

- **3D world (Three.js):** month-to-date figures for the chosen month, on a small Colombian
  landscape (Andes, river, coast) modeled in Blender. Each plant type (hydro, thermal,
  solar, wind, cogeneration) feeds a central energy hub through lines in its own color; the
  hub feeds a substation whose transmission line reaches the city (demand).
  Click a facility to fly to it and open a card with its figures: hydro adds reservoir level
  and inflows, and every type lists its top 10 plants, counting only complete days.
- **Day slider:** drag it, or press play, to see the world's labels and motion for each day
  of the month. The reservoir follows its level, and the glow around the city runs from
  green (cheap) to red (expensive) with the spot price. The other panels stay on the month.
- **Automatic quality:** phones get a lighter model, and the picture steps down in
  resolution, then loses its glow effect, if a device can't keep up.
- **Day and night themes:** the sun/moon button in the header switches the whole page,
  3D world included, between a light and a dark look. It starts from the system setting
  and remembers the viewer's choice.
- **Panels and charts:** generation by source, spot price, supply and emissions, demand vs
  generation, and the grid CO₂ factor.
- **Its own data refresh:** a cron every 10 minutes fetches one day from XM (missing days
  newest first, then the last 10 days every 6 hours, since XM revises them and posts
  full demand only ~5 days late), keeping about
  120 days. One day per run keeps it inside the free plan's CPU limit.
- **Ask the agent team:** questions go to the `questions` table. The Mac
  (`scripts/web_bridge.py`, polled every minute by launchd) runs the agents with
  `claude -p` and posts the answer and report back.
- **Budget:** at most 5 question units per Bogotá day (Quick = 1, Thorough = 3;
  `DAILY_QUESTION_UNITS` in `wrangler.jsonc`).

**Trends and Ask** on desktop:

![Charts, the Ask form and the reports panel](docs/images/trends-ask.jpg)

**Phone layout**, with a bottom tab bar (World, Trends, Ask, Reports):

<img src="docs/images/phone.jpg" alt="The dashboard on a phone-sized screen" width="320">

## Keeping usage low on Pro

| Rule | Why it saves usage |
|---|---|
| Raw data never passes through a model | Agents run scripts and read short outputs |
| `query.py` caps output at 40 rows | Agents must aggregate in SQL |
| Existing views over new SQL | `v_spot_price_daily`, `v_demand_daily`, `v_generation_by_type_daily`, `v_hydrology_daily` |
| Workers run Haiku, and only data-engineer runs Sonnet | The cheapest model that can do each job |
| Agents run one at a time | Avoids stacking usage in parallel |
| Replies capped at ~200 words | Keeps the orchestrator's context small |
| Commands pre-approved in `.claude/settings.json` | Only the exact relative form matches, so agents don't waste turns on denials |
| Data refresh uses no AI | Scheduled loading costs no Claude usage |

## Tech stack

| Layer | Technology |
|---|---|
| **Agents** | Claude Code subagents, `claude -p` for headless runs, Claude Haiku and Sonnet |
| **Data source** | [XM](https://www.xm.com.co) public API |
| **Storage and analytics** | DuckDB 1.4+ (local), Cloudflare D1 (dashboard) |
| **Pipeline** | Python 3.10+, with DuckDB as the only dependency |
| **Scheduling** | macOS launchd, Cloudflare Cron Triggers |
| **Backend** | Cloudflare Workers, TypeScript |
| **Frontend** | Vite, Three.js 0.186, Blender 5.3 (models), Chart.js 4.5, marked + DOMPurify, no UI framework |
| **Security** | Cloudflare Access, JWT verification in the Worker, SHA-256 hashed bearer token |
| **Testing** | Vitest (30 tests) |

**XM metrics in the `core` preset:**

| Metric | Level | Grain | Unit | Meaning |
|---|---|---|---|---|
| `PrecBolsNaci` | System | Hourly | COP/kWh | National spot price |
| `DemaReal` | System | Hourly | kWh | Real demand |
| `Gene` | Plant | Hourly | kWh | Generation per plant |
| `PorcVoluUtilDiar` | System | Daily | Fraction | Reservoir level (useful volume) |
| `AporEner` | System | Daily | kWh | Hydro inflows |
| `AporEnerMediHist` | System | Daily | kWh | Historical-mean inflows |
| `factorEmisionCO2e` | System | Hourly | gCO₂e/kWh | Grid emission factor |

## Project layout

```
.claude/
  agents/                    data-engineer, analyst, reporter, fact-checker
  settings.json              pre-approved commands
  launch.json                local preview server
CLAUDE.md                    orchestrator rules, budget rules, data notes
scripts/
  xm_fetch.py                loads XM data into DuckDB
  query.py                   read-only SQL, 40-row cap
  refresh_daily.sh           daily catch-up (no AI)
  web_bridge.py              polls the dashboard, runs the agents, posts answers
  launchd.sh                 installs the background jobs
reports/                     reports written by the agents
dashboard/
  src/worker/                Worker: API, Access checks, cron refresh, budget
  src/app/                   page: 3D world, panels, charts, Ask
  src/shared/                types shared by both
  blender/                   scripts that build the 3D models
  public/models/             the built models (full and phone)
  migrations/                D1 schema
  wrangler.jsonc             Worker configuration
docs/images/                 README screenshots
data/                        DuckDB, logs, local credentials (git-ignored)
```

## Run it yourself

The bridge and scheduled jobs are macOS-specific (launchd). Agents and scripts run
anywhere Claude Code and Python do.

### 1. Load the data

Requires Python 3.10+ and the Claude desktop app (or the `claude` CLI).

```bash
git clone https://github.com/felipecastro-data/colombia-energy-agents.git
```

```bash
cd colombia-energy-agents
```

```bash
python3 -m venv .venv
```

```bash
.venv/bin/pip install -r requirements.txt
```

```bash
.venv/bin/python scripts/xm_fetch.py --preset core --days 45
```

The database isn't in the repo, so this first load builds it. The core preset took about
20 seconds for roughly 350k rows.

### 2. Ask a question

Open the folder in the Claude desktop app (Code tab) or the CLI and ask something like:

> Write a weekly market brief: spot price trend, demand, hydro vs thermal share, and how
> reservoir levels moved.

The main session follows `CLAUDE.md`, delegates to the agents and writes to `reports/`.
Headless runs work too, which is what the dashboard bridge does:

```bash
claude -p --model haiku "Use the analyst subagent to compare this week's average spot price with last week's."
```

To query the database directly:

```bash
.venv/bin/python scripts/query.py --schema
```

```bash
.venv/bin/python scripts/query.py "SELECT * FROM v_spot_price_daily ORDER BY date DESC LIMIT 7"
```

### 3. Optional: daily data refresh (automatic, no AI)

A launchd job runs `scripts/refresh_daily.sh` once a day: at 10:00, or as soon as the Mac
is on or awake if it missed 10:00. Failed runs retry every 30 minutes.

```bash
sh scripts/launchd.sh install refresh
```

```bash
sh scripts/launchd.sh status
```

```bash
FORCE=1 sh scripts/refresh_daily.sh
```

To remove the job, run `sh scripts/launchd.sh uninstall refresh`. Logs are in
`data/logs/refresh-YYYY-MM-DD.log` (last 30 kept) and
`~/Library/Logs/energy-market-refresh.log`.

Keep the project outside `~/Documents`, `~/Desktop` and `~/Downloads`: macOS blocks
background jobs from those folders ("Operation not permitted").

### 4. Optional: deploy your own dashboard

You need a Cloudflare account and Node 20.19+. The free plan's limits shaped the design.

1. In [`dashboard/wrangler.jsonc`](dashboard/wrangler.jsonc), replace the author's values:
   `database_id` (from `npx wrangler d1 create colombia-energy`), `ACCESS_TEAM_DOMAIN`
   and `ACCESS_AUD`.
2. In Cloudflare Zero Trust, create an **Access application** for the Worker's domain on
   these paths only: `/login`, `/api/ask`, `/api/questions` and `/api/mac`. Give it a policy
   that allows only your email, and a **service token** for the Mac (a Service Auth policy).
   Everything else stays public and read-only.
3. Build, migrate and deploy:

   ```bash
   cd dashboard && npm install && npm test && npm run deploy
   ```

4. Store your email as a Worker secret, from `dashboard/`. Until it is set, the Worker
   returns an error instead of the page:

   ```bash
   npx wrangler secret put OWNER_EMAIL
   ```

5. Pair the Mac, replacing `<worker>` with your Worker's address:

   ```bash
   .venv/bin/python scripts/web_bridge.py pair --url https://<worker>.workers.dev
   ```

   ```bash
   .venv/bin/python scripts/web_bridge.py set-access-token
   ```

   ```bash
   .venv/bin/python scripts/web_bridge.py push-reports
   ```

6. Give background jobs a Claude sign-in, then install the bridge. They can't use the
   desktop app's sign-in, and the terminal CLI's login expires:

   ```bash
   claude setup-token
   ```

   ```bash
   .venv/bin/python scripts/web_bridge.py set-claude-token
   ```

   ```bash
   sh scripts/launchd.sh install bridge
   ```

Run `pair` again to rotate the bearer token.

**Signing in as the owner:** open `/login`. After the Access login you land on the page
with the Ask panel. Everyone else sees the same page read-only, with no sign-in.

**Local development:** create `dashboard/.dev.vars` (git-ignored) with `DEV_AUTH_BYPASS=1`,
which skips Access on localhost only, and `OWNER_EMAIL=owner@example.com`. Run `npm run db:migrate:local` once, then `npm run dev`
(port 8787), and trigger the cron with `curl "http://127.0.0.1:8787/__scheduled"`.

**Changing the 3D models:** edit `dashboard/blender/build_world.py`, then rebuild both files
(needs Blender; about a minute). The site itself doesn't need Blender.

```bash
cd dashboard && blender -b --factory-startup -P blender/build_world.py -- full
```

```bash
cd dashboard && blender -b --factory-startup -P blender/build_world.py -- lite
```

## Security and privacy

- **Public, read-only page.** Anyone can open the dashboard, its market data (public XM
  figures) and the reports. The public never gets the Ask panel, your questions and
  answers, your question budget or when your Mac is online.
- **Two layers for the owner's paths.** Cloudflare Access guards `/login`, `/api/ask`,
  `/api/questions` and `/api/mac`, and the Worker also verifies the Access token
  ([`access.ts`](dashboard/src/worker/access.ts)): asking needs `OWNER_EMAIL`, a Worker
  secret, and the Mac API needs its bearer token too.
- **The Mac can't be told what to run.** `/api/mac` needs the Mac's bearer token, and that
  API can read queued questions and write answers, but never queue one.
- **Credentials stay out of git.** The Worker stores only the SHA-256 of the bearer token.
  The Mac's tokens live in `data/` (owner-only permissions, git-ignored), and local secrets
  in `dashboard/.dev.vars`.
- **Rendered answers are sanitized** with DOMPurify before display.
- **Read-only analysis.** `query.py` opens the database read-only, and the fact-checker
  can't edit reports.
- **No preview URLs.** They're disabled because they would be a second, unprotected way in.

The IDs in `wrangler.jsonc` (D1 database, Access team domain and audience tag) identify
resources but don't grant access to them.

## Known limitations

- **Short history.** 63 days of one dry season isn't enough to draw conclusions about
  seasonality or price drivers.
- **Preliminary data.** The newest days may be incomplete or revised, so the results above
  stop at Oct 31.
- **Little usage data.** Only one question has run through the full dashboard bridge so
  far, so there is no meaningful average for duration or usage.
- **Python scripts have no unit tests.** The 47 tests cover the dashboard's TypeScript.
- **The Ask queue needs the Mac.** Questions wait while it is off or asleep, and the bridge
  is macOS-only.
- **Not financial or trading advice.** This is an independent project, not affiliated with
  XM.

---

## 🏅 Author & Certifications

**Felipe Castro**
Senior Data Engineer @ EPAM Systems

- 🏅 **[DP-700: Microsoft Certified: Fabric Data Engineer Associate](https://learn.microsoft.com/api/credentials/share/en-us/FelipeCastro-8026/96572499DF943EBC?sharingId=13D660F56C1DFFA3)**
- 🏅 **[DP-600: Microsoft Certified: Fabric Analytics Engineer Associate](https://learn.microsoft.com/api/credentials/share/en-us/FelipeCastro-8026/6C5A2F5A8A5864FC?sharingId=13D660F56C1DFFA3)**
- 🏅 **[PL-300: Microsoft Certified: Power BI Data Analyst Associate](https://learn.microsoft.com/api/credentials/share/en-us/FelipeCastro-8026/F853AABE365874B3?sharingId=13D660F56C1DFFA3)**
