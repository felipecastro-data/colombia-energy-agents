// Month figures for the 3D world, its cards and the global panels. Pure (no DOM), tested
// in metrics.test.ts.

import type { DailyRow, NumericColumn } from "../shared/types";
import { latestComplete, windowed } from "./format";

export type Source = "hydro" | "thermal" | "solar" | "wind" | "cogen";

export interface SourceInfo {
  key: Source;
  /** XM plant type, as in MonthPlants.types. */
  type: string;
  col: NumericColumn;
  label: string;
  color: string;
}

export const SOURCES: readonly SourceInfo[] = [
  { key: "hydro", type: "HIDRAULICA", col: "hydro_gwh", label: "Hydro", color: "#3aa0ff" },
  { key: "thermal", type: "TERMICA", col: "thermal_gwh", label: "Thermal", color: "#ff7a59" },
  { key: "solar", type: "SOLAR", col: "solar_gwh", label: "Solar", color: "#f6c445" },
  { key: "wind", type: "EOLICA", col: "wind_gwh", label: "Wind", color: "#b48cff" },
  { key: "cogen", type: "COGENERADOR", col: "cogen_gwh", label: "Cogeneration", color: "#7ee07e" },
];

const GEN_COLS: NumericColumn[] = [...SOURCES.map((s) => s.col), "other_gwh"];
const RENEWABLE: Source[] = ["hydro", "solar", "wind"];

export const monthOf = (date: string) => date.slice(0, 7);

