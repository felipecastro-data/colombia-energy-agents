"""Fetch Colombian wholesale energy market data from XM's public API into DuckDB.

XM (https://www.xm.com.co) publishes ~140 metrics with no API key. Requests are
limited to 31 days each, so longer ranges are fetched in chunks.

Usage:
    python scripts/xm_fetch.py --preset core --days 60
    python scripts/xm_fetch.py --metric PrecBolsNaci --entity Sistema --start 2026-09-01 --end 2026-10-13
    python scripts/xm_fetch.py --catalog        # refresh the metric catalog
    python scripts/xm_fetch.py --resources      # refresh plant metadata (fuel type, owner...)
    python scripts/xm_fetch.py --list-presets

Output is a short summary only (rows per metric), never the raw data, so it is
cheap for an agent to run.
"""

import argparse
import csv
import json
import os
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import duckdb

API = "https://servapibi.xm.com.co"
DB_PATH = Path(__file__).resolve().parent.parent / "data" / "energy.duckdb"
ENDPOINTS = {
    "HourlyEntities": "hourly",
    "DailyEntities": "daily",
    "MonthlyEntities": "monthly",
}
MAX_DAYS = 31
RECHECK_DAYS = 3  # XM revises its newest days, so --catch-up re-fetches them

# (metric_id, entity) pairs fetched together.
PRESETS = {
    "core": [
        ("PrecBolsNaci", "Sistema"),      # hourly spot price, COP/kWh
        ("DemaReal", "Sistema"),          # hourly real demand, kWh
        ("Gene", "Recurso"),              # hourly generation per plant, kWh
        ("PorcVoluUtilDiar", "Sistema"),  # daily reservoir level, fraction of useful volume
        ("AporEner", "Sistema"),          # daily hydro inflows, kWh
        ("AporEnerMediHist", "Sistema"),  # daily historical-mean inflows, kWh
        ("factorEmisionCO2e", "Sistema"), # hourly grid emission factor, gCO2e/kWh
    ],
    "prices": [
        ("PrecBolsNaci", "Sistema"),
        ("PPPrecBolsNaci", "Sistema"),
        ("PrecEsca", "Sistema"),
    ],
    "hydrology": [
        ("PorcVoluUtilDiar", "Sistema"),
        ("PorcVoluUtilDiar", "Embalse"),
        ("AporEner", "Sistema"),
        ("AporEnerMediHist", "Sistema"),
        ("PorcApor", "Sistema"),
    ],
}

SCHEMA = """
CREATE TABLE IF NOT EXISTS metrics (
    metric_id   VARCHAR,
    entity      VARCHAR,
    type        VARCHAR,
    max_days    INTEGER,
    units       VARCHAR,
    name        VARCHAR,
    description VARCHAR,
    PRIMARY KEY (metric_id, entity)
);
CREATE TABLE IF NOT EXISTS observations (
    metric_id  VARCHAR,
    entity     VARCHAR,
    code       VARCHAR,     -- 'Sistema', a plant code, reservoir, river...
    date       DATE,
    hour       SMALLINT,    -- 1..24 for hourly metrics, 0 for daily/monthly
    value      DOUBLE,
    fetched_at TIMESTAMP,
    PRIMARY KEY (metric_id, entity, code, date, hour)
);
CREATE TABLE IF NOT EXISTS resources (
    code        VARCHAR PRIMARY KEY,
    name        VARCHAR,
    type        VARCHAR,    -- HIDRAULICA, TERMICA, SOLAR, EOLICA, COGENERADOR...
    dispatch    VARCHAR,
    rec_type    VARCHAR,
    company     VARCHAR,
    ener_source VARCHAR,    -- AGUA, GAS, CARBON, RAD SOLAR...
    oper_start  DATE,
    state       VARCHAR
);

CREATE OR REPLACE VIEW v_spot_price_daily AS
SELECT date,
       avg(value) AS avg_cop_kwh,
       min(value) AS min_cop_kwh,
       max(value) AS max_cop_kwh
FROM observations
WHERE metric_id = 'PrecBolsNaci' AND entity = 'Sistema'
GROUP BY date;

CREATE OR REPLACE VIEW v_demand_daily AS
SELECT date, sum(value) / 1e6 AS demand_gwh
FROM observations
WHERE metric_id = 'DemaReal' AND entity = 'Sistema'
GROUP BY date;

CREATE OR REPLACE VIEW v_generation_by_type_daily AS
SELECT o.date,
       coalesce(r.type, 'DESCONOCIDO') AS plant_type,
       sum(o.value) / 1e6 AS generation_gwh
FROM observations o
LEFT JOIN resources r ON r.code = o.code
WHERE o.metric_id = 'Gene' AND o.entity = 'Recurso'
GROUP BY ALL;

CREATE OR REPLACE VIEW v_hydrology_daily AS
SELECT date,
       max(value) FILTER (WHERE metric_id = 'PorcVoluUtilDiar') * 100 AS reservoir_pct,
       max(value) FILTER (WHERE metric_id = 'AporEner') / 1e6 AS inflows_gwh,
       max(value) FILTER (WHERE metric_id = 'AporEnerMediHist') / 1e6 AS inflows_hist_mean_gwh
FROM observations
WHERE entity = 'Sistema'
  AND metric_id IN ('PorcVoluUtilDiar', 'AporEner', 'AporEnerMediHist')
GROUP BY date;
"""


