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

const NOISE_GLSL = /* glsl */ `
  float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }`;

/**
 * Water for the sea, river and reservoir. Vertex colors describe it: red is depth (0 at the
 * shore), green white water, blue how much of a river it is.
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
      ${NOISE_GLSL}
      void main() {
        float depth = vWater.r;
        vec2 drift = vec2(0.25, -0.18) * uTime;
        float a = noise(vGround * 1.1 - drift), b = noise(vGround * 2.7 + vec2(uTime * 0.3, 5.0) - drift * 1.6);
        // The river leaves the dam toward +z, turns west below it, then runs down to the sea.
        float west = smoothstep(-10.0, -8.6, vGround.y) * smoothstep(-18.5, -21.0, vGround.x) * (1.0 - smoothstep(-25.0, -28.0, vGround.x));
        vec2 dir = normalize(mix(vec2(-0.12, 1.0), vec2(-1.0, 0.2), west));
        // Carried downstream in two overlapping phases, so the bends never smear the pattern.
        float ra = 0.0, rb = 0.0, streak = 0.0;
        for (int i = 0; i < 2; i++) {
          float ph = fract(uTime * 0.4 + 0.5 * float(i));
          float w = 1.0 - abs(1.0 - 2.0 * ph);
          vec2 q = vGround - dir * ph * 3.2 + float(i) * 17.3;
          ra += w * noise(q * 1.1);
          rb += w * noise(q * 2.7);
          streak += w * mix(noise(q * vec2(4.5, 0.9)), noise(q * vec2(0.9, 4.5)), west);
        }
        a = mix(a, ra, vWater.b);
        b = mix(b, rb, vWater.b);
        float wave = a * 0.6 + b * 0.4;
        vec3 shallow = mix(vec3(0.018, 0.085, 0.12), vec3(0.11, 0.46, 0.5), uLight);
        vec3 deep = mix(vec3(0.005, 0.026, 0.055), vec3(0.018, 0.16, 0.3), uLight);
        vec3 col = mix(shallow, deep, smoothstep(0.02, 0.55, depth)) * (0.8 + 0.4 * wave);
        float glint = smoothstep(0.72, 0.86, wave);
        col += mix(vec3(0.1, 0.2, 0.32), vec3(0.4, 0.45, 0.42), uLight) * glint * 0.6;
        // Foam: a line at the shore and swells rolling in from the sea.
        float swell = smoothstep(0.86, 1.0, sin(depth * 34.0 + uTime * 0.9 + a * 2.5)) * smoothstep(0.42, 0.06, depth) * (1.0 - vWater.b);
        float shore = smoothstep(0.07 + 0.03 * b, 0.02, depth) * 0.8;
        float white = vWater.b * smoothstep(0.6, 0.85, streak) * 0.35 + smoothstep(1.05 - vWater.g, 1.45 - vWater.g, 0.25 + 0.75 * wave) * smoothstep(0.02, 0.2, vWater.g);
        col = mix(col, mix(vec3(0.2, 0.28, 0.36), vec3(0.9, 0.96, 0.96), uLight), clamp(shore + swell * (0.35 + 0.5 * b) + white, 0.0, 0.92));
        gl_FragColor = vec4(mix(col, uBg, ${FADE_GLSL}), 1.0);
      }`,
  });
}

/**
 * Marks a flat plane (turned face up) as water of one depth, still or (`river` = 1) flowing
 * to +z, with `foam` of white water at its upstream edge fading out downstream (see waterMaterial).
 */
export function plainWater(geo: THREE.BufferGeometry, depth: number, river = 0, foam = 0) {
  const uv = geo.attributes.uv!;
  const color = new Float32Array(uv.count * 3);
  for (let i = 0; i < uv.count; i++) color.set([depth, foam * uv.getY(i) ** 1.4, river], i * 3);
  geo.setAttribute("color", new THREE.BufferAttribute(color, 3));
  return geo;
}

const clockUniform = { get value() { return clock.t; } };

