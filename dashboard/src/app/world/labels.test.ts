import { describe, expect, it } from "vitest";
import { nonOverlapping } from "./labels";

describe("nonOverlapping", () => {
  it("hides a later box that overlaps an earlier shown one", () => {
    const boxes = [
      { x: 0, y: 0, w: 100, h: 20 },
      { x: 50, y: 10, w: 100, h: 20 }, // overlaps the first: hidden
      { x: 0, y: 40, w: 100, h: 20 }, // clear of the first
      { x: 120, y: 15, w: 50, h: 20 }, // overlaps only the hidden box: shown
    ];
    expect(nonOverlapping(boxes)).toEqual([true, false, true, true]);
  });
});
