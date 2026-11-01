import { describe, expect, it } from "vitest";
import type { DailyRow } from "../shared/types";
import { ago, fmt, latestComplete, tickDigits, windowed } from "./format";

const row = (date: string, price: number | null, demand: number | null, reservoir: number | null = 70) =>
  ({ date, price_avg: price, demand_gwh: demand, reservoir_pct: reservoir }) as DailyRow;

describe("fmt", () => {
  it("formats numbers and blanks", () => {
    expect(fmt(1234.567, 1)).toBe("1,234.6");
    expect(fmt(null)).toBe("–");
  });
});

describe("tickDigits", () => {
  it("adds decimals only when ticks are closer than 1 apart", () => {
    expect(tickDigits([200, 400, 600])).toBe(0);
    expect(tickDigits([77, 78])).toBe(0);
    expect(tickDigits([77.0, 77.1, 77.2])).toBe(1);
    expect(tickDigits([77.0, 77.05])).toBe(2);
    expect(tickDigits([77])).toBe(0);
  });
});

describe("ago", () => {
  it("describes recent times", () => {
    const now = Date.parse("2026-11-01T12:00:00Z");
    expect(ago("2026-11-01T11:59:30Z", now)).toBe("30s ago");
    expect(ago("2026-11-01T11:00:00Z", now)).toBe("60 min ago");
    expect(ago(null, now)).toBe("never");
  });
});

describe("latestComplete", () => {
  it("skips partial newest days", () => {
    const rows = [row("a", 500, 240), row("b", 510, 242), row("c", 520, 238), row("d", 530, 120), row("e", null, null)];
    expect(latestComplete(rows)).toBe(2);
  });
});

describe("windowed", () => {
  it("drops empty days and keeps the last N", () => {
    const rows = [row("a", 1, 1), row("b", null, null, null), row("c", 1, 1), row("d", 1, 1)];
    expect(windowed(rows, 2).map((r) => r.date)).toEqual(["c", "d"]);
    expect(windowed(rows, 0).map((r) => r.date)).toEqual(["a", "c", "d"]);
  });
});