/** Seconds water takes to reach each [y, z] point of a slope, speeding up as it drops. */
export function fallTimes(profile: [number, number][]): number[] {
  const out = [0];
  for (let i = 1; i < profile.length; i++) {
    const [[y0, z0], [y1, z1]] = [profile[i - 1]!, profile[i]!];
    const speed = Math.sqrt(1 + 5 * Math.max(0, profile[0]![0] - (y0 + y1) / 2));
    out.push(out[i - 1]! + Math.hypot(y1 - y0, z1 - z0) / speed);
  }
  return out;
}

/** A sheet of water `width` wide, running down `profile` ([y, z], top first). `foam`: how white it starts and ends. */
export function waterfall(width: number, profile: [number, number][], foam: [number, number]) {
  const times = fallTimes(profile);
  const geo = new THREE.PlaneGeometry(width, 1, 1, profile.length - 1);
  const pos = geo.attributes.position!;
  const uv = geo.attributes.uv!;
  const white = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const row = Math.floor(i / 2);
    pos.setXYZ(i, pos.getX(i), ...profile[row]!);
    uv.setXY(i, pos.getX(i), times[row]!);
    white[i] = foam[0] + (foam[1] - foam[0]) * (times[row]! / times.at(-1)!);
  }
  geo.setAttribute("aFoam", new THREE.BufferAttribute(white, 1));
  return new THREE.Mesh(geo, new THREE.ShaderMaterial({
    uniforms: { uTime: clockUniform, uLight: { value: 0 }, uHalf: { value: width / 2 } },
    vertexShader: /* glsl */ `
      attribute float aFoam;
      varying vec2 vUv;
      varying float vFoam;
      void main() {
        vUv = uv;
        vFoam = aFoam;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime, uLight, uHalf;
      varying vec2 vUv;
      varying float vFoam;
      ${NOISE_GLSL}
      void main() {
        // vUv.y is the travel time from the top, so a pattern fixed in (vUv.y - uTime) moves
        // down with the water, stretching as it speeds up.
        float s = vUv.y - uTime;
        float broad = noise(vec2(vUv.x * 2.2, s * 2.4));
        float fine = noise(vec2(vUv.x * 9.0 + broad, s * 3.6));
        float thread = noise(vec2(vUv.x * 24.0, s * 2.2 + 7.0));
        float n = broad * 0.35 + fine * 0.4 + thread * 0.25;
        float edge = smoothstep(uHalf - 0.35, uHalf, abs(vUv.x));
        float foam = smoothstep(0.95, 1.35, n + vFoam * 0.85 + edge * 0.3);
        vec3 body = mix(vec3(0.012, 0.09, 0.14), vec3(0.03, 0.34, 0.47), uLight) * (0.7 + 0.7 * n);
        gl_FragColor = vec4(mix(body, mix(vec3(0.24, 0.32, 0.4), vec3(0.92, 0.98, 1.0), uLight), foam), 1.0);
      }`,
    side: THREE.DoubleSide,
  }));
}

/** Rising steam or smoke from emitters at `sources`. `rate` is cycles per second. */
export function plume(sources: THREE.Vector3[], perSource = 26, height = 7, size = 2.6, color = new THREE.Color(0.75, 0.78, 0.8), wind = new THREE.Vector2(2.2, -0.8)) {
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
    uSize: { value: size }, uColor: { value: color }, uDensity: { value: 1 }, uWind: { value: wind }, uLight: { value: 0 },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      attribute float aSeed;
      uniform float uTime, uRate, uScale, uHeight, uSize;
      uniform vec2 uWind;
      varying float vAlpha;
      void main() {
        float t = fract(uTime * uRate + aSeed);
        vec3 p = position;
        p.y += t * uHeight;
        p.x += t * t * uWind.x + sin(aSeed * 40.0 + t * 3.0) * 0.5 * t;
        p.z += cos(aSeed * 23.0 + t * 2.0) * 0.5 * t + t * t * uWind.y;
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
