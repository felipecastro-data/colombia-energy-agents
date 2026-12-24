// Animated effects: energy flowing along grid lines and overhead wires,
// water, steam and glows. Shader colors are linear; the OutputPass tone-maps them.

import * as THREE from "three";
import { BG, canvasTexture, FADE_GLSL, M, softDot, TEAL } from "./kit";

export const clock = { t: 0 };
/** CSS pixels per world unit and the device pixel ratio, for particle sizes under the orthographic camera. */
export const view = { pxPerUnit: 10, dpr: 1 };

const VERT_UV = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

/** Straight segments with rounded corners, like the lines in a plant layout. */
export function roundedPath(pts: THREE.Vector3[], r = 1.8): THREE.CurvePath<THREE.Vector3> {
  const path = new THREE.CurvePath<THREE.Vector3>();
  let start = pts[0]!.clone();
  for (let i = 1; i < pts.length - 1; i++) {
    const [prev, p, next] = [pts[i - 1]!, pts[i]!, pts[i + 1]!];
    const rr = Math.min(r, p.distanceTo(prev) / 2, p.distanceTo(next) / 2);
    const c0 = p.clone().addScaledVector(p.clone().sub(prev).normalize(), -rr);
    const c1 = p.clone().addScaledVector(next.clone().sub(p).normalize(), rr);
    path.add(new THREE.LineCurve3(start, c0));
    path.add(new THREE.QuadraticBezierCurve3(c0, p.clone(), c1));
    start = c1;
  }
  path.add(new THREE.LineCurve3(start, pts.at(-1)!.clone()));
  return path;
}

export interface Flow {
  object: THREE.Object3D;
  /** 0..1: how much energy this route carries; sets pulse speed and brightness. */
  level: number;
  /** 0..1 highlight (hover / selection). */
  focus: number;
  update(dt: number): void;
}

