// Procedural low-poly models for each node of the grid world: the central energy hub,
// the five plant types, the substation and the city that consumes the energy. Each
// facility sits on its own platform, which glows when hovered or selected.

import * as THREE from "three";
import { beacon, catenary, clock, gridTexture, plume, streamMaterial, underGlow, view, waterMaterial } from "./fx";
import { approach, canvasTexture, Kit, M, rng, rounded, softDot, TEAL, tf } from "./kit";

export type NodeKey = "hub" | "hydro" | "thermal" | "solar" | "wind" | "cogen" | "grid" | "city";

export interface Facility {
  key: NodeKey;
  group: THREE.Group;
  /** Where labels attach (world space), and which side of that point the label sits. */
  anchor: THREE.Vector3;
  side: "top" | "left" | "right";
  /** Label point above the model, for the compact (phone) labels. */
  top: THREE.Vector3;
  /** Highlight 0..1 (hover ~0.45, selected 1). */
  focus: number;
  /** Output level 0..1 (share of generation), drives animation intensity. */
  level: number;
  update(dt: number): void;
}

const PLATFORM_H = 0.8;
export const TOP = PLATFORM_H + 0.06;

const edgeMat = () => new THREE.LineBasicMaterial({ color: TEAL, transparent: true, opacity: 0.16 });
const latticeMat = new THREE.LineBasicMaterial({ color: 0xd9e2ea, transparent: true, opacity: 0.85 });

/** A dark slab with a lit edge and an under-glow, the base of every facility. */
function platform(group: THREE.Group, w: number, d: number, round = false) {
  const kit = new Kit();
  if (round) {
    kit.add(new THREE.CylinderGeometry(w / 2, w / 2 + 0.15, PLATFORM_H, 64), M.slab, tf([0, PLATFORM_H / 2, 0]));
    kit.add(new THREE.CylinderGeometry(w / 2 - 0.35, w / 2 - 0.35, 0.06, 64), M.slabTop, tf([0, PLATFORM_H + 0.03, 0]));
  } else {
    kit.add(rounded(w, PLATFORM_H, d, 0.18), M.slab, tf([0, PLATFORM_H / 2, 0]));
    kit.add(new THREE.BoxGeometry(w - 0.6, 0.06, d - 0.6), M.slabTop, tf([0, PLATFORM_H + 0.03, 0]));
  }
  // Marker lights along the rim and a recessed band around the slab's side.
  if (round) {
    const n = Math.round((Math.PI * w) / 1.1);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      kit.add(new THREE.BoxGeometry(0.12, 0.04, 0.24), M.tealSoft, tf([Math.cos(a) * (w / 2 - 0.17), PLATFORM_H + 0.02, Math.sin(a) * (w / 2 - 0.17)], [0, -a, 0]));
    }
    kit.add(new THREE.CylinderGeometry(w / 2 + 0.03, w / 2 + 0.1, 0.07, 64, 1, true), M.dark, tf([0, PLATFORM_H * 0.42, 0]));
  } else {
    for (const [len, axis, sign] of [[w, "x", 1], [w, "x", -1], [d, "z", 1], [d, "z", -1]] as const) {
      const other = axis === "x" ? d : w;
      const n = Math.floor((len - 1.2) / 1.2);
      for (let i = 0; i <= n; i++) {
        const u = -((n * 1.2) / 2) + i * 1.2;
        const v = sign * (other / 2 - 0.17);
        const p: [number, number, number] = axis === "x" ? [u, PLATFORM_H + 0.02, v] : [v, PLATFORM_H + 0.02, u];
        kit.add(new THREE.BoxGeometry(axis === "x" ? 0.26 : 0.12, 0.04, axis === "x" ? 0.12 : 0.26), M.tealSoft, tf(p));
      }
    }
    kit.add(new THREE.BoxGeometry(w + 0.06, 0.07, d + 0.06), M.dark, tf([0, PLATFORM_H * 0.42, 0]));
  }
  group.add(kit.build());
  const edgeGeo = round
    ? new THREE.EdgesGeometry(new THREE.CylinderGeometry(w / 2, w / 2, PLATFORM_H + 0.02, 64), 30)
    : new THREE.EdgesGeometry(new THREE.BoxGeometry(w + 0.02, PLATFORM_H + 0.02, d + 0.02));
  const edges = new THREE.LineSegments(edgeGeo, edgeMat());
  edges.position.y = PLATFORM_H / 2;
  group.add(edges);
  const glow = round ? roundGlow(w) : underGlow(w, d);
  group.add(glow);
  const mats = [edges.material as THREE.LineBasicMaterial, glow.material as THREE.MeshBasicMaterial];
  return (focus: number) => {
    mats[0]!.opacity = 0.16 + 0.84 * focus;
    mats[1]!.opacity = 0.9 * focus;
  };
}

function roundGlow(w: number) {
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(w * 1.9, w * 1.9),
    new THREE.MeshBasicMaterial({
      map: softDot, color: TEAL.clone().multiplyScalar(1.4), transparent: true, opacity: 0,
      depthWrite: false, blending: THREE.AdditiveBlending,
    }),
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.03;
  return mesh;
}

/** Label anchors (world space): beside each model, as in the reference layout. */
const ANCHORS: Record<NodeKey, [number, number, number, Facility["side"], number]> = {
  hub: [0, 7.4, 0, "top", 7.4],
  hydro: [-25.5, 6.2, -10.5, "left", 5.6],
  thermal: [3.6, 12.2, -21.6, "top", 8.2],
  solar: [-18, 3.0, 0, "top", 3.0],
  wind: [-24, 2.5, 12, "left", 6.2],
  cogen: [-5.5, 2.6, 23.5, "left", 8.2],
  grid: [23.5, 3.2, -5.5, "right", 10.6],
  city: [18, 9.8, -18, "top", 9.8],
};

function facility(key: NodeKey, x: number, z: number) {
  const group = new THREE.Group();
  group.position.set(x, 0, z);
  group.userData.node = key;
  const [ax, ay, az, side, topY] = ANCHORS[key];
  const f: Facility = {
    key, group, anchor: new THREE.Vector3(ax, ay, az), side, top: new THREE.Vector3(x, topY, z),
    focus: 0, level: 0.5, update: () => {},
  };
  return f;
}

// ---- shared parts ------------------------------------------------------------------

/**
 * Lattice transmission tower drawn with lines, arms along local x. Returns the wire
 * attachment points (local), lower arm first.
 */
export function pylon(h: number, base: number, arm: number): { object: THREE.LineSegments; tips: THREE.Vector3[] } {
  const v: number[] = [];
  const seg = (a: THREE.Vector3, b: THREE.Vector3) => v.push(a.x, a.y, a.z, b.x, b.y, b.z);
  const waist = base * 0.28;
  const width = (y: number) => (y < 0.6 * h ? base + (waist - base) * (y / (0.6 * h)) : waist);
  const levels = [0, 0.14, 0.28, 0.43, 0.6, 0.7, 0.8, 0.9].map((k) => k * h);
  const ring = (y: number) => {
    const w = width(y) / 2;
    return [new THREE.Vector3(-w, y, -w), new THREE.Vector3(w, y, -w), new THREE.Vector3(w, y, w), new THREE.Vector3(-w, y, w)];
  };
  for (let i = 0; i < levels.length; i++) {
    const r = ring(levels[i]!);
    for (let k = 0; k < 4; k++) seg(r[k]!, r[(k + 1) % 4]!);
    if (i === 0) continue;
    const below = ring(levels[i - 1]!);
    for (let k = 0; k < 4; k++) {
      seg(below[k]!, r[k]!);
      seg(below[k]!, r[(k + 1) % 4]!);
      seg(below[(k + 1) % 4]!, r[k]!);
    }
  }
  const top = ring(levels.at(-1)!);
  const peak = new THREE.Vector3(0, h, 0);
  for (const c of top) seg(c, peak);
  const tips: THREE.Vector3[] = [];
  for (const y of [0.7 * h, 0.8 * h]) {
    const r = ring(y);
    const above = y + 0.05 * h;
    for (const side of [-1, 1]) {
      const tip = new THREE.Vector3(side * arm, y, 0);
      const c0 = side < 0 ? r[0]! : r[1]!;
      const c1 = side < 0 ? r[3]! : r[2]!;
      seg(c0, tip);
      seg(c1, tip);
      seg(new THREE.Vector3(c0.x, above, c0.z), tip);
      seg(new THREE.Vector3(c1.x, above, c1.z), tip);
      const hang = tip.clone().add(new THREE.Vector3(0, -0.45, 0));
      seg(tip, hang);
      tips.push(hang);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(v, 3));
  return { object: new THREE.LineSegments(geo, latticeMat), tips };
}

/** A small step-up tower beside a plant's exit, with drop wires to the conduit head. */
function exitTower(group: THREE.Group, kit: Kit, at: [number, number], post: [number, number]) {
  const { object, tips } = pylon(5.2, 1.3, 1.1);
  object.position.set(at[0], TOP, at[1]);
  group.add(object);
  kit.box(0.5, 1.6, 0.5, M.grey, [post[0], TOP, post[1]]);
  kit.box(0.7, 0.12, 0.7, M.tealSoft, [post[0], TOP + 1.6, post[1]]);
  const head = new THREE.Vector3(post[0], TOP + 1.7, post[1]);
  for (const t of tips.slice(0, 2)) {
    const a = t.clone().add(object.position);
    group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(catenary(a, head, 0.35, 12)),
      new THREE.LineBasicMaterial({ color: 0x9fb3bd, transparent: true, opacity: 0.7 })));
  }
}

