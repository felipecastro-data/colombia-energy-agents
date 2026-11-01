# Spot price on 2026-10-27: average 556.22 COP/kWh

The average spot price on 2026-10-27 was 556.22 COP/kWh, within a daily range of 393.95 to 1,494.21 COP/kWh. The neighbouring days were close, at 539.65 (2026-10-26) and 532.55 (2026-10-28), and the hourly data matches the daily figure.

## Key numbers

| Measure | COP/kWh |
|---|---|
| Daily average, 2026-10-27 | 556.22 |
| Daily minimum, 2026-10-27 | 393.95 |
| Daily maximum, 2026-10-27 | 1,494.21 |
| Hourly mean, 2026-10-27 (24 of 24 hours) | 556.22 |
| Average, 2026-10-26 | 539.65 |
| Average, 2026-10-28 | 532.55 |

## What it means

- The 2026-10-27 average sits between the two neighbouring days, so the overall price level did not shift sharply that day.
- The spread within the day is wide (393.95 to 1,494.21), so individual hours varied far more than the average suggests.
- Colombia's grid is mostly hydro, so price moves like this usually follow reservoir levels and inflows. This report does not check those inputs.
- Treat 556.22 as provisional. 2026-10-27 is among the most recently loaded days, and XM publishes with a lag.

Data notes: Dates 2026-10-25 to 2026-10-28 queried; focus day 2026-10-27. Source: XM API (PrecBolsNaci, Sistema), via the DuckDB view `v_spot_price_daily` and the hourly `observations` table. Caveat: PrecBolsNaci is loaded through 2026-10-28, so the figures may be preliminary.

## SQL

<details>
<summary>Analyst SQL</summary>

```sql
SELECT * FROM v_spot_price_daily WHERE date = DATE '2026-10-27';
SELECT * FROM v_spot_price_daily ORDER BY date DESC LIMIT 5;
SELECT COUNT(*) AS hours, COUNT(DISTINCT hour) AS distinct_hours, MIN(hour) AS min_hour, MAX(hour) AS max_hour, ROUND(AVG(value),2) AS hourly_avg, ROUND(MIN(value),2) AS hourly_min, ROUND(MAX(value),2) AS hourly_max, MAX(fetched_at) AS last_fetched FROM observations WHERE metric_id='PrecBolsNaci' AND entity='Sistema' AND date=DATE '2026-10-27' AND hour BETWEEN 1 AND 24;
SELECT date, COUNT(*) AS hours_loaded, ROUND(AVG(value),2) AS hourly_avg, MAX(fetched_at) AS last_fetched FROM observations WHERE metric_id='PrecBolsNaci' AND entity='Sistema' AND date >= DATE '2026-10-25' GROUP BY date ORDER BY date;
```

</details>