/** A flat strip along `path` at its height, `width` wide; uv.x runs along it, uv.y across. */
function ribbon(path: THREE.CurvePath<THREE.Vector3>, width: number) {
  const n = Math.max(32, Math.round(path.getLength() * 6));
  const pts = path.getSpacedPoints(n);
  const pos: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  for (let i = 0; i <= n; i++) {
    const p = pts[i]!;
    const t = pts[Math.min(i + 1, n)]!.clone().sub(pts[Math.max(i - 1, 0)]!).setY(0).normalize();
    for (const side of [-0.5, 0.5]) {
      pos.push(p.x - t.z * side * width, p.y, p.z + t.x * side * width);
      uv.push(i / n, side + 0.5);
    }
    if (i < n) index.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(index);
  return geo;
}

/**
 * Grid lines on the floor from `pts[0]` to its last point: a bundle of thin glowing lanes
 * over a soft glow, with energy pulses moving along each lane toward the end.
 */
export function gridLines(pts: THREE.Vector3[], color: THREE.Color, lanes = 4): Flow {
  const path = roundedPath(pts);
  const len = path.getLength();
  const width = 1.4;
  const uniforms = {
    uTime: { value: 0 }, uLen: { value: len }, uSpeed: { value: 4 }, uLevel: { value: 0.5 },
    uFocus: { value: 0 }, uColor: { value: color.clone() }, uWidth: { value: width }, uLanes: { value: lanes },
    uLight: { value: 0 },
  };
  const mesh = new THREE.Mesh(ribbon(path, width), new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VERT_UV,
    fragmentShader: /* glsl */ `
      uniform float uTime, uLen, uSpeed, uLevel, uFocus, uWidth, uLanes, uLight;
      uniform vec3 uColor;
      varying vec2 vUv;
      const float GAP = 0.26;
      void main() {
        float s = vUv.x * uLen;
        float y = (vUv.y - 0.5) * uWidth;
        float k = clamp(floor(y / GAP + uLanes * 0.5), 0.0, uLanes - 1.0);
        float d = abs(y - (k - (uLanes - 1.0) * 0.5) * GAP);
        float aa = fwidth(y);
        float core = 1.0 - smoothstep(0.022, 0.022 + 1.5 * aa, d);
        float halo = exp(-d * d / 0.0012);
        float p = fract((s - uTime * uSpeed) / 3.4 + k * 0.29);
        float pulse = smoothstep(0.55, 0.92, p) * (1.0 - smoothstep(0.92, 0.985, p));
        float bed = exp(-y * y / 0.16);
        float lit = 0.5 + 0.6 * uFocus + pulse * (1.1 + 1.8 * uLevel);
        float a = core * lit * 1.2 + halo * lit * 0.35 + bed * (0.05 + 0.1 * uFocus);
        // Night: added light on the dark floor. Day: ink over the light floor (normal blending).
        gl_FragColor = uLight > 0.5 ? vec4(uColor, clamp(a * 1.1, 0.0, 1.0)) : vec4(uColor * a * 1.25, 1.0);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  mesh.renderOrder = 2;
  mesh.material.userData.dayBlend = true;
  const flow: Flow = {
    object: mesh, level: 0.5, focus: 0,
    update() {
      uniforms.uTime.value = clock.t;
      uniforms.uLevel.value = flow.level;
      uniforms.uSpeed.value = 2.2 + 5 * flow.level;
      uniforms.uFocus.value = flow.focus;
    },
  };
  return flow;
}

/** A sagging overhead wire between two points. */
export function catenary(a: THREE.Vector3, b: THREE.Vector3, sag = 0.9, n = 24): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pts.push(a.clone().lerp(b, t).add(new THREE.Vector3(0, -sag * 4 * t * (1 - t), 0)));
  }
  return pts;
}

const wireMat = new THREE.LineBasicMaterial({ color: 0x9fb3bd, transparent: true, opacity: 0.75 });

/** Overhead wires with glowing pulses travelling from the first to the last point. */
export function wires(spans: THREE.Vector3[][], pulsesPerWire = 2): Flow & { setColor(c: THREE.Color): void } {
  const group = new THREE.Group();
  const curves = spans.map((pts) => new THREE.CatmullRomCurve3(pts));
  for (const pts of spans) group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), wireMat));
  const n = curves.length * pulsesPerWire;
  const pos = new Float32Array(n * 3);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({
    map: softDot, color: new THREE.Color(0.25, 2.6, 2.1), size: 6, sizeAttenuation: false,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  group.add(points);
  const tmp = new THREE.Vector3();
  const flow = {
    object: group, level: 0.6, focus: 0,
    /** Pulse color (the spot price's). */
    setColor(c: THREE.Color) {
      mat.color.copy(c);
    },
    update() {
      const speed = 0.12 + 0.25 * flow.level;
      curves.forEach((c, i) => {
        for (let k = 0; k < pulsesPerWire; k++) {
          c.getPointAt((clock.t * speed + k / pulsesPerWire + i * 0.13) % 1, tmp);
          pos.set([tmp.x, tmp.y, tmp.z], (i * pulsesPerWire + k) * 3);
        }
      });
      geo.attributes.position!.needsUpdate = true;
      mat.size = Math.min(16, Math.max(4, view.pxPerUnit * (0.75 + 0.3 * flow.focus)));
    },
  };
  return flow;
}

/**
 * Water for the sea, river and reservoir. Vertex colors describe it: red is depth (0 at the
 * shore), green nearness to the coast, blue how much of a river it is.
 */
export function waterMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: clockUniform, uLight: { value: 0 }, uBg: { value: BG } },
    vertexShader: /* glsl */ `
      attribute vec3 color;
      varying vec2 vGround;
      varying vec3 vWater;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vGround = w.xz;
        vWater = color;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime, uLight;
      uniform vec3 uBg;
      varying vec2 vGround;
      varying vec3 vWater;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
      }
      void main() {
        float depth = vWater.r;
        vec2 drift = mix(vec2(0.25, -0.18), vec2(0.0, 1.1), vWater.b) * uTime;
        float a = noise(vGround * 1.1 - drift), b = noise(vGround * 2.7 + vec2(uTime * 0.3, 5.0) - drift * 1.6);
        float wave = a * 0.6 + b * 0.4;
        vec3 shallow = mix(vec3(0.018, 0.085, 0.12), vec3(0.11, 0.46, 0.5), uLight);
        vec3 deep = mix(vec3(0.005, 0.026, 0.055), vec3(0.018, 0.16, 0.3), uLight);
        vec3 col = mix(shallow, deep, smoothstep(0.02, 0.55, depth)) * (0.8 + 0.4 * wave);
        float glint = smoothstep(0.72, 0.86, wave);
        col += mix(vec3(0.1, 0.2, 0.32), vec3(0.4, 0.45, 0.42), uLight) * glint * 0.6;
        // Foam: a line at the shore and swells rolling in from the sea.
        float swell = smoothstep(0.86, 1.0, sin(depth * 34.0 + uTime * 0.9 + a * 2.5)) * smoothstep(0.42, 0.06, depth) * (1.0 - vWater.b);
        float shore = smoothstep(0.07 + 0.03 * b, 0.02, depth) * 0.8;
        col = mix(col, mix(vec3(0.2, 0.28, 0.36), vec3(0.9, 0.96, 0.96), uLight), clamp(shore + swell * (0.35 + 0.5 * b), 0.0, 0.85));
        gl_FragColor = vec4(mix(col, uBg, ${FADE_GLSL}), 1.0);
      }`,
  });
}

/** Marks a plain plane as water of one depth, still or (`river` = 1) flowing to +z (see waterMaterial). */
export function plainWater(geo: THREE.BufferGeometry, depth: number, river = 0) {
  const n = geo.attributes.position!.count;
  geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(n * 3).map((_, i) => [depth, 0, river][i % 3]!), 3));
  return geo;
}

const clockUniform = { get value() { return clock.t; } };

/** Falling or flowing water: streaks scrolling along the plane's v axis. */
export function streamMaterial(speed = 1.6, opacity = 0.85) {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: clockUniform, uSpeed: { value: speed }, uOpacity: { value: opacity }, uLight: { value: 0 } },
    vertexShader: VERT_UV,
    fragmentShader: /* glsl */ `
      uniform float uTime, uSpeed, uOpacity, uLight;
      varying vec2 vUv;
      void main() {
        float streak = 0.5 + 0.5 * sin(vUv.x * 70.0 + sin(vUv.x * 13.0) * 3.0);
        float s = fract(vUv.y * 2.5 - uTime * uSpeed + streak * 0.35);
        float foam = smoothstep(0.55, 1.0, s) * streak;
        vec3 col = mix(vec3(0.12, 0.45, 0.52), vec3(0.95, 1.0, 1.0), foam) * mix(0.34, 1.0, uLight);
        gl_FragColor = vec4(col, uOpacity * (0.6 + 0.4 * foam));
      }`,
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
  });
}

/** Rising steam or smoke from emitters at `sources`. `rate` is cycles per second. */
export function plume(sources: THREE.Vector3[], perSource = 26, height = 7, size = 2.6, color = new THREE.Color(0.75, 0.78, 0.8)) {
  const n = sources.length * perSource;
  const pos = new Float32Array(n * 3);
  const seed = new Float32Array(n);
  sources.forEach((s, i) => {
    for (let k = 0; k < perSource; k++) {
      pos.set([s.x, s.y, s.z], (i * perSource + k) * 3);
      seed[i * perSource + k] = (k + 0.37 * i) / perSource;
    }
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("aSeed", new THREE.BufferAttribute(seed, 1));
  const uniforms = {
    uTime: clockUniform, uRate: { value: 0.12 }, uScale: { value: 10 }, uHeight: { value: height },
    uSize: { value: size }, uColor: { value: color }, uDensity: { value: 1 }, uLight: { value: 0 },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      attribute float aSeed;
      uniform float uTime, uRate, uScale, uHeight, uSize;
      varying float vAlpha;
      void main() {
        float t = fract(uTime * uRate + aSeed);
        vec3 p = position;
        p.y += t * uHeight;
        p.x += t * t * 2.2 + sin(aSeed * 40.0 + t * 3.0) * 0.5 * t;
        p.z += cos(aSeed * 23.0 + t * 2.0) * 0.5 * t - t * t * 0.8;
        vAlpha = smoothstep(0.0, 0.12, t) * (1.0 - t);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        gl_PointSize = uSize * (0.45 + t * 1.1) * uScale;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uDensity, uLight;
      varying float vAlpha;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float a = (1.0 - smoothstep(0.0, 0.5, d)) * vAlpha * 0.32 * uDensity;
        gl_FragColor = vec4(uColor * mix(vec3(0.3, 0.34, 0.42), vec3(1.25), uLight), a);
      }`,
    transparent: true, depthWrite: false,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  return {
    object: points,
    /** 0..1 output level: more output, denser and faster plume. */
    set(level: number) {
      uniforms.uRate.value = 0.07 + 0.12 * level;
      uniforms.uDensity.value = 0.35 + 0.8 * level;
    },
    update() {
      uniforms.uScale.value = view.pxPerUnit * view.dpr;
    },
  };
}

/** Rounded-rectangle glow texture for platform highlights. */
const glowTex = canvasTexture(128, 128, (ctx) => {
  ctx.shadowColor = "#fff";
  ctx.shadowBlur = 22;
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.roundRect(26, 26, 76, 76, 10);
  ctx.fill();
}, false);

/** A teal glow under a platform; set `.material.opacity` to fade it. */
export function underGlow(w: number, d: number) {
  const mat = new THREE.MeshBasicMaterial({
    map: glowTex, color: TEAL.clone().multiplyScalar(1.6), transparent: true, opacity: 0,
    depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w * 1.65, d * 1.65), mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.09;
  mesh.renderOrder = 1;
  return mesh;
}

/** Blinking aviation light. */
export function beacon(p: THREE.Vector3, phase = 0) {
  const mat = M.red.clone();
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), mat);
  mesh.position.copy(p);
  return {
    object: mesh,
    update() {
      mat.emissiveIntensity = 0.4 + 3.2 * Math.max(0, Math.sin(clock.t * 2.4 + phase)) ** 6;
    },
  };
}