export function monthLabel(month: string): string {
  return new Date(month + "-15T12:00:00").toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

export function prevMonth(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/** Total generation of one day (GWh), or null when XM has none for it yet. */
export function dayGeneration(r: DailyRow): number | null {
  const parts = GEN_COLS.map((c) => r[c]).filter((v): v is number => v !== null);
  return parts.length ? parts.reduce((a, b) => a + b, 0) : null;
}

/**
 * Days XM has published in full, plus the dates of newer days that still look partial
 * (no price yet, or demand far below normal). Totals use only the complete days.
 */
export function completeRows(daily: DailyRow[]): { rows: DailyRow[]; preliminary: string[] } {
  const rows = windowed(daily, 0);
  if (!rows.length) return { rows, preliminary: [] };
  const last = latestComplete(rows);
  return { rows: rows.slice(0, last + 1), preliminary: rows.slice(last + 1).map((r) => r.date) };
}

/** Months with complete data, newest first. */
export function availableMonths(rows: DailyRow[]): string[] {
  return [...new Set(rows.map((r) => monthOf(r.date)))].sort().reverse();
}

/** The current month when it has data yet, else the newest month that has. */
export function defaultMonth(rows: DailyRow[], today: string): string | null {
  const months = availableMonths(rows);
  return months.includes(monthOf(today)) ? monthOf(today) : (months[0] ?? null);
}

export interface DayValue {
  date: string;
  value: number;
}

export interface SourceStats {
  info: SourceInfo;
  gwh: number;
  /** % of total generation. */
  share: number;
  avgDay: number;
  peak: DayValue | null;
  /** Average per day in the previous month, for comparison. */
  prevAvgDay: number | null;
  daily: (number | null)[];
}

export interface MonthStats {
  month: string;
  rows: DailyRow[];
  dates: string[];
  /** Last complete day in the month. */
  through: string | null;
  /** Newer days in this month left out of the totals because they look partial. */
  preliminary: string[];
  gen: number;
  demand: number;
  /** Generation minus demand (GWh): exports, losses and own use. */
  balance: number;
  genDaily: (number | null)[];
  priceAvg: number | null;
  prevPriceAvg: number | null;
  priceLow: DayValue | null;
  priceHigh: DayValue | null;
  peakDemand: DayValue | null;
  renewableShare: number | null;
  /** Generation-weighted grid emission factor, g CO₂e/kWh. */
  co2Factor: number | null;
  /** Estimated grid emissions, tonnes CO₂e. */
  co2Tonnes: number | null;
  sources: Record<Source, SourceStats>;
  otherGwh: number;
  reservoir: { start: number | null; end: number | null; endDate: string | null };
  inflows: { gwh: number; meanGwh: number; pctOfMean: number | null };
}

const sumOf = (v: (number | null)[]) => v.reduce<number>((a, b) => a + (b ?? 0), 0);
const known = (v: (number | null)[]) => v.filter((x): x is number => x !== null);

function extreme(rows: DailyRow[], value: (r: DailyRow) => number | null, pick: "min" | "max"): DayValue | null {
  let best: DayValue | null = null;
  for (const r of rows) {
    const v = value(r);
    if (v === null) continue;
    if (!best || (pick === "max" ? v > best.value : v < best.value)) best = { date: r.date, value: v };
  }
  return best;
}

const average = (v: (number | null)[]) => {
  const k = known(v);
  return k.length ? k.reduce((a, b) => a + b, 0) / k.length : null;
};

/** Month-to-date figures from the complete days of `month`. */
export function monthStats(daily: DailyRow[], month: string): MonthStats {
  const { rows: all, preliminary } = completeRows(daily);
  return statsOf(month, all.filter((r) => monthOf(r.date) === month), all.filter((r) => monthOf(r.date) === prevMonth(month)), preliminary);
}

/** The same figures for one day of the month (`index` into its rows). */
export function dayStats(month: MonthStats, index: number): MonthStats {
  return statsOf(month.month, month.rows.slice(index, index + 1), [], []);
}

/** Where a day's value sits between the lowest (0) and highest (1) of its month. */
export function pace(series: (number | null)[], index: number): number {
  const k = known(series);
  const v = series[index] ?? null;
  const lo = Math.min(...k);
  const hi = Math.max(...k);
  return v === null || hi <= lo ? 0.5 : (v - lo) / (hi - lo);
}

/** Where a price sits between cheap (0) and expensive (1) days, leaving out the extreme 5% at each end. */
export function priceLevel(daily: DailyRow[], price: number | null): number | null {
  const k = known(daily.map((r) => r.price_avg)).sort((a, b) => a - b);
  if (price === null || k.length < 2) return null;
  const lo = k[Math.floor(0.05 * (k.length - 1))]!;
  const hi = k[Math.ceil(0.95 * (k.length - 1))]!;
  return hi > lo ? Math.max(0, Math.min(1, (price - lo) / (hi - lo))) : 0.5;
}

function statsOf(month: string, rows: DailyRow[], prev: DailyRow[], preliminary: string[]): MonthStats {
  const genDaily = rows.map(dayGeneration);
  const gen = sumOf(genDaily);
  const days = rows.length;

  const sources = {} as Record<Source, SourceStats>;
  for (const info of SOURCES) {
    const series = rows.map((r) => r[info.col]);
    const gwh = sumOf(series);
    const prevKnown = known(prev.map((r) => r[info.col]));
    sources[info.key] = {
      info, gwh, daily: series,
      share: gen ? (gwh / gen) * 100 : 0,
      avgDay: days ? gwh / days : 0,
      peak: extreme(rows, (r) => r[info.col], "max"),
      prevAvgDay: prevKnown.length ? prevKnown.reduce((a, b) => a + b, 0) / prevKnown.length : null,
    };
  }

  let co2Gen = 0;
  let co2Tonnes = 0;
  rows.forEach((r, i) => {
    const g = genDaily[i];
    if (r.co2_g_kwh !== null && g !== null && g !== undefined) {
      co2Gen += g;
      co2Tonnes += g * r.co2_g_kwh; // GWh × g/kWh = tonnes
    }
  });

  const res = rows.filter((r) => r.reservoir_pct !== null);
  const inflowDays = rows.filter((r) => r.inflows_gwh !== null && r.inflows_mean_gwh !== null);
  const inflows = sumOf(inflowDays.map((r) => r.inflows_gwh));
  const inflowsMean = sumOf(inflowDays.map((r) => r.inflows_mean_gwh));
  const demand = sumOf(rows.map((r) => r.demand_gwh));

  return {
    month, rows, dates: rows.map((r) => r.date),
    through: rows.at(-1)?.date ?? null,
    preliminary: preliminary.filter((d) => monthOf(d) === month),
    gen, demand, balance: gen - demand, genDaily,
    priceAvg: average(rows.map((r) => r.price_avg)),
    prevPriceAvg: average(prev.map((r) => r.price_avg)),
    priceLow: extreme(rows, (r) => r.price_min, "min"),
    priceHigh: extreme(rows, (r) => r.price_max, "max"),
    peakDemand: extreme(rows, (r) => r.demand_gwh, "max"),
    renewableShare: gen ? (RENEWABLE.reduce((a, k) => a + sources[k].gwh, 0) / gen) * 100 : null,
    co2Factor: co2Gen ? co2Tonnes / co2Gen : null,
    co2Tonnes: co2Gen ? co2Tonnes : null,
    sources,
    otherGwh: sumOf(rows.map((r) => r.other_gwh)),
    reservoir: {
      start: res[0]?.reservoir_pct ?? null,
      end: res.at(-1)?.reservoir_pct ?? null,
      endDate: res.at(-1)?.date ?? null,
    },
    inflows: { gwh: inflows, meanGwh: inflowsMean, pctOfMean: inflowsMean ? (inflows / inflowsMean) * 100 : null },
  };
}

/** Percent change from `base` to `now`, or null when either is missing. */
export function pctChange(now: number | null, base: number | null): number | null {
  return now === null || base === null || base === 0 ? null : ((now - base) / base) * 100;
}
