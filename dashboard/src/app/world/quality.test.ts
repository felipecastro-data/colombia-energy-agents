import { describe, expect, it } from "vitest";
import { QualityMeter } from "./quality";

const run = (q: QualityMeter, ms: number, frames: number) => Array.from({ length: frames }, () => q.frame(ms)).filter((t) => t !== null);

describe("QualityMeter", () => {
  it("steps down once per slow window and stops at the lowest tier", () => {
    const q = new QualityMeter(0);
    expect(run(q, 60, 300)).toEqual([1, 2]);
    expect(q.tier).toBe(2);
  });

  it("keeps the tier at 60 fps, at a 30 fps cap, and through hiccups and pauses", () => {
    const q = new QualityMeter(0);
    expect(run(q, 16.7, 120)).toEqual([]);
    expect(run(q, 33.4, 120)).toEqual([]);
    for (let i = 0; i < 120; i++) q.frame(i % 10 ? 16.7 : 90);
    expect(run(q, 5000, 200)).toEqual([]);
    expect(q.tier).toBe(0);
  });
});
