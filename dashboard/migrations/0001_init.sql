-- One row per day of XM market data, aggregated by the cron refresh (src/worker/xm.ts).
CREATE TABLE daily (
  date TEXT PRIMARY KEY,          -- yyyy-mm-dd
  price_avg REAL, price_min REAL, price_max REAL,   -- COP/kWh
  demand_gwh REAL,
  hydro_gwh REAL, thermal_gwh REAL, solar_gwh REAL, wind_gwh REAL, cogen_gwh REAL, other_gwh REAL,
  reservoir_pct REAL, inflows_gwh REAL, inflows_mean_gwh REAL,
  co2_g_kwh REAL,
  fetched_at TEXT NOT NULL        -- ISO timestamp of the last XM fetch for this day
);

-- Plant code -> type (HIDRAULICA, TERMICA, ...), cached from XM's ListadoRecursos.
CREATE TABLE plants (
  code TEXT PRIMARY KEY,
  type TEXT
);

-- The Ask queue. The Mac bridge (scripts/web_bridge.py) polls it and posts answers.
CREATE TABLE questions (
  id TEXT PRIMARY KEY,
  asked_at TEXT NOT NULL,
  ask_day TEXT NOT NULL,          -- Bogotá date, for the daily budget
  question TEXT NOT NULL,
  mode TEXT NOT NULL,             -- quick | thorough
  units INTEGER NOT NULL,
  status TEXT NOT NULL,           -- queued | running | done | failed
  started_at TEXT, answered_at TEXT,
  answer TEXT, report_name TEXT,
  cost_usd REAL, duration_s INTEGER, session_id TEXT, error TEXT
);
CREATE INDEX questions_status ON questions (status, asked_at);
CREATE INDEX questions_day ON questions (ask_day);

-- Reports written by the agent team (reports/*.md on the Mac).
CREATE TABLE reports (
  name TEXT PRIMARY KEY,
  updated_at TEXT NOT NULL,
  markdown TEXT NOT NULL
);

-- Small key/value state: mac_last_seen, last_refresh, plants_fetched_at.
CREATE TABLE state (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- Refresh log, trimmed to the last 200 rows.
CREATE TABLE log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  action TEXT NOT NULL,
  rows INTEGER,
  status TEXT NOT NULL,
  message TEXT
);
