import { describe, expect, it } from "vitest";
import type { DailyRow } from "../shared/types";
import { availableMonths, completeRows, dayStats, defaultMonth, monthStats, pace, pctChange, prevMonth, priceLevel } from "./metrics";

const day = (date: string, p: Partial<DailyRow> = {}): DailyRow => ({
  date, price_avg: 500, price_min: 300, price_max: 900, demand_gwh: 240,
  hydro_gwh: 150, thermal_gwh: 80, solar_gwh: 15, wind_gwh: 1, cogen_gwh: 2, other_gwh: 2,
  reservoir_pct: 70, inflows_gwh: 200, inflows_mean_gwh: 250, co2_g_kwh: 100, ...p,
});

describe("completeRows", () => {
  it("leaves out the newest days that have no price or partial demand", () => {
    const rows = [day("2026-10-29"), day("2026-10-30", { demand_gwh: 90 }), day("2026-10-31", { price_avg: null })];
    expect(completeRows(rows)).toEqual({ rows: [rows[0]], preliminary: ["2026-10-30", "2026-10-31"] });
  });
});

describe("defaultMonth", () => {
  const rows = [day("2026-09-30"), day("2026-10-01")];
  it("prefers the current month, else the newest month with data", () => {
    expect(availableMonths(rows)).toEqual(["2026-10", "2026-09"]);
    expect(defaultMonth(rows, "2026-10-05")).toBe("2026-10");
    expect(defaultMonth(rows, "2026-11-01")).toBe("2026-10");
    expect(defaultMonth([], "2026-11-01")).toBeNull();
  });
  it("steps back across a year", () => {
    expect(prevMonth("2026-01")).toBe("2025-12");
    expect(prevMonth("2026-11")).toBe("2026-10");
  });
});

describe("monthStats", () => {
  const rows = [
    day("2026-09-30", { hydro_gwh: 100, price_avg: 400 }),
    day("2026-10-01", { price_min: 250, demand_gwh: 230 }),
    day("2026-10-02", { hydro_gwh: 170, price_max: 1200, reservoir_pct: 72, co2_g_kwh: 200 }),
  ];
  const s = monthStats(rows, "2026-10");

  it("totals the month's generation, demand and shares", () => {
    expect(s.dates).toEqual(["2026-10-01", "2026-10-02"]);
    expect(s.gen).toBe(250 + 270);
    expect(s.demand).toBe(470);
    expect(s.balance).toBe(50);
    expect(s.sources.hydro.gwh).toBe(320);
    expect(s.sources.hydro.share).toBeCloseTo((320 / 520) * 100);
    expect(s.sources.hydro.peak).toEqual({ date: "2026-10-02", value: 170 });
    expect(s.sources.hydro.prevAvgDay).toBe(100);
    expect(s.renewableShare).toBeCloseTo(((320 + 30 + 2) / 520) * 100);
  });

  it("weights the CO₂ factor by generation and estimates tonnes", () => {
    expect(s.co2Tonnes).toBe(250 * 100 + 270 * 200);
    expect(s.co2Factor).toBeCloseTo((250 * 100 + 270 * 200) / 520);
  });

  it("reports price extremes, reservoir change and inflows vs the mean", () => {
    expect(s.priceAvg).toBe(500);
    expect(s.prevPriceAvg).toBe(400);
    expect(s.priceLow).toEqual({ date: "2026-10-01", value: 250 });
    expect(s.priceHigh).toEqual({ date: "2026-10-02", value: 1200 });
    expect(s.reservoir).toEqual({ start: 70, end: 72, endDate: "2026-10-02" });
    expect(s.inflows.pctOfMean).toBe(80);
    expect(pctChange(s.priceAvg, s.prevPriceAvg)).toBe(25);
  });
});

describe("the day slider", () => {
  const rows = [400, 500, 600].map((p, i) => day(`2026-10-0${i + 1}`, { price_avg: p, hydro_gwh: 100 + 50 * i }));

  it("narrows the month to one day", () => {
    const s = dayStats(monthStats(rows, "2026-10"), 1);
    expect(s.rows).toEqual([rows[1]]);
    expect(s.sources.hydro.gwh).toBe(150);
  });
  it("places a day between the month's lowest and highest", () => {
    expect(pace([100, 150, 200], 1)).toBe(0.5);
    expect(pace([100, null, 200], 1)).toBe(0.5);
    expect(pace([7, 7], 0)).toBe(0.5);
    expect(pace([], 0)).toBe(0.5);
  });
  it("rates a price from cheap to expensive, clamped, or not at all", () => {
    expect(priceLevel(rows, 500)).toBe(0.5);
    expect(priceLevel(rows, 9999)).toBe(1);
    expect(priceLevel(rows, 1)).toBe(0);
    expect(priceLevel(rows, null)).toBeNull();
    expect(priceLevel(rows.slice(0, 1), 400)).toBeNull();
  });
});
