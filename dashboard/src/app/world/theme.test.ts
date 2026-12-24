import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { applyDay, daySurface } from "./theme";

const hue = (c: THREE.Color) => c.getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace).h;

describe("daySurface", () => {
  it("turns teal blue and keeps natural colors", () => {
    expect(daySurface(new THREE.Color(0x7a9a4c)).getHex()).toBe(0x7a9a4c);
    expect(hue(daySurface(new THREE.Color(0x0c8c78)))).toBeCloseTo(0.62, 2);
  });
});

describe("applyDay", () => {
  it("recolors by day and restores the night values exactly", () => {
    const solid = new THREE.MeshStandardMaterial({ color: 0x0c8c78, emissive: 0x19d4b4, emissiveIntensity: 2 });
    const glow = new THREE.MeshBasicMaterial({ color: 0x19d4b4, blending: THREE.AdditiveBlending });
    const shader = new THREE.ShaderMaterial({ blending: THREE.AdditiveBlending });
    const scene = new THREE.Scene();
    for (const m of [solid, glow, shader]) scene.add(new THREE.Mesh(new THREE.BufferGeometry(), m));

    applyDay(scene, true);
    expect(hue(solid.color)).toBeCloseTo(0.62, 2);
    expect(hue(solid.emissive)).toBeCloseTo(0.62, 1);
    expect(solid.emissiveIntensity).toBe(1);
    expect(glow.blending).toBe(THREE.NormalBlending);
    expect(shader.blending).toBe(THREE.AdditiveBlending); // only shaders marked dayBlend switch

    applyDay(scene, false);
    expect(solid.color.getHex()).toBe(0x0c8c78);
    expect(solid.emissive.getHex()).toBe(0x19d4b4);
    expect(solid.emissiveIntensity).toBe(2);
    expect(glow.blending).toBe(THREE.AdditiveBlending);
  });

  it("skips the Blender models' materials", () => {
    const glow = new THREE.MeshStandardMaterial({ emissive: 0x19d4b4 });
    glow.userData.surface = true;
    applyDay(new THREE.Mesh(new THREE.BufferGeometry(), glow), true);
    expect(glow.emissive.getHex()).toBe(0x19d4b4);
  });

  it("leaves the shared background uniform to the caller", () => {
    const bg = new THREE.Color(0xe8edf5); // already the day color when the page opens by day
    const floor = new THREE.ShaderMaterial({ uniforms: { uBg: { value: bg } } });
    const scene = new THREE.Scene();
    scene.add(new THREE.Mesh(new THREE.BufferGeometry(), floor));
    applyDay(scene, true);
    bg.set(0x15171a); // the caller switches to night...
    applyDay(scene, false);
    expect(bg.getHex()).toBe(0x15171a); // ...and applyDay must not restore the day color
  });
});
