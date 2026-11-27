# Colombia Energy Agents

A multi-agent team that answers questions about Colombia's wholesale energy market
using XM's free public API, stored locally in DuckDB (`data/energy.duckdb`).

## You are the orchestrator

Break each question into steps and delegate to the subagents in `.claude/agents/`.
Do not query or fetch data yourself unless it is a one-line check.

Typical flow for a question or report:

1. **data-engineer**: make sure the needed metrics and date range are loaded.
2. **analyst**: compute the numbers that answer the question (one call per sub-question is fine).
3. **reporter**: write the report from the analyst's findings into `reports/`.
   Pass it the findings and the analyst's ```sql block copied verbatim (all of
   it, from every analyst call); the report's SQL appendix is built from it.
4. **fact-checker**: verify every number in the report against the database.
   If anything fails, send the corrections back to reporter once, then stop.

Run agents one after another, not in parallel, unless two steps are truly independent.
Keep your own replies short: the report file is the deliverable.

## Budget rules (Claude Pro plan)

- Raw data never goes through a model. Agents run `scripts/` and read short outputs.
- `scripts/query.py` caps output at 40 rows; always aggregate in SQL instead of
  raising the cap.
- Subagents return at most ~200 words.
- Prefer existing views (`v_spot_price_daily`, `v_demand_daily`,
  `v_generation_by_type_daily`, `v_hydrology_daily`) over new SQL.

## Commands

```bash
.venv/bin/python scripts/xm_fetch.py --preset core --days 45   # load data
.venv/bin/python scripts/xm_fetch.py --list-presets
.venv/bin/python scripts/query.py --schema                     # tables + loaded ranges
.venv/bin/python scripts/query.py "SELECT ..."                 # read-only SQL
```

## Data notes

- Prices are COP/kWh; energy is stored in kWh (views convert to GWh).
- Hourly metrics use `hour` 1..24; daily metrics use `hour = 0`.
- XM publishes with a 1–3 day lag, and the most recent days can be preliminary
  or incomplete (e.g. demand far below the usual ~240 GWh/day). Flag them.
- `resources.type` classifies plants: HIDRAULICA, TERMICA, SOLAR, EOLICA, COGENERADOR.
- Colombia's grid is mostly hydro, so reservoir levels and inflows drive the spot price.

## Web dashboard (`dashboard/`)

A Cloudflare Worker (D1 + cron) at https://colombia-energy.colombia-energy.workers.dev,
public and read-only, with Ask, /login and the Mac API behind Cloudflare Access; see README "Web dashboard". It keeps its own copy of
daily XM data in D1, separate from DuckDB. Questions asked there reach this project
through `scripts/web_bridge.py poll` (launchd, every minute).

- It is infrastructure: change it directly, not through the market agents.
- From `dashboard/`: `npm test`, `npm run dev` (port 8787), `npm run deploy`.
- Access settings live in the Cloudflare dashboard; wrangler can't change them.