/** Step-up transformer: body, cooling fins, bushings and a teal status strip. */
function transformer(kit: Kit, x: number, z: number, s = 1) {
  kit.box(1.4 * s, 1.2 * s, 1.0 * s, M.grey, [x, TOP, z]);
  for (let i = -2; i <= 2; i++) kit.box(0.06, 0.9 * s, 1.25 * s, M.dark, [x + i * 0.26 * s, TOP + 0.1, z]);
  for (let i = -1; i <= 1; i++) kit.cyl(0.07, 0.1, 0.55 * s, M.white, [x + i * 0.4 * s, TOP + 1.2 * s, z]);
  kit.box(1.42 * s, 0.08, 1.02 * s, M.tealSoft, [x, TOP + 1.0 * s, z]);
}

/** Office-style box building with window bands. */
function building(kit: Kit, w: number, h: number, d: number, x: number, z: number, roofGlow = true) {
  kit.box(w, h, d, M.white, [x, TOP, z]);
  for (let y = 0.6; y < h - 0.3; y += 0.75) {
    kit.box(w + 0.02, 0.22, d + 0.02, M.glass, [x, TOP + y, z]);
  }
  if (roofGlow) kit.box(w * 0.6, 0.08, d * 0.6, M.tealSoft, [x, TOP + h, z]);
}

/** Low-poly trees (pines and round crowns) at the given spots, with size jitter. */
function trees(kit: Kit, spots: [number, number][], seed: number, y = TOP) {
  const r = rng(seed);
  for (const [x, z] of spots) {
    const s = 0.75 + r() * 0.5;
    kit.cyl(0.07 * s, 0.1 * s, 0.5 * s, M.trunk, [x, y, z], 6);
    if (r() < 0.6) {
      kit.add(new THREE.ConeGeometry(0.62 * s, 1.3 * s, 7), M.leaf, tf([x, y + 0.4 * s + 0.65 * s, z], [0, r() * 3, 0]));
      kit.add(new THREE.ConeGeometry(0.45 * s, 1.0 * s, 7), M.leafDark, tf([x, y + 1.15 * s + 0.5 * s, z], [0, r() * 3, 0]));
    } else {
      kit.add(new THREE.IcosahedronGeometry(0.6 * s, 0), M.leaf, tf([x, y + 0.5 * s + 0.5 * s, z], [r(), r() * 3, 0], [1, 1.15, 1]));
    }
  }
}

/** Chain-link style fence: posts and two rails along a polyline. */
function fence(kit: Kit, pts: [number, number][], h = 0.7) {
  for (let i = 1; i < pts.length; i++) {
    const [ax, az] = pts[i - 1]!;
    const [bx, bz] = pts[i]!;
    const len = Math.hypot(bx - ax, bz - az);
    const n = Math.max(1, Math.round(len / 1.1));
    for (let k = 0; k <= n; k++) kit.box(0.07, h, 0.07, M.grey, [ax + ((bx - ax) * k) / n, TOP, az + ((bz - az) * k) / n]);
    for (const y of [h * 0.45, h * 0.95]) {
      kit.pipe(new THREE.Vector3(ax, TOP + y, az), new THREE.Vector3(bx, TOP + y, bz), 0.025, M.light);
    }
  }
}

// ---- hub -----------------------------------------------------------------------------

