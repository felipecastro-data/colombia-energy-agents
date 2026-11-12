/**
 * Cron refresh of the `daily` table. The free Workers plan allows ~10 ms of CPU per run,
 * so each run does one unit of work: refresh the plant list, or fetch one day from XM.
 * Runs every 10 minutes, so a full backfill of BACKFILL_DAYS takes under a day, and once
 * caught up most runs only read D1.
 */

import { DAILY_COLUMNS } from "../shared/types.ts";
import type { DailyRow } from "../shared/types.ts";
import { aggregateDaily, emptyRow, fetchDay, fetchPlants, plantGeneration } from "./xm.ts";
import type { PlantTypes } from "./xm.ts";
import { addDays, bogotaDate } from "./time.ts";

export const BACKFILL_DAYS = 120;
/**
 * XM revises recent days, so re-fetch these. Its first DemaReal for a day is partial
 * (~60 of ~240 GWh) and the full figure lands about 5 days later, so 4 days froze
 * November at the partial value and the page hid it as preliminary.
 */
export const REVISE_DAYS = 10;
const REVISE_AFTER_MS = 6 * 3600 * 1000;
const PLANTS_MAX_AGE_MS = 7 * 86400 * 1000;

export type Work = { kind: "plants" } | { kind: "day"; date: string } | null;

/**
 * What the next run should do, given the days already stored (date -> fetched_at).
 * Priority: stale plant list, then missing days (newest first), then recent days that
 * XM may have revised (least recently fetched first).
 */
export function pickWork(now: Date, stored: Map<string, string>, plantsFetchedAt: string | null): Work {
  if (!plantsFetchedAt || now.getTime() - Date.parse(plantsFetchedAt) > PLANTS_MAX_AGE_MS) {
    return { kind: "plants" };
  }
  const end = addDays(bogotaDate(now), -1);
  for (let i = 0; i < BACKFILL_DAYS; i++) {
    const date = addDays(end, -i);
    if (!stored.has(date)) return { kind: "day", date };
  }
  let stalest: { date: string; at: number } | null = null;
  for (let i = 0; i < REVISE_DAYS; i++) {
    const date = addDays(end, -i);
    const at = Date.parse(stored.get(date) ?? "");
    if (now.getTime() - at > REVISE_AFTER_MS && (!stalest || at < stalest.at)) stalest = { date, at };
  }
  return stalest ? { kind: "day", date: stalest.date } : null;
}

export async function setState(db: D1Database, key: string, value: string) {
  await db.prepare("INSERT INTO state (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?2")
    .bind(key, value).run();
}

export async function getState(db: D1Database, key: string): Promise<string | null> {
  return (await db.prepare("SELECT value FROM state WHERE key = ?1").bind(key).first<string>("value")) ?? null;
}

async function log(db: D1Database, action: string, rows: number, status: string, message = "") {
  await db.batch([
    db.prepare("INSERT INTO log (at, action, rows, status, message) VALUES (?1, ?2, ?3, ?4, ?5)")
      .bind(new Date().toISOString(), action, rows, status, message),
    db.prepare("DELETE FROM log WHERE id <= (SELECT max(id) - 200 FROM log)"),
  ]);
}

function upsertDaily(db: D1Database, row: DailyRow, fetchedAt: string) {
  const cols = [...DAILY_COLUMNS, "fetched_at"];
  const sets = cols.slice(1).map((c) => `${c} = excluded.${c}`).join(", ");
  return db
    .prepare(`INSERT INTO daily (${cols.join(", ")}) VALUES (${cols.map((_, i) => `?${i + 1}`).join(", ")})
              ON CONFLICT (date) DO UPDATE SET ${sets}`)
    .bind(...DAILY_COLUMNS.map((c) => row[c]), fetchedAt);
}

/** Do one unit of refresh work. Returns what was done, for logs and tests. */
export async function refreshOnce(db: D1Database, now = new Date()): Promise<Work> {
  const start = addDays(bogotaDate(now), -BACKFILL_DAYS - 1);
  // A day without its per-plant row counts as missing, so days stored before plant_gen
  // existed are fetched again.
  const { results } = await db.prepare(
    "SELECT d.date, d.fetched_at FROM daily d JOIN plant_gen p ON p.date = d.date WHERE d.date >= ?1",
  ).bind(start).all<{ date: string; fetched_at: string }>();
  const work = pickWork(now, new Map(results.map((r) => [r.date, r.fetched_at])), await getState(db, "plants_fetched_at"));
  if (!work) return null;
  try {
    if (work.kind === "plants") {
      const plants = await fetchPlants();
      const codes = Object.keys(plants);
      if (!codes.length) throw new Error("XM returned no plants");
      // One statement for all plants: the free plan allows only 50 D1 queries per run.
      await db.batch([
        db.prepare("DELETE FROM plants"),
        db.prepare(
          "INSERT INTO plants (code, type, name) " +
            "SELECT key, json_extract(value, '$.type'), json_extract(value, '$.name') FROM json_each(?1)",
        ).bind(JSON.stringify(plants)),
      ]);
      await setState(db, "plants_fetched_at", now.toISOString());
      await log(db, "plants", codes.length, "ok");
    } else {
      const items = await fetchDay(work.date);
      const plants = await db.prepare("SELECT code, type FROM plants").all<{ code: string; type: string }>();
      const types: PlantTypes = Object.fromEntries(plants.results.map((p) => [p.code, p.type]));
      const row = aggregateDaily(items, types).find((r) => r.date === work.date) ?? emptyRow(work.date);
      await db.batch([
        upsertDaily(db, row, now.toISOString()),
        db.prepare("INSERT INTO plant_gen (date, gen) VALUES (?1, ?2) ON CONFLICT (date) DO UPDATE SET gen = ?2")
          .bind(work.date, JSON.stringify(plantGeneration(items, work.date))),
      ]);
      await setState(db, "last_refresh", now.toISOString());
      await log(db, "day", 1, "ok", work.date + (row.price_avg === null ? " (no price yet)" : ""));
    }
  } catch (err) {
    await log(db, work.kind, 0, "failed", `${work.kind === "day" ? work.date + ": " : ""}${String(err)}`.slice(0, 500));
    throw err;
  }
  return work;
}
