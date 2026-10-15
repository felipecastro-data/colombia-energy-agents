"""Run read-only SQL against the energy DuckDB and print a compact table.

Output is capped (default 40 rows) so an agent never floods its context.

Usage:
    python scripts/query.py --schema
    python scripts/query.py "SELECT * FROM v_spot_price_daily ORDER BY date DESC LIMIT 7"
    python scripts/query.py --max-rows 100 "SELECT ..."
"""

import argparse
import sys
from pathlib import Path

import duckdb

DB_PATH = Path(__file__).resolve().parent.parent / "data" / "energy.duckdb"


def fmt(value):
    if value is None:
        return "NULL"
    if isinstance(value, float):
        return f"{value:,.2f}"
    return str(value)


def print_table(columns, rows, total):
    cells = [[fmt(v) for v in row] for row in rows]
    widths = [max([len(c)] + [len(r[i]) for r in cells]) for i, c in enumerate(columns)]
    print(" | ".join(c.ljust(w) for c, w in zip(columns, widths)))
    print("-+-".join("-" * w for w in widths))
    for r in cells:
        print(" | ".join(v.ljust(w) for v, w in zip(r, widths)))
    if total > len(rows):
        print(f"... {total - len(rows)} more rows not shown (add LIMIT or aggregate)")


def print_schema(con):
    rows = con.execute("""
        SELECT table_name, table_type FROM information_schema.tables
        WHERE table_schema = 'main' ORDER BY table_type, table_name
    """).fetchall()
    for name, kind in rows:
        cols = con.execute(
            "SELECT column_name, data_type FROM information_schema.columns "
            "WHERE table_name = ? ORDER BY ordinal_position", [name]
        ).fetchall()
        label = "view" if kind == "VIEW" else "table"
        print(f"{name} ({label}): " + ", ".join(f"{c} {t}" for c, t in cols))
    loaded = con.execute("""
        SELECT metric_id, entity, min(date), max(date), count(*)
        FROM observations GROUP BY ALL ORDER BY 1, 2
    """).fetchall()
    print("\nloaded data:")
    for m, e, lo, hi, n in loaded:
        print(f"  {m}/{e}: {lo} .. {hi} ({n:,} rows)")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("sql", nargs="?")
    p.add_argument("--schema", action="store_true", help="list tables, views and loaded data")
    p.add_argument("--max-rows", type=int, default=40)
    args = p.parse_args()

    if not DB_PATH.exists():
        sys.exit("no database yet: run scripts/xm_fetch.py --preset core first")
    con = duckdb.connect(str(DB_PATH), read_only=True)

    if args.schema:
        print_schema(con)
        return
    if not args.sql:
        p.error("pass a SQL query or --schema")

    cur = con.execute(args.sql)
    columns = [d[0] for d in cur.description]
    rows = cur.fetchall()
    print_table(columns, rows[: args.max_rows], len(rows))


if __name__ == "__main__":
    main()