def post(path, body, retries=3):
    req = urllib.request.Request(
        f"{API}/{path}",
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    for attempt in range(retries):
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                return json.load(resp)
        except (urllib.error.URLError, TimeoutError) as exc:
            if attempt == retries - 1:
                raise
            wait = 2 ** attempt
            print(f"  retry in {wait}s after: {exc}", file=sys.stderr)
            time.sleep(wait)


def connect():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    con = duckdb.connect(str(DB_PATH))
    con.execute(SCHEMA)
    return con


def to_float(raw):
    try:
        return float(raw)
    except (TypeError, ValueError):
        return None


def refresh_catalog(con):
    data = post("lists", {"MetricId": "ListadoMetricas"})
    rows = []
    for item in data["Items"]:
        v = item["ListEntities"][0]["Values"]
        rows.append((v["MetricId"], v["Entity"], v["Type"], v.get("MaxDays"),
                     v.get("MetricUnits"), v.get("MetricName"), v.get("MetricDescription")))
    con.executemany("INSERT OR REPLACE INTO metrics VALUES (?, ?, ?, ?, ?, ?, ?)", rows)
    print(f"catalog: {len(rows)} metric/entity pairs")


def refresh_resources(con):
    data = post("lists", {"MetricId": "ListadoRecursos"})
    rows = []
    for item in data["Items"]:
        v = item["ListEntities"][0]["Values"]
        rows.append((v.get("Code"), v.get("Name"), v.get("Type"), v.get("Disp"),
                     v.get("RecType"), v.get("CompanyCode"), v.get("EnerSource"),
                     v.get("OperStartdate") or None, v.get("State")))
    con.executemany("INSERT OR REPLACE INTO resources VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", rows)
    print(f"resources: {len(rows)} plants")


def metric_type(con, metric_id, entity):
    if con.execute("SELECT count(*) FROM metrics").fetchone()[0] == 0:
        refresh_catalog(con)
    row = con.execute(
        "SELECT type FROM metrics WHERE metric_id = ? AND entity = ?", [metric_id, entity]
    ).fetchone()
    if not row:
        sys.exit(f"unknown metric/entity: {metric_id}/{entity} (run with --catalog, then "
                 f"query the metrics table)")
    if row[0] not in ENDPOINTS:
        sys.exit(f"{metric_id}/{entity} is a {row[0]} metric; only hourly/daily/monthly are supported")
    return row[0]


def parse_items(items, mtype):
    """Yield (code, date, hour, value) from an XM response."""
    for item in items:
        day = item["Date"]
        for ent in item.get(mtype, []):
            values = ent.get("Values")
            if mtype == "HourlyEntities":
                code = values.get("code", ent["Id"])
                for h in range(1, 25):
                    val = to_float(values.get(f"Hour{h:02d}"))
                    if val is not None:
                        yield code, day, h, val
            else:
                # Daily/monthly: either {"Id", "Value"} (system level) or
                # {"Id", "Values": {"code", "Value"}} (per entity).
                if values:
                    code, val = values.get("code", ent["Id"]), to_float(values.get("Value"))
                else:
                    code, val = ent["Id"], to_float(ent.get("Value"))
                if val is not None:
                    yield code, day, 0, val


def bulk_upsert(con, rows):
    # executemany inserts row by row and takes minutes for per-plant hourly data;
    # loading through a temporary CSV is orders of magnitude faster.
    with tempfile.NamedTemporaryFile("w", suffix=".csv", newline="", delete=False) as f:
        csv.writer(f).writerows(rows)
        path = f.name
    try:
        con.execute("""
            INSERT OR REPLACE INTO observations
            SELECT * FROM read_csv(?, header = false, columns = {
                'metric_id': 'VARCHAR', 'entity': 'VARCHAR', 'code': 'VARCHAR',
                'date': 'DATE', 'hour': 'SMALLINT', 'value': 'DOUBLE',
                'fetched_at': 'TIMESTAMP'})
        """, [path])
    finally:
        os.unlink(path)


def fetch_metric(con, metric_id, entity, start, end):
    mtype = metric_type(con, metric_id, entity)
    endpoint = ENDPOINTS[mtype]
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    total = 0
    cursor = start
    while cursor <= end:
        chunk_end = min(cursor + timedelta(days=MAX_DAYS - 1), end)
        data = post(endpoint, {
            "MetricId": metric_id,
            "StartDate": cursor.isoformat(),
            "EndDate": chunk_end.isoformat(),
            "Entity": entity,
        })
        rows = [(metric_id, entity, code, day, hour, val, now)
                for code, day, hour, val in parse_items(data.get("Items", []), mtype)]
        if rows:
            bulk_upsert(con, rows)
        total += len(rows)
        cursor = chunk_end + timedelta(days=1)
    print(f"{metric_id}/{entity}: {total} rows for {start} .. {end}")
    return total


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--preset", choices=PRESETS)
    p.add_argument("--metric")
    p.add_argument("--entity", default="Sistema")
    p.add_argument("--start", type=date.fromisoformat)
    p.add_argument("--end", type=date.fromisoformat)
    p.add_argument("--days", type=int, default=30, help="if no --start: fetch the last N days")
    p.add_argument("--catch-up", action="store_true",
                   help="per metric, resume from its last loaded day (re-fetching the newest "
                        f"{RECHECK_DAYS} days, which may have been preliminary); --days applies "
                        "only to metrics with no data yet")
    p.add_argument("--catalog", action="store_true")
    p.add_argument("--resources", action="store_true")
    p.add_argument("--list-presets", action="store_true")
    args = p.parse_args()

    if args.list_presets:
        for name, pairs in PRESETS.items():
            print(f"{name}: " + ", ".join(f"{m}/{e}" for m, e in pairs))
        return

    con = connect()
    if args.catalog:
        refresh_catalog(con)
    if args.resources:
        refresh_resources(con)

    pairs = list(PRESETS[args.preset]) if args.preset else []
    if args.metric:
        pairs.append((args.metric, args.entity))
    if not pairs:
        if not (args.catalog or args.resources):
            p.error("nothing to do: pass --preset, --metric, --catalog or --resources")
        return

    # XM publishes with a lag of a day or two; yesterday is the safe default end.
    end = args.end or date.today() - timedelta(days=1)
    start = args.start or end - timedelta(days=args.days - 1)
    if any(m == "Gene" and e == "Recurso" for m, e in pairs):
        if con.execute("SELECT count(*) FROM resources").fetchone()[0] == 0:
            refresh_resources(con)
    for metric_id, entity in pairs:
        metric_start = start
        if args.catch_up and not args.start:
            last = con.execute(
                "SELECT max(date) FROM observations WHERE metric_id = ? AND entity = ?",
                [metric_id, entity],
            ).fetchone()[0]
            if last:
                metric_start = min(last - timedelta(days=RECHECK_DAYS - 1), end)
        fetch_metric(con, metric_id, entity, metric_start, end)


if __name__ == "__main__":
    main()