/** Faint dust motes drifting up through the scene, for depth. */
export function motes(count = 140, extent = 34, center = new THREE.Vector3(-4, 0, -4)) {
  const pos = new Float32Array(count * 3);
  const seed = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const a = Math.sin(i * 12.9898) * 43758.5453;
    const b = Math.sin(i * 78.233) * 12345.678;
    pos.set([center.x + (a - Math.floor(a) - 0.5) * extent * 2, 0, center.z + (b - Math.floor(b) - 0.5) * extent * 2], i * 3);
    seed[i] = i / count;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("aSeed", new THREE.BufferAttribute(seed, 1));
  const uniforms = { uTime: clockUniform, uScale: { value: 10 } };
  const points = new THREE.Points(geo, new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      attribute float aSeed;
      uniform float uTime, uScale;
      varying float vAlpha;
      void main() {
        float t = fract(uTime * 0.018 + aSeed * 7.31);
        vec3 p = position + vec3(sin(aSeed * 91.0 + uTime * 0.3) * 0.6, 0.6 + t * 12.0, cos(aSeed * 57.0 + uTime * 0.25) * 0.6);
        vAlpha = smoothstep(0.0, 0.15, t) * (1.0 - smoothstep(0.7, 1.0, t)) * (0.5 + 0.5 * sin(uTime * 2.0 + aSeed * 40.0));
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        gl_PointSize = uScale * (0.1 + 0.08 * fract(aSeed * 13.0));
      }`,
    fragmentShader: /* glsl */ `
      varying float vAlpha;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        gl_FragColor = vec4(vec3(0.35, 1.3, 1.15), (1.0 - smoothstep(0.1, 0.5, d)) * vAlpha * 0.55);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  points.frustumCulled = false;
  return { object: points, update() { uniforms.uScale.value = view.pxPerUnit * view.dpr; } };
}
