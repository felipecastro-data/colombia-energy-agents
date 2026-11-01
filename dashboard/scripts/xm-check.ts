// Checks aggregateDaily (src/worker/xm.ts) against the Mac's DuckDB views, using live XM data.
//
//   npm run check:xm -- 2026-10-14 2026-10-20     (at most 31 days)

import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { aggregateDaily, fetchPlants, xmPost, XM_METRICS } from "../src/worker/xm.ts";
import type { XmItem, XmItems } from "../src/worker/xm.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const [start, end] = process.argv.slice(2);
if (!start || !end) throw new Error("usage: xm-check.ts START END");

const items: XmItems = {};
for (const [metric, entity, endpoint] of XM_METRICS) {
  items[metric] = (await xmPost<{ Items?: XmItem[] }>(endpoint, { MetricId: metric, StartDate: start, EndDate: end, Entity: entity })).Items ?? [];
}
const plants = await fetchPlants();
const rows = aggregateDaily(items, Object.fromEntries(Object.entries(plants).map(([code, p]) => [code, p.type])));

const sql = `
  SELECT p.date::VARCHAR AS date, round(p.avg_cop_kwh, 2) AS price_avg, round(d.demand_gwh, 3) AS demand_gwh,
         round(sum(g.generation_gwh) FILTER (WHERE g.plant_type = 'HIDRAULICA'), 3) AS hydro_gwh,
         round(sum(g.generation_gwh) FILTER (WHERE g.plant_type = 'TERMICA'), 3) AS thermal_gwh,
         round(h.reservoir_pct, 2) AS reservoir_pct, round(h.inflows_gwh, 3) AS inflows_gwh
  FROM v_spot_price_daily p
  JOIN v_demand_daily d USING (date)
  JOIN v_generation_by_type_daily g USING (date)
  LEFT JOIN v_hydrology_daily h USING (date)
  WHERE date BETWEEN '${start}' AND '${end}'
  GROUP BY ALL ORDER BY date`;
const duck = JSON.parse(execFileSync(resolve(ROOT, ".venv/bin/python"), ["-c", `
import duckdb, json, sys
con = duckdb.connect(sys.argv[1], read_only=True)
cur = con.execute(sys.argv[2])
cols = [d[0] for d in cur.description]
print(json.dumps([dict(zip(cols, r)) for r in cur.fetchall()]))
`, resolve(ROOT, "data/energy.duckdb"), sql]).toString()) as Record<string, number | string>[];

const fields = ["price_avg", "demand_gwh", "hydro_gwh", "thermal_gwh", "reservoir_pct", "inflows_gwh"] as const;
let failures = 0;
for (const d of duck) {
  const a = rows.find((r) => r.date === d.date);
  for (const f of fields) {
    const want = Number(d[f]);
    const got = a?.[f] ?? null;
    if (got === null || Math.abs(got - want) > Math.max(0.011, Math.abs(want) * 1e-4)) {
      failures++;
      console.log(`MISMATCH ${d.date} ${f}: worker=${got} duckdb=${want}`);
    }
  }
}
console.log(`${duck.length} days x ${fields.length} fields compared, ${failures} mismatches`);
console.log("sample row:", JSON.stringify(rows.at(-1)));
process.exit(failures ? 1 : 0);