export function hub(): Facility {
  const f = facility("hub", 0, 0);
  const g = f.group;
  const setFocus = platform(g, 10.4, 10.4, true);
  const kit = new Kit();
  kit.add(new THREE.TorusGeometry(4.75, 0.08, 8, 96), M.teal, tf([0, TOP + 0.02, 0], [Math.PI / 2, 0, 0]));
  kit.add(new THREE.CylinderGeometry(2.5, 2.8, 0.55, 64), M.light, tf([0, TOP + 0.275, 0]));
  kit.add(new THREE.TorusGeometry(2.55, 0.07, 8, 64), M.teal, tf([0, TOP + 0.56, 0], [Math.PI / 2, 0, 0]));
  kit.add(new THREE.CylinderGeometry(1.2, 1.5, 0.35, 32), M.grey, tf([0, TOP + 0.72, 0]));
  // Pedestal ribs and eight capacitor posts with lit caps around the plinth.
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    kit.add(new THREE.BoxGeometry(0.12, 0.42, 0.34), M.grey, tf([Math.cos(a) * 2.68, TOP + 0.22, Math.sin(a) * 2.68], [0, -a, 0]));
  }
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const [px, pz] = [Math.cos(a) * 4.15, Math.sin(a) * 4.15];
    kit.cyl(0.22, 0.26, 0.9, M.light, [px, TOP, pz], 16);
    kit.cyl(0.24, 0.24, 0.08, M.dark, [px, TOP + 0.55, pz], 16);
    kit.cyl(0.16, 0.16, 0.08, M.teal, [px, TOP + 0.9, pz], 16);
  }
  g.add(kit.build());

  // Two tilted orbit rings around the coin.
  const orbits = new THREE.Group();
  orbits.position.y = TOP + 4.3;
  const orbitMeshes = [0.5, -0.65].map((tilt, i) => {
    const m = new THREE.Mesh(new THREE.TorusGeometry(3.0 + i * 0.35, 0.035, 6, 128), M.tealSoft);
    m.rotation.set(Math.PI / 2 + tilt, 0, 0);
    const holder = new THREE.Group();
    holder.add(m);
    orbits.add(holder);
    return holder;
  });
  g.add(orbits);

  // Rotating dashed ring.
  const dashes = new Kit();
  for (let i = 0; i < 14; i++) {
    dashes.add(new THREE.TorusGeometry(3.7, 0.06, 6, 12, 0.28), M.tealSoft, tf([0, 0, 0], [Math.PI / 2, 0, (i / 14) * Math.PI * 2]));
  }
  const ring = dashes.build(false);
  ring.position.y = TOP + 0.03;
  g.add(ring);

  // Light beam.
  const beam = new THREE.Mesh(
    new THREE.CylinderGeometry(1.7, 2.3, 7, 48, 1, true),
    new THREE.ShaderMaterial({
      uniforms: { uColor: { value: TEAL.clone() }, uI: { value: 0.5 } },
      vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
      fragmentShader: "uniform vec3 uColor; uniform float uI; varying vec2 vUv; void main(){ float a = pow(clamp(1.0 - vUv.y, 0.0, 1.0), 2.2) * 0.32 * uI; gl_FragColor = vec4(uColor * 1.5, a); }",
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    }),
  );
  beam.material.userData.dayBlend = true;
  beam.position.y = TOP + 0.6 + 3.5;
  g.add(beam);

  // The coin with a lightning bolt, facing the camera.
  const coin = new THREE.Group();
  coin.rotation.y = Math.PI / 4;
  const coinKit = new Kit();
  const coinMat = new THREE.MeshStandardMaterial({ color: 0x0c8c78, emissive: TEAL, emissiveIntensity: 0.85, roughness: 0.35, metalness: 0.2 });
  coinKit.add(new THREE.CylinderGeometry(2.25, 2.25, 0.5, 64), coinMat, tf([0, 0, 0], [Math.PI / 2, 0, 0]));
  coinKit.add(new THREE.TorusGeometry(2.25, 0.12, 12, 64), M.light, tf());
  const bolt = new THREE.Shape([
    new THREE.Vector2(0.25, 1.35), new THREE.Vector2(-0.8, -0.12), new THREE.Vector2(-0.08, -0.12),
    new THREE.Vector2(-0.32, -1.35), new THREE.Vector2(0.8, 0.16), new THREE.Vector2(0.06, 0.16),
  ]);
  const boltGeo = new THREE.ExtrudeGeometry(bolt, { depth: 0.14, bevelEnabled: true, bevelSize: 0.04, bevelThickness: 0.04, bevelSegments: 2 });
  coinKit.add(boltGeo, M.white_glow, tf([0, 0, 0.24]));
  coinKit.add(boltGeo, M.white_glow, tf([0, 0, -0.24], [0, Math.PI, 0]));
  coin.add(coinKit.build(false));
  coin.position.y = TOP + 4.3;
  g.add(coin);

  // Sparks orbiting the coin.
  const sparkCount = 28;
  const sparkPos = new Float32Array(sparkCount * 3);
  const sparkGeo = new THREE.BufferGeometry();
  sparkGeo.setAttribute("position", new THREE.BufferAttribute(sparkPos, 3));
  const sparks = new THREE.Points(sparkGeo, new THREE.PointsMaterial({
    map: softDot, color: new THREE.Color(0.3, 2.4, 2), size: 5, sizeAttenuation: false,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  sparks.frustumCulled = false;
  g.add(sparks);
  const r = rng(7);
  const sparkSeed = Array.from({ length: sparkCount }, () => [r(), r(), r()] as const);

  f.update = (dt) => {
    setFocus(f.focus);
    const t = clock.t;
    coin.position.y = TOP + 4.3 + Math.sin(t * 1.4) * 0.22;
    coin.rotation.y = Math.PI / 4 + Math.sin(t * 0.6) * 0.22;
    ring.rotation.y -= dt * (0.25 + 0.5 * f.level);
    orbitMeshes[0]!.rotation.y += dt * 0.5;
    orbitMeshes[1]!.rotation.y -= dt * 0.35;
    orbits.position.y = coin.position.y;
    coinMat.emissiveIntensity = 0.75 + 0.18 * Math.sin(t * 2.2) + 0.35 * f.focus;
    sparkSeed.forEach(([a, b, c], i) => {
      const ang = a * Math.PI * 2 + t * (0.5 + b * 0.8);
      const rad = 2.8 + c * 1.6;
      const y = TOP + 1 + ((t * (0.25 + c * 0.3) + b) % 1) * 6;
      sparkPos.set([Math.cos(ang) * rad, y, Math.sin(ang) * rad], i * 3);
    });
    sparkGeo.attributes.position!.needsUpdate = true;
  };
  return f;
}

// ---- hydro ---------------------------------------------------------------------------

export function hydro(x: number, z: number): Facility & { setReservoir(pct: number | null): void } {
  const f = facility("hydro", x, z);
  const g = f.group;
  const W = 15;
  const setFocus = platform(g, W, W);
  const kit = new Kit();
  const half = W / 2 - 0.4;
  const damZ = -0.6;
  const H = 3.8;

  // Reservoir basin walls and floor.
  kit.box(W - 0.8, H + 0.2, 0.6, M.concrete, [0, TOP, -half + 0.3]);
  kit.box(0.6, H + 0.2, half + damZ, M.concrete, [-half + 0.3, TOP, (-half + damZ) / 2]);
  kit.box(0.6, H + 0.2, half + damZ, M.concrete, [half - 0.3, TOP, (-half + damZ) / 2]);
  kit.box(W - 2, 0.1, half + damZ - 0.6, M.rock, [0, TOP, (-half + damZ) / 2]);
  // Rocks framing the back corners.
  const rr = rng(3);
  for (const [px, pz, s] of [[-6.4, -6.3, 1.5], [-4.6, -6.6, 1.1], [6.2, -6.4, 1.4], [6.5, -4.6, 0.9], [-6.6, -4.2, 1.0]] as const) {
    kit.add(new THREE.DodecahedronGeometry(s, 0), M.rock, tf([px, TOP + H + 0.2 + s * 0.35, pz], [rr(), rr() * 3, rr()], [1, 0.75, 1]));
  }

  // Dam: a trapezoid profile extruded across the river.
  const prof = new THREE.Shape([
    new THREE.Vector2(-0.9, 0), new THREE.Vector2(1.6, 0), new THREE.Vector2(0.15, H), new THREE.Vector2(-0.9, H),
  ]);
  const damGeo = new THREE.ExtrudeGeometry(prof, { depth: W - 0.8, bevelEnabled: false });
  // The rotation maps the profile's x to +z (downstream) and the extrusion to -x.
  kit.add(damGeo, M.concrete, tf([(W - 0.8) / 2, TOP, damZ], [0, (3 * Math.PI) / 2, 0]));
  // Crest road with railings, and gate piers.
  kit.box(W - 0.8, 0.25, 1.4, M.light, [0, TOP + H, damZ - 0.3]);
  kit.box(W - 0.8, 0.12, 0.06, M.teal, [0, TOP + H + 0.25, damZ + 0.35]);
  const gates = [-3.2, 0, 3.2];
  for (const gx of gates) {
    kit.box(0.35, 0.9, 1.6, M.white, [gx - 1.05, TOP + H, damZ - 0.3]);
    kit.box(0.35, 0.9, 1.6, M.white, [gx + 1.05, TOP + H, damZ - 0.3]);
    kit.box(2.4, 0.25, 1.6, M.white, [gx, TOP + H + 0.9, damZ - 0.3]);
  }

  // Tailrace channel banks.
  kit.box(0.4, 0.5, half - damZ - 1.2, M.concrete, [-4.6, TOP, (half + damZ + 1.6) / 2]);
  kit.box(0.4, 0.5, half - damZ - 1.2, M.concrete, [4.6, TOP, (half + damZ + 1.6) / 2]);

  // Powerhouse with penstocks, transformer yard and step-up tower.
  building(kit, 2.4, 2.4, 3.2, 6.1, 3.0);
  for (const px of [5.6, 6.6]) {
    kit.pipe(new THREE.Vector3(px, TOP + H - 0.4, damZ - 0.4), new THREE.Vector3(px, TOP + 1.2, 1.45), 0.22, M.metal);
  }
  exitTower(g, kit, [5.6, 6.3], [W / 2 - 0.5, 5.0]);

  // Gantry crane on the crest, intake towers, lamp posts and the dam's control house.
  for (const cx of [-6.35, -4.65]) kit.box(0.18, 1.7, 0.18, M.grey, [cx, TOP + H + 0.25, damZ - 0.9]);
  kit.box(2.0, 0.22, 0.3, M.grey, [-5.5, TOP + H + 1.95, damZ - 0.9]);
  kit.box(0.5, 0.35, 0.4, M.white, [-5.2, TOP + H + 1.6, damZ - 0.9]);
  for (const ix of [-1.6, 1.6]) {
    kit.cyl(0.42, 0.42, H * 0.95, M.concrete, [ix, TOP, damZ - 2.2], 20);
    kit.cyl(0.5, 0.5, 0.18, M.light, [ix, TOP + H * 0.95, damZ - 2.2], 20);
    kit.box(0.12, 0.12, 1.3, M.light, [ix, TOP + H * 0.95 - 0.1, damZ - 1.5]);
  }
  for (let lx = -6; lx <= 6; lx += 2.4) {
    kit.box(0.05, 0.6, 0.05, M.light, [lx, TOP + H + 0.25, damZ + 0.32]);
    kit.box(0.14, 0.05, 0.14, M.white_glow, [lx, TOP + H + 0.85, damZ + 0.32]);
  }
  building(kit, 1.6, 1.0, 1.0, 5.9, damZ - 0.3, false);
  // Bank trees and boulders along the tailrace.
  trees(kit, [[-6.4, 1.6], [-6.1, 3.2], [-6.5, 4.8], [-5.6, 6.3], [-3.6, 6.6], [3.6, 6.7]], 21);
  trees(kit, [[-6.8, -5.6], [6.8, -5.7], [-3.0, -6.8], [3.4, -6.8], [0.2, -6.8]], 23, TOP + H + 0.2);
  const br = rng(9);
  for (const [bx, bz] of [[-4.0, 2.2], [3.9, 3.6], [-3.8, 5.4], [4.0, 6.0], [-2.2, 6.8]] as const) {
    kit.add(new THREE.DodecahedronGeometry(0.28 + br() * 0.2, 0), M.rock, tf([bx, TOP + 0.1, bz], [br(), br() * 3, br()], [1, 0.6, 1]));
  }

  g.add(kit.build());

  // Water: reservoir surface, spillway falls, tailrace river, spray.
  const water = new THREE.Mesh(new THREE.PlaneGeometry(W - 2, half + damZ - 0.5), waterMaterial());
  water.rotation.x = -Math.PI / 2;
  water.position.set(0, TOP + H * 0.7, (-half + damZ) / 2);
  g.add(water);
  const slope = Math.atan2(1.5, H);
  const fallLen = Math.hypot(1.5, H);
  for (const gx of gates) {
    const fall = new THREE.Mesh(new THREE.PlaneGeometry(1.6, fallLen), streamMaterial(1.9, 0.9));
    fall.position.set(gx, TOP + H / 2 + 0.05, damZ + 0.95);
    fall.rotation.x = -slope;
    g.add(fall);
  }
  const riverLen = half - damZ - 1.4;
  const river = new THREE.Mesh(new THREE.PlaneGeometry(8.8, riverLen), streamMaterial(0.55, 0.88));
  river.rotation.x = -Math.PI / 2;
  river.rotation.z = Math.PI;
  river.position.set(0, TOP + 0.08, damZ + 1.5 + riverLen / 2);
  g.add(river);
  const spray = plume(gates.map((gx) => new THREE.Vector3(gx, TOP + 0.2, damZ + 1.9)), 10, 1.4, 1.3, new THREE.Color(0.85, 0.95, 1));
  spray.set(0.6);
  g.add(spray.object);

  let level = 0.7;
  return Object.assign(f, {
    setReservoir(pct: number | null) {
      level = pct === null ? 0.7 : Math.max(0.15, Math.min(1, pct / 100));
    },
    update(_dt: number) {
      setFocus(f.focus);
      water.position.y = approach(water.position.y, TOP + 0.4 + (H - 0.5) * level, 1 / 60, 3);
      spray.update();
    },
  });
}

// ---- thermal -------------------------------------------------------------------------

/** Vertical ribs for the cooling-tower shells (colour and bump). */
const ribTex = canvasTexture(256, 8, (ctx) => {
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, 256, 8);
  ctx.fillStyle = "#aeb4bb";
  for (let i = 0; i < 32; i++) ctx.fillRect(i * 8, 0, 2, 8);
});
ribTex.wrapS = THREE.RepeatWrapping;
ribTex.repeat.set(2, 1);
const towerMat = new THREE.MeshStandardMaterial({
  color: 0xd3d7dd, roughness: 0.72, map: ribTex, bumpMap: ribTex, bumpScale: 1.2, side: THREE.DoubleSide,
});

/**
 * Hyperboloid cooling tower with a ribbed shell raised on X-braced legs. Returns the
 * point its steam rises from.
 */
function coolingTower(kit: Kit, x: number, z: number, rb: number, h: number) {
  const legs = 0.6;
  const rw = rb * 0.66;
  const rt = rb * 0.75;
  const yw = 0.72 * h;
  const cb = (rb / rw) ** 2 - 1;
  const ct = (rt / rw) ** 2 - 1;
  const rAt = (y: number) => {
    const k = y < yw ? (y - yw) / (yw - legs) : (y - yw) / (h - yw);
    return rw * Math.sqrt(1 + k * k * (y < yw ? cb : ct));
  };
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i <= 24; i++) {
    const y = legs + (i / 24) * (h - legs);
    pts.push(new THREE.Vector2(rAt(y), y));
  }
  kit.add(new THREE.LatheGeometry(pts, 64), towerMat, tf([x, TOP, z]));
  kit.add(new THREE.TorusGeometry(rt, 0.08, 6, 48), M.light, tf([x, TOP + h, z], [Math.PI / 2, 0, 0]));
  kit.add(new THREE.TorusGeometry(rAt(h - 0.45) + 0.02, 0.06, 6, 48), M.tealSoft, tf([x, TOP + h - 0.45, z], [Math.PI / 2, 0, 0]));
  kit.add(new THREE.TorusGeometry(rb, 0.07, 6, 48), M.light, tf([x, TOP + legs, z], [Math.PI / 2, 0, 0]));
  kit.add(new THREE.TorusGeometry(rb * 1.02, 0.06, 6, 48), M.grey, tf([x, TOP + 0.04, z], [Math.PI / 2, 0, 0]));
  const n = 28;
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * Math.PI * 2;
    const a1 = ((i + 1) / n) * Math.PI * 2;
    const at = (a: number, y: number, r: number) => new THREE.Vector3(x + Math.cos(a) * r, TOP + y, z + Math.sin(a) * r);
    kit.pipe(at(a0, 0.04, rb * 1.02), at(a1, legs, rb), 0.035, M.grey);
    kit.pipe(at(a1, 0.04, rb * 1.02), at(a0, legs, rb), 0.035, M.grey);
  }
  return new THREE.Vector3(x, TOP + h + 0.2, z);
}

