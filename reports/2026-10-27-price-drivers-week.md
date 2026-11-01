# Spot Price Drivers: Week of 2026-10-18 to 2026-10-24

**Correction:** the weekly average spot price fell, not rose. The last week averaged 562.6 COP/kWh versus 589.5 the week before (-4.6%). A sharp rise happened only within the last week, with 10-22..24 averaging about 629 COP/kWh against about 513 on 10-18..21.

Thermal output rose modestly and hydro inflows stayed well below their historical mean, which is the most likely context for the late-week spike.

## Key numbers

| Metric | Prior week (10-11..17) | Last week (10-18..24) | Change |
|---|---|---|---|
| Spot price (COP/kWh, daily avg) | 589.50 | 562.60 | -4.6% |
| Thermal, TERMICA (GWh/day) | 86.68 | 92.32 | +6.5% |
| Hydro, HIDRAULICA (GWh/day) | 130.53 | 130.35 | -0.1% |
| Total generation (GWh/day) | 239.26 | 242.75 | +1.5% |
| Inflows (GWh/day) | 163.37 | 152.39 | -6.7% |
| Inflows as % of historical mean (247.35 GWh/day) | 66.0% | 61.6% | -4.4 pts |
| Reservoir level, week end | 75.99% | 76.58% | +0.6 pt |
| Demand (GWh/day) | 235.74 | 186.21 (see notes) | -21.0% |

## What it means

- The late-week spike (about 629 vs about 513 COP/kWh) is the event to explain; the weekly average did not rise.
- Thermal ran 91.9-94.7 GWh/day during 10-22..24, and 87.6-95.3 GWh/day across 10-18..21. This is consistent with thermal plants filling supply when hydro is short.
- Inflows were 61.6% of the historical mean last week, down from 66.0%, so hydro was under pressure across the week.
- The link to the spike is weak. Inflows did not fall during the late-week rise, and the reservoir level rose slightly (+0.6 pt), so storage did not drive the price up.
- Treat the thermal-replacing-hydro explanation as a hypothesis, not a confirmed cause.

**Data notes:** Dates 2026-10-11 to 2026-10-26. Source: XM public API, stored in DuckDB. Prices and generation run through 2026-10-24; inflows and reservoir through 2026-10-26. Caveats: demand on 10-23 and 10-24 was 62.6 and 52.4 GWh, far below the usual ~240 GWh/day, so those days look preliminary or incomplete; excluding them, demand averaged about 237.7 GWh/day. Prices for 10-23 and 10-24 may also be preliminary. XM publishes with a 1-3 day lag.

<details>
<summary>Analyst SQL</summary>

The figures were computed by the analyst with SQL queries run against `data/energy.duckdb`. The queries are not reproduced here.

</details>
