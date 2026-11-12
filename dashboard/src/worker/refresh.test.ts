import { describe, expect, it } from "vitest";
import { BACKFILL_DAYS, pickWork, REVISE_DAYS } from "./refresh.ts";
import { addDays } from "./time.ts";

// 2026-11-01 15:00 UTC = 10:00 in Bogotá, so "yesterday" is 2026-10-31.
const NOW = new Date("2026-11-01T15:00:00Z");
const FRESH = "2026-11-01T14:00:00Z";
const OLD = "2026-11-01T01:00:00Z";
const PLANTS = "2026-10-30T00:00:00Z";

function stored(fetchedAt: (date: string) => string) {
  const m = new Map<string, string>();
  for (let i = 0; i < BACKFILL_DAYS; i++) {
    const d = addDays("2026-10-31", -i);
    m.set(d, fetchedAt(d));
  }
  return m;
}

describe("pickWork", () => {
  it("refreshes the plant list first, and again after a week", () => {
    expect(pickWork(NOW, new Map(), null)).toEqual({ kind: "plants" });
    expect(pickWork(NOW, new Map(), "2026-10-20T00:00:00Z")).toEqual({ kind: "plants" });
  });

  it("fetches missing days newest first", () => {
    const m = stored(() => FRESH);
    m.delete("2026-10-31");
    m.delete("2026-08-01");
    expect(pickWork(NOW, m, PLANTS)).toEqual({ kind: "day", date: "2026-10-31" });
    m.set("2026-10-31", FRESH);
    expect(pickWork(NOW, m, PLANTS)).toEqual({ kind: "day", date: "2026-08-01" });
  });

  it("uses the Bogotá date, not UTC", () => {
    // 03:00 UTC on Nov 1 is still Oct 31 in Bogotá, so yesterday is Oct 30.
    expect(pickWork(new Date("2026-11-01T03:00:00Z"), new Map(), PLANTS)).toEqual({ kind: "day", date: "2026-10-30" });
  });

  it("re-fetches the stalest of the last few days once everything is stored", () => {
    const m = stored(() => FRESH);
    expect(pickWork(NOW, m, PLANTS)).toBeNull();
    m.set("2026-10-29", OLD);
    m.set("2026-10-30", "2026-11-01T02:00:00Z");
    expect(pickWork(NOW, m, PLANTS)).toEqual({ kind: "day", date: "2026-10-29" });
  });

  it("leaves older days alone", () => {
    const oldest = addDays("2026-10-31", 1 - REVISE_DAYS);
    const m = stored((d) => (d < oldest ? OLD : FRESH));
    expect(pickWork(NOW, m, PLANTS)).toBeNull();
    m.set(oldest, OLD);
    expect(pickWork(NOW, m, PLANTS)).toEqual({ kind: "day", date: oldest });
    m.set(oldest, FRESH);
    expect(pickWork(NOW, m, PLANTS)).toBeNull();
  });
});
