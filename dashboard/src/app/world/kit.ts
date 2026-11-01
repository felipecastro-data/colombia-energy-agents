// Shared materials, textures and geometry helpers for the 3D world. Static parts of each
// facility are merged into one mesh per material (Kit) to keep draw calls low on phones.

import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

export const TEAL = new THREE.Color(0x19d4b4);
export const BG = new THREE.Color(0x15171a);

const std = (color: number, roughness = 0.7, metalness = 0.05, extra: THREE.MeshStandardMaterialParameters = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });

export const M = {
  slab: std(0x24272b, 0.92),
  slabTop: std(0x2b2f34, 0.85),
  white: std(0xd3d7dd, 0.62),
  light: std(0xb4bac2, 0.66),
  grey: std(0x7d848d, 0.6, 0.15),
  dark: std(0x3a3f45, 0.55, 0.2),
  metal: std(0x9ea6af, 0.35, 0.6),
  glass: std(0x1b2a33, 0.15, 0.4, { emissive: 0x0b3d40, emissiveIntensity: 0.6 }),
  rock: std(0x4a4f55, 0.95),
  concrete: std(0xa9adb3, 0.8),
  teal: std(0x0a3530, 0.4, 0, { emissive: TEAL, emissiveIntensity: 1.9 }),
  tealSoft: std(0x0a3530, 0.4, 0, { emissive: TEAL, emissiveIntensity: 0.9 }),
  white_glow: std(0xffffff, 0.3, 0, { emissive: 0xffffff, emissiveIntensity: 1.6 }),
  red: std(0x400000, 0.4, 0, { emissive: 0xff3b30, emissiveIntensity: 3 }),
  cable: std(0x33373c, 0.6, 0.3),
  leaf: std(0x3f5a52, 0.9),
  leafDark: std(0x2f4640, 0.9),
  trunk: std(0x4b4540, 0.9),
  coal: std(0x202326, 0.95),
  pad: std(0x2f3338, 0.7),
  bagasse: std(0x7a7363, 0.98),
};

/** Matrix from position, Euler rotation (radians) and scale. */
export function tf(p: [number, number, number] = [0, 0, 0], r: [number, number, number] = [0, 0, 0], s: [number, number, number] = [1, 1, 1]) {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(...p),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(...r)),
    new THREE.Vector3(...s),
  );
}

/** Collects static geometry per material and merges it into one mesh per material. */
export class Kit {
  private parts = new Map<THREE.Material, THREE.BufferGeometry[]>();

  add(geo: THREE.BufferGeometry, material: THREE.Material, m: THREE.Matrix4 = new THREE.Matrix4()) {
    let g = geo.index ? geo.toNonIndexed() : geo.clone();
    g.applyMatrix4(m);
    for (const name of Object.keys(g.attributes)) if (!["position", "normal", "uv"].includes(name)) g.deleteAttribute(name);
    if (!g.attributes.uv) g = withUv(g);
    const list = this.parts.get(material) ?? [];
    list.push(g);
    this.parts.set(material, list);
    return this;
  }

  /** Box resting on y (its bottom at p[1]). */
  box(w: number, h: number, d: number, material: THREE.Material, p: [number, number, number], ry = 0) {
    return this.add(new THREE.BoxGeometry(w, h, d), material, tf([p[0], p[1] + h / 2, p[2]], [0, ry, 0]));
  }

  /** Vertical cylinder resting on y. */
  cyl(rTop: number, rBottom: number, h: number, material: THREE.Material, p: [number, number, number], seg = 24) {
    return this.add(new THREE.CylinderGeometry(rTop, rBottom, h, seg), material, tf([p[0], p[1] + h / 2, p[2]]));
  }

  /** Horizontal pipe from a to b. */
  pipe(a: THREE.Vector3, b: THREE.Vector3, r: number, material: THREE.Material) {
    const len = a.distanceTo(b);
    const g = new THREE.CylinderGeometry(r, r, len, 10);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
    return this.add(g, material, new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1)));
  }

  build(shadows = true): THREE.Group {
    const group = new THREE.Group();
    for (const [material, geos] of this.parts) {
      const mesh = new THREE.Mesh(mergeGeometries(geos), material);
      mesh.castShadow = shadows;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    this.parts.clear();
    return group;
  }
}

function withUv(g: THREE.BufferGeometry) {
  const n = g.attributes.position!.count;
  g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  return g;
}

export const rounded = (w: number, h: number, d: number, r = 0.25) => new RoundedBoxGeometry(w, h, d, 3, r);

/** A canvas texture drawn once. */
export function canvasTexture(w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void, srgb = true) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  draw(canvas.getContext("2d")!);
  const tex = new THREE.CanvasTexture(canvas);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Soft round sprite for glows and particles. */
export const softDot = canvasTexture(64, 64, (ctx) => {
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.35, "rgba(255,255,255,.55)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
}, false);

/** Deterministic pseudo-random numbers, so the world looks the same on every load. */
export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Bounce-free ease for highlight fades. */
export const approach = (from: number, to: number, dt: number, rate = 8) => from + (to - from) * (1 - Math.exp(-rate * dt));
