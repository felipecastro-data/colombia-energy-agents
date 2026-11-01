# Spot Price Week: 18 to 24 October 2026

Over the last 7 complete days (2026-10-18 to 2026-10-24), the average daily spot price was 562.56 COP/kWh. The highest daily average was 656.94 COP/kWh on 2026-10-23.

## Key numbers

| Metric | Value |
|---|---|
| Mean of the 7 daily average spot prices | 562.56 COP/kWh |
| Highest daily average | 656.94 COP/kWh (2026-10-23) |
| Daily averages, 10-18 to 10-24 | 487.90, 524.28, 550.31, 488.29, 621.48, 656.94, 608.71 COP/kWh |
| Daily maximum, 10-22 | 1,179.44 COP/kWh |
| Daily maximum, 10-23 | 1,214.09 COP/kWh |

## What it means

- The week's average was 562.56 COP/kWh, but prices rose sharply toward the end of the period, from 487.90 on 10-18 to 656.94 on 10-23.
- Daily averages hid large intraday swings. On 10-22 and 10-23 the peak prices reached 1,179.44 and 1,214.09 COP/kWh, roughly double the daily averages.
- The 562.56 figure is a simple average of daily averages. XM volume data was not available here, so a volume-weighted average is not shown.
- 10-23 and 10-24 are among the most recently loaded days, so their figures may be revised.

## Data notes

Date range: 2026-10-18 to 2026-10-24 (7 days). Source: XM API, loaded into DuckDB (`v_spot_price_daily`). Caveats: the mean is unweighted (no volume column); 10-23 and 10-24 are recent and may be preliminary; XM publishes with a 1 to 3 day lag.

<details>
<summary>Analyst SQL</summary>

```sql
-- Daily spot price stats (avg/min/max COP/kWh) for the 7 complete days 2026-10-18 to 2026-10-24
SELECT date, avg_cop_kwh, min_cop_kwh, max_cop_kwh
FROM v_spot_price_daily
WHERE date BETWEEN '2026-10-18' AND '2026-10-24'
ORDER BY date;

-- Mean of the 7 daily averages, day count, max daily average and its date
SELECT ROUND(AVG(avg_cop_kwh),2) AS mean_of_daily_avgs,
       COUNT(*) AS n_days,
       MAX(avg_cop_kwh) AS max_daily_avg,
       ARG_MAX(date, avg_cop_kwh) AS max_date
FROM v_spot_price_daily
WHERE date BETWEEN '2026-10-18' AND '2026-10-24';
```

</details>
