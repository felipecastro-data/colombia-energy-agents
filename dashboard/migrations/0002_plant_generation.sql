-- Plant names, and generation per plant per day for the dashboard's plant cards.
ALTER TABLE plants ADD COLUMN name TEXT;

-- One row per day: a JSON object of plant code -> kWh generated that day. One row instead
-- of ~550 keeps each cron run within the free plan's D1 write limits.
CREATE TABLE plant_gen (
  date TEXT PRIMARY KEY,
  gen TEXT NOT NULL
);

-- Reload the plant list now, to get names and upper-cased types.
DELETE FROM state WHERE key = 'plants_fetched_at';
