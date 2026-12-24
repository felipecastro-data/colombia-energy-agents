// Automatic quality: starts from what the device looks like, then steps down if it can't
// keep up. It never steps back up, so the picture doesn't flicker between levels.

/** 0 = full; 1 = less resolution; 2 = lower still, without bloom. */
export type Tier = 0 | 1 | 2;

/** Slower than ~26 fps. Phones in low-power mode cap pages at 30 fps, which is fine. */
const SLOW_MS = 38;
/** Frames per measurement. */
const WINDOW = 60;

/** Watches frame times and returns a lower tier when a whole window ran slow. */
export class QualityMeter {
  private times: number[] = [];

  constructor(public tier: Tier) {}

  /** Call once per drawn frame. Returns the new tier when it changes, else null. */
  frame(ms: number): Tier | null {
    if (this.tier === 2 || ms > 500) return null; // a long gap is a paused tab, not a slow frame
    this.times.push(ms);
    if (this.times.length < WINDOW) return null;
    const median = this.times.sort((a, b) => a - b)[WINDOW / 2]!;
    this.times = [];
    if (median <= SLOW_MS) return null;
    this.tier = (this.tier + 1) as Tier;
    return this.tier;
  }
}
