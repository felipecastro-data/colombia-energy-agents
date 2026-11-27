// Keeps world labels from piling up: when two overlap, the one later in the list is hidden.

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** For boxes in priority order, which ones to show so no two shown boxes overlap. */
export function nonOverlapping(boxes: Box[]): boolean[] {
  const shown: Box[] = [];
  return boxes.map((b) => {
    const hit = shown.some((s) => b.x < s.x + s.w && s.x < b.x + b.w && b.y < s.y + s.h && s.y < b.y + b.h);
    if (!hit) shown.push(b);
    return !hit;
  });
}
