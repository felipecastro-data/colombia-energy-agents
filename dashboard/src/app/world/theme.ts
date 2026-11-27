// Day look for the 3D world. The models are written for the night (dark) look; `applyDay`
// recolors their materials in place, keeping each material's night values so switching
// back restores them exactly. Teal accents turn blue, neutral surfaces turn white-grey,
// and additive glows (invisible on a light floor) switch to normal blending.

import * as THREE from "three";

export const NIGHT_BG = new THREE.Color(0x15171a);
export const DAY_BG = new THREE.Color(0xe8edf5);

const ACCENT = new THREE.Color(0x2f63e8);
const ACCENT_HUE = 0.62;
/** Day colors of the floor shader, by uniform name. */
const FLOOR: Record<string, THREE.Color> = { uBase: new THREE.Color(0xeef2f8), uLine: new THREE.Color(0xc9d3e1) };

type Snapshot = {
  color?: THREE.Color;
  emissive?: THREE.Color;
  emissiveIntensity?: number;
  blending: THREE.Blending;
  uniforms: Record<string, THREE.Color>;
};

const hsl = { h: 0, s: 0, l: 0 };
const SRGB = THREE.SRGBColorSpace;

function isTeal(c: THREE.Color) {
  c.getHSL(hsl, SRGB);
  return hsl.s > 0.25 && hsl.h > 0.4 && hsl.h < 0.57;
}

/** Same brightness, blue instead of teal (works for HDR colors above 1). */
function toAccent(c: THREE.Color) {
  const m = Math.max(c.r, c.g, c.b);
  const a = Math.max(ACCENT.r, ACCENT.g, ACCENT.b);
  c.copy(ACCENT).multiplyScalar(m / a);
}

/** A lit surface's base color by day. */
export function daySurface(c: THREE.Color) {
  if (isTeal(c)) return c.setHSL(ACCENT_HUE, 0.65, Math.max(hsl.l, 0.5), SRGB);
  c.getHSL(hsl, SRGB);
  if (hsl.s < 0.2 || hsl.l < 0.1) return c.setHSL(0.6, 0.12, 0.72 + 0.28 * hsl.l, SRGB);
  return c.setHSL(hsl.h, hsl.s * 0.8, 0.3 + 0.7 * hsl.l, SRGB);
}

function snapshot(m: THREE.Material): Snapshot {
  const any = m as THREE.Material & { color?: THREE.Color; emissive?: THREE.Color; emissiveIntensity?: number; uniforms?: Record<string, THREE.IUniform> };
  const uniforms: Record<string, THREE.Color> = {};
  for (const [k, u] of Object.entries(any.uniforms ?? {})) {
    // uBg is the scene background itself, which World.setTheme sets. Saving it here would
    // keep the day color as "night" when the page opens by day, and haze the night floor.
    if (k !== "uBg" && u.value instanceof THREE.Color) uniforms[k] = u.value.clone();
  }
  return {
    color: any.color?.clone(), emissive: any.emissive?.clone(), emissiveIntensity: any.emissiveIntensity,
    blending: m.blending, uniforms,
  };
}

function apply(m: THREE.Material, night: Snapshot, light: boolean) {
  const any = m as THREE.Material & { color?: THREE.Color; emissive?: THREE.Color; emissiveIntensity: number; uniforms?: Record<string, THREE.IUniform> };
  if (night.color) any.color!.copy(night.color);
  if (night.emissive) any.emissive!.copy(night.emissive);
  if (night.emissiveIntensity !== undefined) any.emissiveIntensity = night.emissiveIntensity;
  for (const [k, c] of Object.entries(night.uniforms)) (any.uniforms![k]!.value as THREE.Color).copy(c);
  if (any.uniforms?.uLight) any.uniforms.uLight.value = light ? 1 : 0;
  const blending = light && night.blending === THREE.AdditiveBlending && (!(m instanceof THREE.ShaderMaterial) || m.userData.dayBlend)
    ? THREE.NormalBlending : night.blending;
  if (m.blending !== blending) {
    m.blending = blending;
    m.needsUpdate = true;
  }
  if (!light) return;

  if (m instanceof THREE.MeshStandardMaterial) {
    daySurface(m.color);
    if (isTeal(m.emissive)) {
      toAccent(m.emissive);
      m.emissiveIntensity *= 0.5;
    } else {
      m.emissiveIntensity *= 0.3;
    }
  } else if (any.color) {
    if (isTeal(any.color)) toAccent(any.color);
    else if (m instanceof THREE.LineBasicMaterial) any.color.setHSL(0.6, 0.15, 0.5, SRGB);
  }
  for (const k of Object.keys(night.uniforms)) {
    const c = any.uniforms![k]!.value as THREE.Color;
    if (FLOOR[k]) c.copy(FLOOR[k]);
    else if (isTeal(c)) toAccent(c);
  }
}

/** Switches every material under `root` to its day (`light`) or night colors. */
export function applyDay(root: THREE.Object3D, light: boolean) {
  const seen = new Set<THREE.Material>();
  root.traverse((o) => {
    const mat = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    for (const m of mat ? (Array.isArray(mat) ? mat : [mat]) : []) {
      if (seen.has(m)) continue;
      seen.add(m);
      m.userData.night ??= snapshot(m);
      apply(m, m.userData.night as Snapshot, light);
    }
  });
}