/** Square roof fan unit with a spinning rotor; returns the rotor. */
function roofFan(g: THREE.Group, kit: Kit, x: number, y: number, z: number, s = 1) {
  const top = y + 0.28 * s;
  kit.box(1.0 * s, 0.28 * s, 1.0 * s, M.light, [x, y, z]);
  kit.add(new THREE.CylinderGeometry(0.4 * s, 0.4 * s, 0.03, 28), M.dark, tf([x, top + 0.005, z]));
  kit.add(new THREE.TorusGeometry(0.4 * s, 0.04 * s, 6, 28), M.grey, tf([x, top + 0.03, z], [Math.PI / 2, 0, 0]));
  const rotor = new THREE.Group();
  rotor.position.set(x, top + 0.05, z);
  const rk = new Kit();
  for (let i = 0; i < 4; i++) {
    rk.add(new THREE.BoxGeometry(0.34 * s, 0.015, 0.11 * s), M.grey,
      new THREE.Matrix4().makeRotationY((i * Math.PI) / 2).multiply(tf([0.18 * s, 0, 0], [0.35, 0, 0])));
  }
  rk.add(new THREE.CylinderGeometry(0.07 * s, 0.07 * s, 0.05, 12), M.light);
  rotor.add(rk.build(false));
  g.add(rotor);
  return rotor;
}

