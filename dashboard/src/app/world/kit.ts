// Shared materials, textures and geometry helpers for the 3D world. The static models come
// from Blender (blender/build_world.py); Kit merges the few parts built here.

import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

export const TEAL = new THREE.Color(0x19d4b4);
export const BG = new THREE.Color(0x15171a);

/** Where the land fades into the background: center (x, z), start and end radius. */
export const FADE = { x: -7, z: -7, from: 44, to: 64 };
export const FADE_GLSL = /* glsl */ `smoothstep(${FADE.from.toFixed(1)}, ${FADE.to.toFixed(1)}, distance(vGround, vec2(${FADE.x.toFixed(1)}, ${FADE.z.toFixed(1)})))`;

/**
 * A lit material for the Blender models: vertex colors carry the surface color with its
 * baked shading, and distant ground fades into the background. With `lit`, the vertex
 * color is the color of the light instead (windows, lamps).
 */
function surface(params: THREE.MeshStandardMaterialParameters, opts: { lit?: boolean; grain?: boolean } = {}) {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0, ...params });
  m.userData.surface = true; // World.setTheme sets these, not applyDay
  m.customProgramCacheKey = () => `surface-${opts.lit}-${opts.grain}`;
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uBg = { value: BG };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vGround;")
      .replace("#include <project_vertex>", /* glsl */ `#include <project_vertex>
        vec4 ground = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          ground = instanceMatrix * ground;
        #endif
        vGround = (modelMatrix * ground).xz;`);
    let frag = shader.fragmentShader
      .replace("#include <common>", /* glsl */ `#include <common>
        uniform vec3 uBg;
        varying vec2 vGround;
        float grainHash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
        float grain(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(grainHash(i), grainHash(i + vec2(1, 0)), f.x), mix(grainHash(i + vec2(0, 1)), grainHash(i + vec2(1, 1)), f.x), f.y);
        }`)
      .replace("#include <opaque_fragment>", `#include <opaque_fragment>
        gl_FragColor.rgb = mix(gl_FragColor.rgb, uBg, ${FADE_GLSL});`);
    if (opts.lit) {
      frag = frag.replace("#include <color_fragment>", "")
        .replace("#include <emissivemap_fragment>", "totalEmissiveRadiance *= vColor.rgb;");
    }
    if (opts.grain) {
      frag = frag.replace("#include <color_fragment>", `#include <color_fragment>
        diffuseColor.rgb *= 0.86 + 0.16 * grain(vGround * 2.3) + 0.12 * grain(vGround * 7.0);`);
    }
    shader.fragmentShader = frag;
  };
  return m;
}

/** Materials by the names build_world.py gives them. */
export const SURFACE = {
  matte: surface({}),
  paint: surface({ roughness: 0.5 }),
  metal: surface({ roughness: 0.38, metalness: 0.55 }),
  glass: surface({ roughness: 0.12, metalness: 0.65 }),
  leaf: surface({ roughness: 0.95, flatShading: true }),
  terrain: surface({ roughness: 1, flatShading: true }, { grain: true }),
  window: surface({ color: 0x2c3f4d, roughness: 0.15, metalness: 0.4, emissive: 0xffffff }, { lit: true }),
  lamp: surface({ color: 0xf4efe4, roughness: 0.4, emissive: 0xffffff }, { lit: true }),
  glow: surface({ color: 0x3b4650, roughness: 0.4, emissive: TEAL }),
  price: surface({ color: 0x3b4650, roughness: 0.4, emissive: TEAL }),
};

const std = (color: number, roughness = 0.7, metalness = 0.05, extra: THREE.MeshStandardMaterialParameters = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });

/** Plain materials for the parts that move. */
export const M = {
  light: std(0xd9d6cf, 0.6),
  grey: std(0x7d848d, 0.6, 0.15),
  dark: std(0x3a3f45, 0.55, 0.2),
  glow: std(0x0a3530, 0.4, 0, { emissive: TEAL, emissiveIntensity: 0.9 }),
  white_glow: std(0xffffff, 0.3, 0, { emissive: 0xffffff, emissiveIntensity: 1.2 }),
  red: std(0x400000, 0.4, 0, { emissive: 0xff3b30, emissiveIntensity: 3 }),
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
