// Checks aggregateDaily_ (apps_script/Xm.js) against the Mac's DuckDB views.
// Fetches real XM data with curl (Apps Script's UrlFetchApp isn't available here).
//
//   node apps_script/test/xm_test.js 2026-10-14 2026-10-20

const { execFileSync } = require('child_process');
const path = require('path');
const { aggregateDaily_, XM_METRICS } = require('../Xm.js');

const ROOT = path.resolve(__dirname, '../..');
const [start, end] = process.argv.slice(2);
if (!start || !end) throw new Error('usage: xm_test.js START END');

const post = (p, body) =>
  JSON.parse(execFileSync('curl', ['-s', '-m', '60', '-X', 'POST', `https://servapibi.xm.com.co/${p}`,
    '-H', 'Content-Type: application/json', '-d', JSON.stringify(body)], { maxBuffer: 1 << 28 }));

const items = {};
for (const [metric, entity, endpoint] of XM_METRICS) {
  items[metric] = post(endpoint, { MetricId: metric, StartDate: start, EndDate: end, Entity: entity }).Items || [];
}
const types = {};
for (const it of post('lists', { MetricId: 'ListadoRecursos' }).Items) {
  types[it.ListEntities[0].Values.Code] = it.ListEntities[0].Values.Type;
}
const rows = aggregateDaily_(items, types);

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
const duck = JSON.parse(execFileSync(path.join(ROOT, '.venv/bin/python'), ['-c', `
import duckdb, json, sys
con = duckdb.connect(sys.argv[1], read_only=True)
cur = con.execute(sys.argv[2])
cols = [d[0] for d in cur.description]
print(json.dumps([dict(zip(cols, r)) for r in cur.fetchall()]))
`, path.join(ROOT, 'data/energy.duckdb'), sql]).toString());

let failures = 0;
const fields = ['price_avg', 'demand_gwh', 'hydro_gwh', 'thermal_gwh', 'reservoir_pct', 'inflows_gwh'];
for (const d of duck) {
  const a = rows.find((r) => r.date === d.date);
  for (const f of fields) {
    const ok = a && a[f] !== null && Math.abs(a[f] - d[f]) <= Math.max(0.011, Math.abs(d[f]) * 1e-4);
    if (!ok) {
      failures++;
      console.log(`MISMATCH ${d.date} ${f}: apps_script=${a && a[f]} duckdb=${d[f]}`);
    }
  }
}
console.log(`${duck.length} days x ${fields.length} fields compared, ${failures} mismatches`);
console.log('sample row:', JSON.stringify(rows[rows.length - 1]));
process.exit(failures ? 1 : 0);