export function thermal(x: number, z: number): Facility {
  const f = facility("thermal", x, z);
  const g = f.group;
  const setFocus = platform(g, 12, 12);
  const kit = new Kit();
  const tops = [coolingTower(kit, -3.2, -3.0, 2.2, 6.6), coolingTower(kit, -3.5, 2.1, 1.85, 5.6)];

  // Two boiler blocks with window grids and rooftop plant.
  for (const bx of [1.1, 3.75]) {
    kit.box(2.3, 4.6, 2.4, M.white, [bx, TOP, -2.1]);
    for (let row = 0; row < 4; row++) {
      const y = TOP + 1.9 + row * 0.66;
      for (let c = 0; c < 3; c++) {
        kit.box(0.5, 0.34, 0.04, M.glass, [bx - 0.7 + c * 0.7, y, -0.88]);
        kit.box(0.04, 0.34, 0.5, M.glass, [bx + 1.17, y, -2.8 + c * 0.7]);
      }
    }
    kit.box(2.36, 0.14, 2.46, M.light, [bx, TOP + 4.6, -2.1]);
    kit.box(0.6, 0.35, 0.5, M.grey, [bx - 0.5, TOP + 4.74, -1.6]);
    kit.box(0.5, 0.25, 0.8, M.dark, [bx + 0.5, TOP + 4.74, -2.6]);
    kit.box(0.35, 0.2, 0.35, M.grey, [bx + 0.45, TOP + 4.74, -1.35]);
  }

  // Three banded stacks behind the blocks, each ducted into the building.
  const stacks = [0.4, 2.2, 4.0].map((cx) => new THREE.Vector3(cx, 0, -4.5));
  for (const c of stacks) {
    const H = 9.4;
    const r = (y: number) => 0.42 - (0.1 * y) / H;
    kit.box(1.0, 0.5, 1.0, M.grey, [c.x, TOP, c.z]);
    kit.cyl(r(H), r(0), H, M.white, [c.x, TOP, c.z], 24);
    for (const y of [6.3, 7.1, 7.9, 8.7]) kit.cyl(r(y) + 0.015, r(y) + 0.015, 0.4, M.dark, [c.x, TOP + y, c.z], 24);
    kit.add(new THREE.TorusGeometry(r(H) + 0.02, 0.05, 6, 24), M.teal, tf([c.x, TOP + H, c.z], [Math.PI / 2, 0, 0]));
    kit.box(0.5, 0.5, 0.9, M.grey, [c.x, TOP + 2.8, -3.75]);
  }

  // Turbine hall podium: windows, a door, a lit parapet edge, tanks and roof fans.
  kit.box(5.4, 1.5, 4.2, M.white, [2.3, TOP, 1.2]);
  for (let i = 0; i < 5; i++) kit.box(0.55, 0.45, 0.04, M.glass, [0.1 + i * 0.85, TOP + 0.62, 3.32]);
  for (let i = 0; i < 4; i++) kit.box(0.04, 0.45, 0.55, M.glass, [5.02, TOP + 0.62, -0.3 + i * 0.95]);
  kit.box(0.9, 0.95, 0.04, M.dark, [4.35, TOP, 3.32]);
  kit.box(5.44, 0.12, 4.24, M.light, [2.3, TOP + 1.5, 1.2]);
  kit.box(5.44, 0.06, 0.08, M.tealSoft, [2.3, TOP + 1.62, 3.28]);
  kit.box(0.08, 0.06, 4.24, M.tealSoft, [4.98, TOP + 1.62, 1.2]);
  for (const tx of [0.4, 1.65, 2.9, 4.15]) {
    kit.cyl(0.5, 0.5, 0.85, M.light, [tx, TOP + 1.62, 0.1]);
    kit.add(new THREE.SphereGeometry(0.5, 20, 8, 0, Math.PI * 2, 0, Math.PI / 2), M.light, tf([tx, TOP + 2.47, 0.1]));
    kit.cyl(0.52, 0.52, 0.08, M.tealSoft, [tx, TOP + 2.05, 0.1]);
    kit.cyl(0.05, 0.05, 0.3, M.metal, [tx + 0.2, TOP + 2.8, 0.1], 8);
  }
  const fans = [roofFan(g, kit, 0.9, TOP + 1.62, 2.3, 0.9), roofFan(g, kit, 2.2, TOP + 1.62, 2.3, 0.9)];
  kit.box(1.1, 0.45, 0.8, M.grey, [3.9, TOP + 1.62, 2.3]);

  // Steam pipes from the towers into the plant.
  kit.pipe(new THREE.Vector3(-1.5, TOP + 2.2, -2.6), new THREE.Vector3(-0.05, TOP + 2.2, -2.6), 0.16, M.metal);
  kit.pipe(new THREE.Vector3(-1.8, TOP + 1.0, 2.0), new THREE.Vector3(-0.4, TOP + 1.0, 2.0), 0.16, M.metal);
  kit.pipe(new THREE.Vector3(-0.7, TOP + 1.0, 2.0), new THREE.Vector3(-0.7, TOP + 2.2, 2.0), 0.12, M.metal);
  kit.pipe(new THREE.Vector3(-0.7, TOP + 2.2, 2.0), new THREE.Vector3(-0.7, TOP + 2.2, -0.9), 0.12, M.metal);

  // Walled transformer bays, the main transformer and the step-up tower.
  for (const bx of [-4.5, -3.1]) {
    kit.box(1.25, 0.75, 0.1, M.concrete, [bx, TOP, 4.4]);
    kit.box(0.1, 0.75, 1.1, M.concrete, [bx - 0.62, TOP, 4.95]);
    kit.box(0.1, 0.75, 1.1, M.concrete, [bx + 0.62, TOP, 4.95]);
    transformer(kit, bx, 5.0, 0.55);
  }
  transformer(kit, -1.4, 5.0, 0.8);
  exitTower(g, kit, [3.6, 5.2], [0.0, 5.6]);
  g.add(kit.build());

  const steam = plume(tops, 30, 7.5, 3.2);
  g.add(steam.object);
  const smoke = plume(stacks.map((c) => new THREE.Vector3(c.x, TOP + 9.6, c.z)), 12, 4.5, 1.2, new THREE.Color(0.5, 0.52, 0.55));
  g.add(smoke.object);
  const light = beacon(new THREE.Vector3(2.2, TOP + 9.55, -4.5), 1.2);
  g.add(light.object);
  f.update = (dt) => {
    setFocus(f.focus);
    for (const fan of fans) fan.rotation.y += dt * (2 + 6 * f.level);
    steam.set(f.level);
    smoke.set(f.level);
    steam.update();
    smoke.update();
    light.update();
  };
  return f;
}

// ---- solar ---------------------------------------------------------------------------

const panelTex = canvasTexture(128, 96, (ctx) => {
  ctx.fillStyle = "#0e1c2e";
  ctx.fillRect(0, 0, 128, 96);
  ctx.strokeStyle = "#5f7d99";
  ctx.lineWidth = 2;
  for (let i = 0; i <= 8; i++) { ctx.beginPath(); ctx.moveTo(i * 16, 0); ctx.lineTo(i * 16, 96); ctx.stroke(); }
  for (let j = 0; j <= 6; j++) { ctx.beginPath(); ctx.moveTo(0, j * 16); ctx.lineTo(128, j * 16); ctx.stroke(); }
  ctx.strokeStyle = "#c6d3df";
  ctx.lineWidth = 4;
  ctx.strokeRect(0, 0, 128, 96);
});

