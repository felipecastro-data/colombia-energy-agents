"""Preview apps_script/Dashboard.html locally, without Google.

Builds daily rows from the Mac's DuckDB in the same shape as the "daily" sheet,
injects a fake google.script.run, and serves the page:

    .venv/bin/python apps_script/test/preview.py      # http://127.0.0.1:8765
"""

import http.server
import json
import socketserver
from datetime import datetime, timedelta, timezone
from pathlib import Path

import duckdb

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "data" / "preview"
PORT = 8765

SQL = """
WITH gen AS (
  SELECT date,
    sum(generation_gwh) FILTER (WHERE plant_type = 'HIDRAULICA')  AS hydro_gwh,
    sum(generation_gwh) FILTER (WHERE plant_type = 'TERMICA')     AS thermal_gwh,
    sum(generation_gwh) FILTER (WHERE plant_type = 'SOLAR')       AS solar_gwh,
    sum(generation_gwh) FILTER (WHERE plant_type = 'EOLICA')      AS wind_gwh,
    sum(generation_gwh) FILTER (WHERE plant_type = 'COGENERADOR') AS cogen_gwh,
    coalesce(sum(generation_gwh) FILTER (WHERE plant_type NOT IN
      ('HIDRAULICA','TERMICA','SOLAR','EOLICA','COGENERADOR')), 0) AS other_gwh
  FROM v_generation_by_type_daily GROUP BY date
), co2 AS (
  SELECT date, avg(value) AS co2_g_kwh FROM observations
  WHERE metric_id = 'factorEmisionCO2e' GROUP BY date
)
SELECT h.date::VARCHAR AS date, p.avg_cop_kwh AS price_avg, p.min_cop_kwh AS price_min,
       p.max_cop_kwh AS price_max, d.demand_gwh, g.hydro_gwh, g.thermal_gwh, g.solar_gwh,
       g.wind_gwh, g.cogen_gwh, g.other_gwh, h.reservoir_pct, h.inflows_gwh,
       h.inflows_hist_mean_gwh AS inflows_mean_gwh, c.co2_g_kwh
FROM v_hydrology_daily h
LEFT JOIN v_spot_price_daily p USING (date)
LEFT JOIN v_demand_daily d USING (date)
LEFT JOIN gen g USING (date)
LEFT JOIN co2 c USING (date)
ORDER BY date
"""


def build():
    con = duckdb.connect(str(ROOT / "data" / "energy.duckdb"), read_only=True)
    cur = con.execute(SQL)
    cols = [c[0] for c in cur.description]
    daily = [dict(zip(cols, r)) for r in cur.fetchall()]
    now = datetime.now(timezone.utc)
    iso = lambda dt: dt.isoformat().replace("+00:00", "Z")
    reports = sorted((ROOT / "reports").glob("*.md"))
    data = {
        "daily": daily,
        "mac": {"paired": True, "last_seen": iso(now - timedelta(seconds=40))},
        "last_refresh": iso(now - timedelta(hours=3)),
        "reports": [{"name": r.stem} for r in reports],
        "report_bodies": {r.stem: r.read_text() for r in reports},
        "questions": [
            {"id": "a1", "asked_at": iso(now - timedelta(minutes=2)), "status": "running", "mode": "quick",
             "question": "How did thermal generation change this month?"},
            {"id": "a0", "asked_at": iso(now - timedelta(hours=5)), "status": "done", "mode": "thorough",
             "question": "Why did the spot price rise in early October?",
             "answer": "Inflows fell to **53%** of the historical mean and reservoirs dropped 1.3 pp, so "
                       "thermal plants filled the gap and the spot price rose **28%** over the week.",
             "report_name": reports[0].stem if reports else "", "cost_usd": 0.66, "duration_s": 298},
        ],
    }
    mock = """
window.__DATA = %s;
window.google = { script: { get run() {
  let ok = () => {}, fail = () => {};
  const api = {
    getDashboard: () => window.__DATA,
    getQuestions: () => ({ questions: window.__DATA.questions, mac: window.__DATA.mac }),
    ask: (q, mode) => { const x = { id: String(Date.now()), asked_at: new Date().toISOString(),
      question: q, mode, status: 'queued' }; window.__DATA.questions.unshift(x); return x; },
    getReport: (n) => ({ name: n, markdown: window.__DATA.report_bodies[n] }),
    runSetup: () => ({ ok: true }),
  };
  const proxy = new Proxy({}, { get: (_, name) => {
    if (name === 'withSuccessHandler') return (f) => ((ok = f), proxy);
    if (name === 'withFailureHandler') return (f) => ((fail = f), proxy);
    return (...args) => setTimeout(() => { try { ok(api[name](...args)); } catch (e) { fail(e); } }, 150);
  } });
  return proxy;
} } };
""" % json.dumps(data, default=str)
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "mock.js").write_text(mock)
    html = (ROOT / "apps_script" / "Dashboard.html").read_text()
    html = html.replace("<style>", '<script src="mock.js"></script>\n<style>', 1)
    (OUT / "index.html").write_text(html)
    print(f"{len(daily)} days -> {OUT}/index.html")


def serve():
    handler = lambda *a, **k: http.server.SimpleHTTPRequestHandler(*a, directory=str(OUT), **k)
    with socketserver.TCPServer(("127.0.0.1", PORT), handler) as httpd:
        print(f"preview on http://127.0.0.1:{PORT}")
        httpd.serve_forever()


if __name__ == "__main__":
    build()
    serve()
