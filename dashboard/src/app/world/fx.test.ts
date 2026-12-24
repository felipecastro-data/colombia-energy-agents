import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { fallTimes, plainWater, waterfall } from "./fx";

// The kit draws textures on a canvas, which tests don't have.
vi.mock("./kit", () => ({ BG: null, canvasTexture: () => null, FADE_GLSL: "0.0", M: {}, softDot: null, TEAL: null }));

const slope: [number, number][] = [[4, 0], [3, 1], [2, 2], [1, 3]];

describe("falling water", () => {
  it("takes longer to reach lower points, and speeds up on the way", () => {
    const t = fallTimes(slope);
    const steps = t.slice(1).map((v, i) => v - t[i]!);
    expect(Math.min(...steps)).toBeGreaterThan(0);
    expect(steps[2]!).toBeLessThan(steps[0]!);
  });
  it("runs from the top of the slope down, not back up", () => {
    const { position, uv } = waterfall(2, slope, [0, 1]).geometry.attributes;
    expect(position!.getY(0)).toBe(4);
    expect(uv!.getY(uv!.count - 1)).toBeGreaterThan(uv!.getY(0));
  });
  it("puts the basin's white water at the upstream edge", () => {
    const geo = plainWater(new THREE.PlaneGeometry(2, 2), 0.2, 1, 1);
    // Turned face up, a plane's first row (uv.y = 1) points to -z: upstream.
    expect([geo.attributes.color!.getY(0), geo.attributes.color!.getY(3)]).toEqual([1, 0]);
  });
});