export function solar(x: number, z: number): Facility {
  const f = facility("solar", x, z);
  const g = f.group;
  const setFocus = platform(g, 12, 12);
  const kit = new Kit();
  const rows = 5;
  const cols = 4;
  const tilt = -0.42;
  const panels = new THREE.InstancedMesh(
    new THREE.BoxGeometry(2.1, 0.07, 1.3),
    [M.dark, M.dark, new THREE.MeshStandardMaterial({ map: panelTex, roughness: 0.22, metalness: 0.55, emissive: 0x0c2f45, emissiveIntensity: 0.5 }), M.dark, M.dark, M.dark],
    rows * cols,
  );
  let n = 0;
  for (let r = 0; r < rows; r++) {
    const pz = -4.9 + r * 1.9;
    for (let c = 0; c < cols; c++) {
      const px = -4.6 + c * 2.3;
      panels.setMatrixAt(n++, tf([px, TOP + 0.85, pz], [tilt, 0, 0]));
      kit.box(0.08, 0.8, 0.08, M.grey, [px - 0.75, TOP, pz]);
      kit.box(0.08, 0.8, 0.08, M.grey, [px + 0.75, TOP, pz]);
    }
    kit.box(9.4, 0.07, 0.1, M.metal, [-1.15, TOP + 0.45, pz]);
    // Cable tray along the row, lit where it feeds the inverters.
    kit.box(8.6, 0.06, 0.16, M.dark, [-0.7, TOP, pz + 0.75]);
  }
  panels.count = n;
  panels.castShadow = true;
  panels.receiveShadow = true;
  g.add(panels);
  // Inverters, control room, step-up tower.
  for (const iz of [-3.4, -0.9, 1.6]) {
    kit.box(0.9, 1.1, 0.9, M.white, [4.6, TOP, iz]);
    kit.box(0.92, 0.1, 0.5, M.teal, [4.6, TOP + 0.8, iz + 0.21]);
  }
  building(kit, 2.6, 1.8, 1.8, -3.4, 4.5);
  transformer(kit, 0.6, 4.6, 0.8);
  exitTower(g, kit, [3.9, 4.4], [5.6, 0.4]);
  g.add(kit.build());

  // A glint sweeping across the panels.
  const glintMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uLevel: { value: 0.5 } },
    vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
    fragmentShader: `uniform float uTime, uLevel; varying vec2 vUv;
      void main(){ float b = fract(uTime * 0.12); float d = abs((vUv.x + vUv.y) * 0.5 - b * 1.4 + 0.2);
        float a = (1.0 - smoothstep(0.0, 0.12, d)) * (0.18 + 0.3 * uLevel);
        gl_FragColor = vec4(vec3(0.6, 1.6, 1.5), a); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const glint = new THREE.Mesh(new THREE.PlaneGeometry(9.4, 9.4), glintMat);
  glint.rotation.x = -Math.PI / 2;
  glint.position.set(-1.15, TOP + 1.2, -1.1);
  g.add(glint);
  f.update = () => {
    setFocus(f.focus);
    glintMat.uniforms.uTime!.value = clock.t;
    glintMat.uniforms.uLevel!.value = f.level;
  };
  return f;
}

// ---- wind ----------------------------------------------------------------------------

function bladeGeometry(len: number) {
  const s = new THREE.Shape();
  s.moveTo(0, -0.1);
  s.quadraticCurveTo(len * 0.25, -0.32, len, -0.04);
  s.lineTo(len, 0.03);
  s.quadraticCurveTo(len * 0.3, 0.12, 0, 0.1);
  s.closePath();
  return new THREE.ExtrudeGeometry(s, { depth: 0.06, bevelEnabled: false });
}

export function wind(x: number, z: number): Facility {
  const f = facility("wind", x, z);
  const g = f.group;
  const setFocus = platform(g, 12, 12);
  const kit = new Kit();
  const blade = bladeGeometry(3.1);
  const rotors: THREE.Group[] = [];
  const spots: [number, number, number][] = [[-3.2, -3.0, 8.4], [2.6, -3.6, 9.2], [-3.4, 2.8, 7.6], [2.4, 2.2, 8.0]];
  for (const [tx, tz, h] of spots) {
    kit.cyl(0.13, 0.26, h, M.white, [tx, TOP, tz], 16);
    kit.cyl(0.5, 0.6, 0.25, M.light, [tx, TOP, tz], 16);
    // Nacelle facing the camera's side (+x +z).
    const head = new THREE.Group();
    head.position.set(tx, TOP + h, tz);
    head.rotation.y = Math.PI / 4;
    const hk = new Kit();
    hk.add(rounded(0.55, 0.5, 1.3, 0.12), M.white, tf([0, 0.1, -0.2]));
    hk.add(new THREE.BoxGeometry(0.56, 0.06, 0.4), M.teal, tf([0, 0.3, -0.5]));
    head.add(hk.build());
    const rotor = new THREE.Group();
    rotor.position.set(0, 0.1, 0.55);
    const rk = new Kit();
    rk.add(new THREE.SphereGeometry(0.22, 16, 12), M.light, tf([0, 0, 0.05], [0, 0, 0], [1, 1, 1.4]));
    for (let i = 0; i < 3; i++) rk.add(blade, M.white, tf([0, 0, -0.03], [0, 0, (i * 2 * Math.PI) / 3]));
    rotor.add(rk.build());
    rotor.rotation.z = tx;
    head.add(rotor);
    g.add(head);
    rotors.push(rotor);
  }
  building(kit, 2.2, 1.4, 1.6, 0.0, -0.2, false);
  transformer(kit, 0.2, 2.0, 0.75);
  exitTower(g, kit, [4.6, -0.8], [5.6, -4.0]);
  trees(kit, [[-5.2, -0.2], [-0.4, -5.2], [-5.3, 5.1], [0.2, 5.3], [4.9, 4.9], [5.2, 2.4], [-1.6, 4.2], [-5.4, -5.0], [4.9, -5.4]], 31);
  // Gravel pads at each turbine base.
  for (const [tx, tz] of spots) kit.add(new THREE.CylinderGeometry(1.0, 1.05, 0.05, 20), M.pad, tf([tx, TOP + 0.025, tz]));
  g.add(kit.build());
  f.update = (dt) => {
    setFocus(f.focus);
    for (const r of rotors) r.rotation.z -= dt * (0.6 + 3.2 * Math.min(1, f.level * 6));
  };
  return f;
}

// ---- cogeneration ----------------------------------------------------------------------

/** Dashes that run along the bagasse conveyor belt. */
const beltTex = canvasTexture(64, 8, (ctx) => {
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, 64, 8);
  ctx.fillStyle = "#ffffff";
  for (let i = 0; i < 4; i++) ctx.fillRect(i * 16, 2, 7, 4);
});
beltTex.wrapS = THREE.RepeatWrapping;

/** Arched window with a frame, mullion and transom, on a wall facing +z (or +x when side). */
function archWindow(kit: Kit, x: number, y: number, z: number, w: number, h: number, side = false) {
  const s = new THREE.Shape();
  s.moveTo(-w / 2, 0);
  s.lineTo(w / 2, 0);
  s.lineTo(w / 2, h - w / 2);
  s.absarc(0, h - w / 2, w / 2, 0, Math.PI, false);
  s.closePath();
  const ry = side ? Math.PI / 2 : 0;
  const pane = new THREE.ExtrudeGeometry(s, { depth: 0.04, bevelEnabled: false, curveSegments: 10 });
  kit.add(pane, M.light, tf([x, y - 0.06, z], [0, ry, 0], [1.22, 1.08, 1]));
  kit.add(pane, M.glass, tf(side ? [x + 0.02, y, z] : [x, y, z + 0.02], [0, ry, 0]));
  if (side) {
    kit.box(0.03, h - 0.08, 0.05, M.light, [x + 0.07, y, z]);
    kit.box(0.03, 0.05, w, M.light, [x + 0.07, y + 0.55 * h, z]);
  } else {
    kit.box(0.05, h - 0.08, 0.03, M.light, [x, y, z + 0.07]);
    kit.box(w, 0.05, 0.03, M.light, [x, y + 0.55 * h, z + 0.07]);
  }
}

/** Cane truck facing +x: cab, flatbed with a load of cane, wheels. */
function caneTruck(kit: Kit, x: number, z: number) {
  kit.box(0.5, 0.52, 0.6, M.white, [x + 0.78, TOP + 0.12, z]);
  kit.box(0.04, 0.2, 0.5, M.glass, [x + 1.03, TOP + 0.38, z]);
  kit.box(1.3, 0.1, 0.64, M.grey, [x - 0.12, TOP + 0.12, z]);
  kit.box(1.22, 0.42, 0.58, M.leaf, [x - 0.12, TOP + 0.22, z]);
  for (const sx of [-0.7, 0.46]) kit.box(0.05, 0.5, 0.64, M.dark, [x + sx, TOP + 0.2, z]);
  for (const wx of [-0.5, 0.1, 0.8]) {
    for (const wz of [-0.3, 0.3]) kit.add(new THREE.CylinderGeometry(0.14, 0.14, 0.1, 12), M.dark, tf([wx + x, TOP + 0.14, z + wz], [Math.PI / 2, 0, 0]));
  }
}

/** Lightning-bolt emblem on a dark disc, on a wall facing +z. */
function emblem(kit: Kit, x: number, y: number, z: number, r: number) {
  kit.add(new THREE.CylinderGeometry(r, r, 0.04, 32), M.dark, tf([x, y, z + 0.02], [Math.PI / 2, 0, 0]));
  kit.add(new THREE.TorusGeometry(r, 0.035, 6, 32), M.teal, tf([x, y, z + 0.04]));
  const b = new THREE.Shape();
  const k = r / 0.3;
  b.moveTo(0.06 * k, 0.22 * k);
  b.lineTo(-0.11 * k, -0.03 * k);
  b.lineTo(-0.01 * k, -0.03 * k);
  b.lineTo(-0.06 * k, -0.22 * k);
  b.lineTo(0.11 * k, 0.04 * k);
  b.lineTo(0.01 * k, 0.04 * k);
  b.closePath();
  kit.add(new THREE.ExtrudeGeometry(b, { depth: 0.03, bevelEnabled: false }), M.teal, tf([x, y, z + 0.04]));
}

/** Matrix that lays local +x along a→b, keeping local +y as close to up as possible. */
function along(a: THREE.Vector3, b: THREE.Vector3, lift = 0) {
  const d = b.clone().sub(a).normalize();
  const up = new THREE.Vector3(0, 1, 0).addScaledVector(d, -d.y).normalize();
  const side = new THREE.Vector3().crossVectors(d, up);
  const m = new THREE.Matrix4().makeBasis(d, up, side);
  return m.setPosition(a.clone().add(b).multiplyScalar(0.5).addScaledVector(up, lift));
}

/**
 * A sugar-mill cogeneration plant: a bagasse-fired boiler hall with arched windows,
 * roof grilles and a banded stack, small cooling towers, the cane mill in front with
 * cane trucks, and a bagasse pile with a conveyor feeding the boiler.
 */
export function cogen(x: number, z: number): Facility {
  const f = facility("cogen", x, z);
  const g = f.group;
  const setFocus = platform(g, 11, 11);
  const kit = new Kit();
  const towerTops = [coolingTower(kit, -3.6, -2.0, 1.25, 3.6), coolingTower(kit, -3.5, 1.7, 1.1, 3.1)];

  // Boiler hall: plinth, pilasters between arched windows, cornice with a lit edge.
  const RF = TOP + 3.03;
  kit.box(4.0, 3.0, 3.2, M.white, [0.6, TOP, -1.0]);
  kit.box(4.08, 0.35, 3.28, M.light, [0.6, TOP, -1.0]);
  kit.box(4.16, 0.18, 3.36, M.light, [0.6, TOP + 2.85, -1.0]);
  kit.box(4.16, 0.05, 0.06, M.tealSoft, [0.6, RF, 0.66]);
  kit.box(0.06, 0.05, 3.36, M.tealSoft, [2.66, RF, -1.0]);
  for (const px of [-1.4, -0.4, 0.6, 1.6, 2.6]) kit.box(0.18, 2.5, 0.08, M.light, [px, TOP + 0.35, 0.64]);
  for (const pz of [-2.6, -1.53, -0.47, 0.6]) kit.box(0.08, 2.5, 0.18, M.light, [2.64, TOP + 0.35, pz]);
  for (const ax of [-0.9, 0.1, 1.1, 2.1]) archWindow(kit, ax, TOP + 0.6, 0.6, 0.56, 1.85);
  for (const az of [-2.07, -1.0, 0.07]) archWindow(kit, 2.6, TOP + 0.6, az, 0.56, 1.85, true);

  // Roof: a headhouse with the emblem, three slatted grilles, the stack at the back.
  kit.box(1.5, 0.9, 1.3, M.white, [-0.5, RF, -0.5]);
  kit.box(1.56, 0.1, 1.36, M.light, [-0.5, RF + 0.9, -0.5]);
  emblem(kit, -0.5, RF + 0.45, 0.15, 0.3);
  for (const cz of [-2.15, -1.2, -0.25]) {
    kit.box(2.0, 0.12, 0.85, M.light, [1.45, RF, cz]);
    for (let i = 0; i < 9; i++) kit.box(0.1, 0.07, 0.72, M.dark, [0.61 + i * 0.21, RF + 0.12, cz]);
  }
  const H = 5.0;
  const r = (y: number) => 0.36 - (0.08 * y) / H;
  kit.box(1.0, 0.4, 1.0, M.grey, [-0.6, RF, -2.0]);
  kit.cyl(r(H), r(0), H, M.white, [-0.6, RF, -2.0], 24);
  for (const y of [2.7, 3.4, 4.1]) kit.cyl(r(y) + 0.015, r(y) + 0.015, 0.35, M.dark, [-0.6, RF + y, -2.0], 24);
  kit.add(new THREE.TorusGeometry(r(H) + 0.02, 0.045, 6, 24), M.teal, tf([-0.6, RF + H, -2.0], [Math.PI / 2, 0, 0]));

  // Steam lines from the cooling towers.
  kit.pipe(new THREE.Vector3(-2.35, TOP + 1.2, -2.0), new THREE.Vector3(-1.4, TOP + 1.2, -2.0), 0.13, M.metal);
  kit.pipe(new THREE.Vector3(-2.45, TOP + 0.9, 1.3), new THREE.Vector3(-1.65, TOP + 0.9, 1.3), 0.12, M.metal);
  kit.pipe(new THREE.Vector3(-1.65, TOP + 0.9, 1.3), new THREE.Vector3(-1.65, TOP + 0.9, 0.2), 0.12, M.metal);
  kit.pipe(new THREE.Vector3(-1.65, TOP + 0.9, 0.2), new THREE.Vector3(-1.35, TOP + 0.9, 0.2), 0.12, M.metal);

  // Cane mill: a long low shed with a window band, door and lit roof edge.
  kit.box(5.2, 1.15, 1.6, M.white, [1.0, TOP, 2.8]);
  kit.box(5.4, 0.14, 1.8, M.light, [1.0, TOP + 1.15, 2.8]);
  kit.box(5.4, 0.05, 0.06, M.tealSoft, [1.0, TOP + 1.29, 3.72]);
  for (let i = 0; i < 6; i++) kit.box(0.42, 0.3, 0.04, M.glass, [-1.1 + i * 0.65, TOP + 0.55, 3.61]);
  kit.box(0.7, 0.8, 0.04, M.dark, [3.0, TOP, 3.61]);
  for (const wz of [2.4, 3.1]) kit.box(0.04, 0.3, 0.42, M.glass, [3.61, TOP + 0.55, wz]);

  // Yard road with two cane trucks.
  kit.box(7.6, 0.03, 0.9, M.pad, [0.4, TOP, 4.55]);
  caneTruck(kit, -2.3, 4.55);
  caneTruck(kit, 1.4, 4.55);

  // Bagasse pile and the conveyor that feeds the boiler from it.
  kit.add(new THREE.IcosahedronGeometry(1, 1), M.bagasse, tf([4.3, TOP - 0.2, -3.6], [0, 0.3, 0], [0.9, 1.35, 1.3]));
  kit.add(new THREE.IcosahedronGeometry(1, 1), M.bagasse, tf([4.25, TOP - 0.25, -1.9], [0, 1.1, 0], [0.85, 1.05, 1.05]));
  kit.add(new THREE.IcosahedronGeometry(1, 1), M.bagasse, tf([3.75, TOP - 0.3, -4.5], [0, 0.7, 0], [0.6, 0.75, 0.55]));
  const a = new THREE.Vector3(4.5, TOP + 1.0, -3.9);
  const b = new THREE.Vector3(2.62, TOP + 2.6, -2.2);
  const len = a.distanceTo(b);
  kit.add(new THREE.BoxGeometry(len, 0.14, 0.5), M.grey, along(a, b));
  for (const sd of [-0.27, 0.27]) {
    kit.add(new THREE.BoxGeometry(len, 0.1, 0.05), M.light, along(a, b, 0.1).multiply(tf([0, 0, sd])));
  }
  const mid = a.clone().lerp(b, 0.5);
  kit.box(0.14, mid.y - TOP, 0.14, M.grey, [mid.x, TOP, mid.z]);
  kit.box(0.6, 0.1, 0.14, M.grey, [mid.x, mid.y - 0.3, mid.z]);
  kit.box(0.5, 0.45, 0.6, M.light, [2.85, TOP + 2.35, -2.2]);
  beltTex.repeat.set(len / 0.6, 1);
  const belt = new THREE.Mesh(
    new THREE.PlaneGeometry(len, 0.4).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: beltTex, color: TEAL.clone().multiplyScalar(0.9), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
  );
  belt.applyMatrix4(along(a, b, 0.08));
  g.add(belt);

  transformer(kit, 0.6, -4.0, 0.75);
  exitTower(g, kit, [-4.2, -4.4], [-1.5, -5.0]);
  trees(kit, [[-4.95, 3.6], [-4.9, 4.9], [4.9, 4.9], [4.9, 2.7], [4.9, 1.0]], 51);
  g.add(kit.build());

  const smoke = plume([new THREE.Vector3(-0.6, RF + H + 0.2, -2.0)], 18, 4.5, 1.6, new THREE.Color(0.62, 0.64, 0.66));
  g.add(smoke.object);
  const steam = plume(towerTops, 14, 4, 1.8);
  g.add(steam.object);
  const light = beacon(new THREE.Vector3(-0.6, RF + H + 0.12, -2.0), 2.1);
  g.add(light.object);
  f.update = (dt) => {
    setFocus(f.focus);
    const k = Math.min(1, f.level * 8);
    smoke.set(k);
    steam.set(k);
    smoke.update();
    steam.update();
    light.update();
    beltTex.offset.x -= dt * (0.3 + 0.9 * k);
  };
  return f;
}

// ---- substation and city -------------------------------------------------------------

export function substation(x: number, z: number): Facility & { tower: { object: THREE.LineSegments; tips: THREE.Vector3[] } } {
  const f = facility("grid", x, z);
  const g = f.group;
  const setFocus = platform(g, 11, 11);
  const kit = new Kit();
  kit.box(10.0, 0.04, 10.0, new THREE.MeshStandardMaterial({ color: 0x34383d, roughness: 1 }), [0, TOP, 0]);
  for (const tx of [-2.8, 0, 2.8]) transformer(kit, tx, 2.2, 1.05);
  // Busbar gantries.
  for (const gz of [-1.6, 0.4]) {
    for (const gx of [-4.0, 4.0]) kit.box(0.18, 3.6, 0.18, M.light, [gx, TOP, gz]);
    kit.box(8.2, 0.18, 0.18, M.light, [0, TOP + 3.5, gz]);
    for (const bx of [-2.8, 0, 2.8]) kit.cyl(0.06, 0.08, 0.6, M.white, [bx, TOP + 2.9, gz]);
  }
  for (const bx of [-2.8, 0, 2.8]) kit.box(0.05, 0.05, 2.0, M.teal, [bx, TOP + 2.95, -0.6]);
  building(kit, 3.0, 1.6, 1.8, -2.8, -3.8);
  // Perimeter fence with a gap where the hub's conduit comes in, and lightning masts.
  fence(kit, [[-4.95, -1.1], [-4.95, -4.95], [4.95, -4.95], [4.95, 4.95], [-4.95, 4.95], [-4.95, 1.1]]);
  for (const [mx, mz] of [[-4.3, 4.3], [4.3, 4.3], [4.3, -1.0]] as const) kit.cyl(0.03, 0.08, 4.6, M.light, [mx, TOP, mz], 6);
  g.add(kit.build());
  const tower = pylon(9.5, 2.0, 2.2);
  tower.object.position.set(3, TOP, -4.5);
  g.add(tower.object);
  const lights = [beacon(new THREE.Vector3(3, TOP + 9.6, -4.5), 0.4)];
  for (const l of lights) g.add(l.object);
  return Object.assign(f, {
    tower,
    update() {
      setFocus(f.focus);
      for (const l of lights) l.update();
    },
  });
}

function windowTexture(seed: number) {
  const r = rng(seed);
  return canvasTexture(64, 128, (ctx) => {
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, 64, 128);
    for (let y = 6; y < 124; y += 10) {
      for (let x = 5; x < 60; x += 9) {
        const lit = r();
        if (lit < 0.45) continue;
        ctx.fillStyle = lit > 0.86 ? "#ffd9a0" : lit > 0.62 ? "#7ff5e3" : "#2a6f73";
        ctx.fillRect(x, y, 5, 5);
      }
    }
  });
}

export function city(x: number, z: number): Facility & { tower: { object: THREE.LineSegments; tips: THREE.Vector3[] } } {
  const f = facility("city", x, z);
  const g = f.group;
  const setFocus = platform(g, 12, 12);
  // The glowing grid deck, as on the "load" platform of the reference.
  const deckMat = new THREE.MeshStandardMaterial({
    color: 0x0f1d1c, roughness: 0.6, emissive: TEAL, emissiveMap: gridTexture(10), emissiveIntensity: 0.55,
  });
  const deck = new THREE.Mesh(new THREE.BoxGeometry(11.2, 0.05, 11.2), deckMat);
  deck.position.y = TOP + 0.03;
  deck.receiveShadow = true;
  g.add(deck);
  const blocks: [number, number, number, number, number][] = [
    [-3.2, -3.4, 2.2, 7.2, 2.2], [-0.4, -3.6, 2.0, 5.4, 2.0], [2.6, -3.2, 2.4, 6.4, 2.0],
    [-3.6, -0.4, 2.0, 4.2, 2.4], [-0.6, -0.6, 2.4, 3.2, 2.2], [3.4, -0.2, 1.6, 4.6, 1.8],
    [-3.2, 2.6, 2.2, 2.6, 1.8], [-0.4, 2.4, 2.0, 3.8, 2.0], [2.5, 2.3, 1.6, 2.8, 1.4],
  ];
  const winMats: THREE.MeshStandardMaterial[] = [];
  blocks.forEach(([bx, bz, w, h, d], i) => {
    const tex = windowTexture(11 + i);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(Math.max(1, Math.round(w / 1.2)), Math.max(1, Math.round(h / 1.8)));
    const mat = new THREE.MeshStandardMaterial({ color: 0xc7ccd3, roughness: 0.55, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.7 });
    winMats.push(mat);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), [mat, mat, M.light, M.light, mat, mat]);
    mesh.position.set(bx, TOP + h / 2, bz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    g.add(mesh);
  });
  const kit = new Kit();
  kit.cyl(0.04, 0.08, 2.2, M.light, [-3.2, TOP + 7.2, -3.4], 8);
  kit.box(1.6, 0.1, 1.6, M.tealSoft, [-0.4, TOP + 5.4, -3.6]);
  // Rooftops: parapets, plant boxes and masts; a helipad on the low block.
  const rr = rng(41);
  blocks.forEach(([bx, bz, w, h, d], i) => {
    const y = TOP + h;
    kit.box(w, 0.12, 0.08, M.light, [bx, y, bz - d / 2 + 0.04]);
    kit.box(w, 0.12, 0.08, M.light, [bx, y, bz + d / 2 - 0.04]);
    kit.box(0.08, 0.12, d, M.light, [bx - w / 2 + 0.04, y, bz]);
    kit.box(0.08, 0.12, d, M.light, [bx + w / 2 - 0.04, y, bz]);
    if (i === 0 || i === 1 || i === 4) return;
    for (let k = 0; k < 2; k++) {
      kit.box(0.45, 0.3, 0.35, M.grey, [bx + (rr() - 0.5) * (w - 0.8), y, bz + (rr() - 0.5) * (d - 0.8)]);
    }
    if (h > 4) kit.cyl(0.02, 0.04, 1.2, M.light, [bx + w / 4, y, bz - d / 4], 6);
  });
  kit.cyl(0.75, 0.75, 0.06, M.dark, [-0.6, TOP + 3.2, -0.6], 24);
  kit.add(new THREE.TorusGeometry(0.62, 0.04, 6, 32), M.teal, tf([-0.6, TOP + 3.27, -0.6], [Math.PI / 2, 0, 0]));
  // Streets between the blocks.
  const streets: [THREE.Vector3, THREE.Vector3][] = [
    [new THREE.Vector3(-5.4, 0, -1.9), new THREE.Vector3(5.4, 0, -1.9)],
    [new THREE.Vector3(1.1, 0, -5.4), new THREE.Vector3(1.1, 0, 5.4)],
    [new THREE.Vector3(-1.95, 0, 5.4), new THREE.Vector3(-1.95, 0, -5.4)],
  ];
  for (const [a, b] of streets) {
    const len = a.distanceTo(b);
    const alongX = Math.abs(b.x - a.x) > 0.1;
    kit.box(alongX ? len : 0.5, 0.03, alongX ? 0.5 : len, M.pad, [(a.x + b.x) / 2, TOP + 0.05, (a.z + b.z) / 2]);
  }
  for (const [lx, lz] of [[-4.8, -2.35], [-0.6, -2.35], [4.5, -2.35], [1.55, 4.6], [1.55, 0.8], [-2.3, 4.6], [-2.3, 0.4]] as const) {
    kit.box(0.04, 0.7, 0.04, M.light, [lx, TOP, lz]);
    kit.box(0.12, 0.04, 0.12, M.white_glow, [lx, TOP + 0.7, lz]);
  }
  g.add(kit.build());

  // Traffic: head and tail lights moving both ways along each street.
  const cars: { s: number; street: number; dir: 1 | -1; speed: number }[] = [];
  const cr = rng(5);
  streets.forEach((_, si) => {
    for (let k = 0; k < 6; k++) cars.push({ s: cr(), street: si, dir: k % 2 ? 1 : -1, speed: 0.06 + cr() * 0.05 });
  });
  const carPos = new Float32Array(cars.length * 3);
  const carCol = new Float32Array(cars.length * 3);
  cars.forEach((c, i) => carCol.set(c.dir > 0 ? [2.2, 2.1, 1.9] : [2.4, 0.5, 0.25], i * 3));
  const carGeo = new THREE.BufferGeometry();
  carGeo.setAttribute("position", new THREE.BufferAttribute(carPos, 3));
  carGeo.setAttribute("color", new THREE.BufferAttribute(carCol, 3));
  const carMat = new THREE.PointsMaterial({
    map: softDot, vertexColors: true, size: 4, sizeAttenuation: false, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const carPts = new THREE.Points(carGeo, carMat);
  carPts.frustumCulled = false;
  g.add(carPts);
  const tmp = new THREE.Vector3();
  const side = new THREE.Vector3();
  const tower = pylon(9.5, 2.0, 2.2);
  tower.object.position.set(3, TOP, 4.5);
  g.add(tower.object);
  const lights = [beacon(new THREE.Vector3(-3.2, TOP + 9.5, -3.4), 0), beacon(new THREE.Vector3(3, TOP + 9.6, 4.5), 2)];
  for (const l of lights) g.add(l.object);
  f.update = () => {
    setFocus(f.focus);
    deckMat.emissiveIntensity = 0.45 + 0.25 * Math.sin(clock.t * 1.6) + 0.5 * f.focus;
    for (const l of lights) l.update();
    cars.forEach((c, i) => {
      const [a, b] = streets[c.street]!;
      const t = (((c.s + clock.t * c.speed * c.dir) % 1) + 1) % 1;
      tmp.copy(a).lerp(b, t);
      side.set(b.z - a.z, 0, a.x - b.x).normalize().multiplyScalar(0.14 * c.dir);
      carPos.set([tmp.x + side.x, TOP + 0.12, tmp.z + side.z], i * 3);
    });
    carGeo.attributes.position!.needsUpdate = true;
    carMat.size = Math.max(2.5, view.pxPerUnit * 0.32);
  };
  return Object.assign(f, { tower });
}
