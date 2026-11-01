// Pure formatting and data helpers (no DOM), tested in format.test.ts.

import type { DailyRow } from "../shared/types";

export function fmt(n: number | null | undefined, digits = 0): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "–";
  return Number(n).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** Decimals an axis needs so neighbouring ticks don't print the same label (e.g. 77.1 vs 77.2). */
export function tickDigits(values: number[]): number {
  const step = values.length > 1 ? Math.abs(values[1]! - values[0]!) : 1;
  return step > 0 && step < 1 ? Math.min(2, Math.ceil(-Math.log10(step) - 1e-9)) : 0;
}

export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "never";
  const s = (now - new Date(iso).getTime()) / 1000;
  if (s < 90) return Math.max(1, Math.round(s)) + "s ago";
  if (s < 5400) return Math.round(s / 60) + " min ago";
  if (s < 129600) return Math.round(s / 3600) + " h ago";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function shortDate(d: string): string {
  return new Date(d + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** Index of the latest day whose demand looks complete (XM's newest days can be partial). */
export function latestComplete(rows: DailyRow[]): number {
  const dem = rows.map((r) => r.demand_gwh).filter((x): x is number => x !== null && x > 0).sort((a, b) => a - b);
  const median = dem[Math.floor(dem.length / 2)] ?? 0;
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!;
    if (r.price_avg !== null && (r.demand_gwh ?? 0) >= 0.85 * median) return i;
  }
  return rows.length - 1;
}

/** Days that have any data, limited to the last `days` (0 = all). */
export function windowed(daily: DailyRow[], days: number): DailyRow[] {
  const all = daily.filter((r) => r.price_avg !== null || r.reservoir_pct !== null);
  return days ? all.slice(-days) : all;
}
