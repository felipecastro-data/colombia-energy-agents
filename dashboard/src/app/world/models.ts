// The facilities of the grid world: the energy hub, the five plant types, the substation and
// the city. Their static models come from Blender (blender/build_world.py, one file for
// desktops and a lighter one for phones); this file adds what moves: water, steam, rotors,
// traffic and highlights. Positions here must match the ones in build_world.py.

import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { beacon, clock, plainWater, plume, streamMaterial, underGlow, view, waterMaterial } from "./fx";
import { approach, canvasTexture, Kit, M, rng, softDot, SURFACE, TEAL, tf } from "./kit";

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
  /** Output level 0..1, drives animation intensity. */
  level: number;
  update(dt: number): void;
}

export const TOP = 0.86;
const S = 18;

// ---- loading -------------------------------------------------------------------------

export interface Models {
  /** The static model of a facility, or "land", "rotor" and the instanced trees. */
  take(name: string): THREE.Object3D;
  trees: THREE.Object3D[];
}

/** Fetches and unpacks the world's models. */
export async function loadModels(lite: boolean): Promise<Models> {
  const url = lite ? "/models/world-lite.glb.gz" : "/models/world.glb.gz";
  const res = await fetch(url);
  if (!res.ok) throw new Error(`3D models: HTTP ${res.status}`);
  let data = await res.arrayBuffer();
  const [b0, b1] = new Uint8Array(data, 0, 2);
  if (b0 === 0x1f && b1 === 0x8b) { // still gzipped (a host may already have unpacked it)
    data = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  }
  const { scene } = await new GLTFLoader().parseAsync(data, "");
  const water = waterMaterial();
  scene.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const name = (o.material as THREE.Material).name;
    const lit = name === "window" || name === "lamp" || name === "glow" || name === "price";
    o.material = name === "water" ? water : SURFACE[name as keyof typeof SURFACE];
    o.castShadow = !lit && name !== "water";
    o.receiveShadow = !lit && name !== "water";
    if (o instanceof THREE.InstancedMesh) o.frustumCulled = false;
  });
  const parts = new Map(scene.children.map((c) => [c.name, c]));
  return {
    take(name) {
      const part = parts.get(name);
      if (!part) throw new Error(`3D models: "${name}" is missing`);
      return part;
    },
    trees: scene.children.filter((c) => /_(leaf|matte)$/.test(c.name)),
  };
}

/** The accent glow under a platform when hovered or selected. */
function highlight(group: THREE.Group, w: number, round = false) {
  const glow = round ? roundGlow(w) : underGlow(w, w);
  group.add(glow);
  return (focus: number) => {
    glow.visible = focus > 0.01;
    (glow.material as THREE.MeshBasicMaterial).opacity = 0.9 * focus;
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
  mesh.position.y = 0.09;
  return mesh;
}

/** Label anchors (world space): beside each model, clear of what it shows. */
const ANCHORS: Record<NodeKey, [number, number, number, Facility["side"], number]> = {
  hub: [0, 7.6, 0, "top", 7.4],
  hydro: [-25.5, 6.2, -10.5, "left", 5.6],
  thermal: [3.6, 12.2, -21.6, "top", 8.2],
  solar: [-24.4, 2.0, -2.5, "left", 3.0],
  wind: [-11.2, 0, 21.5, "left", 5.4],
  cogen: [-2.5, 0, 25.5, "left", 8.2],
  grid: [23.8, 0.4, 2.2, "right", 5],
  city: [18, 11.4, -18, "top", 9.8],
};

function facility(key: NodeKey, x: number, z: number, models: Models) {
  const group = new THREE.Group();
  group.position.set(x, 0, z);
  group.userData.node = key;
  group.add(models.take(key));
  const [ax, ay, az, side, topY] = ANCHORS[key];
  const f: Facility = {
    key, group, anchor: new THREE.Vector3(ax, ay, az), side, top: new THREE.Vector3(x, topY, z),
    focus: 0, level: 0.5, update: () => {},
  };
  return f;
}

/** Wire attachment points of a transmission tower (`pylon` in build_world.py), lower arm first. */
export function pylonTips(at: THREE.Vector3, h = 9.5, arm = 2.2): THREE.Vector3[] {
  return [0.7 * h, 0.8 * h].flatMap((y) => [-arm, arm].map((x) => new THREE.Vector3(at.x + x, at.y + y - 0.45, at.z)));
}

/** The line's three towers: substation, middle, city. */
export const TOWERS = [new THREE.Vector3(S + 3, TOP, -3.9), new THREE.Vector3(S + 3, 0, -9), new THREE.Vector3(S + 3, TOP, -S + 4.5)];

// ---- hub -----------------------------------------------------------------------------

function hub(models: Models): Facility {
  const f = facility("hub", 0, 0, models);
  const g = f.group;
  const setFocus = highlight(g, 10.4, true);

  // Two tilted orbit rings around the coin.
  const orbits = new THREE.Group();
  orbits.position.y = TOP + 4.3;
  const orbitMeshes = [0.5, -0.65].map((tilt, i) => {
    const m = new THREE.Mesh(new THREE.TorusGeometry(3.0 + i * 0.35, 0.035, 6, 128), M.glow);
    m.rotation.set(Math.PI / 2 + tilt, 0, 0);
    const holder = new THREE.Group();
    holder.add(m);
    orbits.add(holder);
    return holder;
  });
  g.add(orbits);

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
    map: softDot, color: TEAL.clone().multiplyScalar(1.6), size: 5, sizeAttenuation: false,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  sparks.frustumCulled = false;
  g.add(sparks);
  const r = rng(7);
  const sparkSeed = Array.from({ length: sparkCount }, () => [r(), r(), r()] as const);

  f.update = (dt) => {
    setFocus(f.focus);
    const t = clock.t;
    sparks.material.size = Math.max(2, view.pxPerUnit * 0.3);
    coin.position.y = TOP + 4.3 + Math.sin(t * 1.4) * 0.22;
    coin.rotation.y = Math.PI / 4 + Math.sin(t * 0.6) * 0.22;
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

export type Hydro = Facility & { setReservoir(pct: number | null): void };

function hydro(models: Models): Hydro {
  const f = facility("hydro", -S, -S, models);
  const g = f.group;
  const W = 15;
  const H = 3.8;
  const half = W / 2 - 0.4;
  const damZ = -0.6;
  const setFocus = highlight(g, W);

  // Water: reservoir surface, spillway chutes, tailrace, the drop into the river, spray.
  const water = new THREE.Mesh(plainWater(new THREE.PlaneGeometry(W - 2.3, half + damZ - 0.9), 0.5), waterMaterial());
  water.rotation.x = -Math.PI / 2;
  water.position.set(0, TOP + H * 0.7, (-half + damZ) / 2 - 0.1);
  g.add(water);
  const gates = [-3.2, 0, 3.2];
  const slope = Math.atan2(1.45, H);
  const fallLen = Math.hypot(1.45, H);
  for (const gx of gates) {
    const fall = new THREE.Mesh(new THREE.PlaneGeometry(1.72, fallLen), streamMaterial(1.9, 1));
    fall.position.set(gx, TOP + H / 2 + 0.06, damZ + 0.95);
    fall.rotation.x = -slope;
    g.add(fall);
  }
  const riverLen = half - damZ - 1.2;
  const river = new THREE.Mesh(plainWater(new THREE.PlaneGeometry(8.7, riverLen), 0.2, 1), waterMaterial());
  river.rotation.x = -Math.PI / 2;
  river.position.set(0, TOP + 0.09, damZ + 1.6 + riverLen / 2);
  g.add(river);
  const drop = new THREE.PlaneGeometry(3.4, 1, 1, 4);
  const edge: [number, number][] = [[TOP + 0.1, half + 0.1], [TOP + 0.1, W / 2 + 0.05], [0.6, W / 2 + 0.22], [0.1, W / 2 + 0.3], [-0.24, W / 2 + 0.45]];
  const dp = drop.attributes.position!;
  for (let i = 0; i < dp.count; i++) dp.setXYZ(i, dp.getX(i), ...edge[Math.floor(i / 2)]!);
  g.add(new THREE.Mesh(drop, streamMaterial(0.9, 1)));
  const spray = plume([...gates.map((gx) => new THREE.Vector3(gx, TOP + 0.2, damZ + 2.1)), new THREE.Vector3(0, 0, W / 2 + 0.6)], 10, 1.4, 1.3, new THREE.Color(0.95, 0.95, 0.95));
  g.add(spray.object);

  let level = 0.7;
  return Object.assign(f, {
    setReservoir(pct: number | null) {
      // 40% to 95% full spans the visible height, so a month's change shows.
      level = pct === null ? 0.7 : THREE.MathUtils.clamp((pct - 40) / 55, 0, 1);
    },
    update(dt: number) {
      setFocus(f.focus);
      water.position.y = approach(water.position.y, TOP + 0.9 + (H - 1.0) * level, dt, 3);
      spray.set(f.level);
      spray.update();
    },
  });
}

// ---- thermal -------------------------------------------------------------------------

/** The spinning rotor of a roof fan (its housing is part of the Blender model). */
function roofFan(g: THREE.Group, x: number, y: number, z: number, s = 1) {
  const top = y + 0.28 * s;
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

function thermal(models: Models): Facility {
  const f = facility("thermal", 0, -S, models);
  const g = f.group;
  const setFocus = highlight(g, 12);
  const fans = [3.55, 4.55].map((x) => roofFan(g, x, TOP + 1.5, 2.3, 0.85));
  const steam = plume([new THREE.Vector3(-3.2, TOP + 6.5, -3), new THREE.Vector3(-3.5, TOP + 5.5, 2.1)], 30, 7.5, 3.2, new THREE.Color(0.86, 0.88, 0.9));
  g.add(steam.object);
  const smoke = plume([0.4, 2.2, 4.0].map((x) => new THREE.Vector3(x, TOP + 9.5, -4.5)), 12, 4.5, 1.2, new THREE.Color(0.5, 0.5, 0.52));
  g.add(smoke.object);
  const light = beacon(new THREE.Vector3(2.2, TOP + 9.55, -4.5), 1.2);
  g.add(light.object);
  f.update = (dt) => {
    setFocus(f.focus);
    for (const fan of fans) fan.rotation.y += dt * (2 + 6 * f.level);
    for (const p of [steam, smoke]) {
      p.set(f.level);
      p.update();
    }
    light.update();
  };
  return f;
}

// ---- solar ---------------------------------------------------------------------------

const panelTex = canvasTexture(128, 96, (ctx) => {
  ctx.fillStyle = "#17375f";
  ctx.fillRect(0, 0, 128, 96);
  ctx.strokeStyle = "#4d79ad";
  ctx.lineWidth = 2;
  for (let i = 0; i <= 8; i++) { ctx.beginPath(); ctx.moveTo(i * 16, 0); ctx.lineTo(i * 16, 96); ctx.stroke(); }
  for (let j = 0; j <= 6; j++) { ctx.beginPath(); ctx.moveTo(0, j * 16); ctx.lineTo(128, j * 16); ctx.stroke(); }
  ctx.strokeStyle = "#d5dde4";
  ctx.lineWidth = 4;
  ctx.strokeRect(0, 0, 128, 96);
});

function solar(models: Models): Facility {
  const f = facility("solar", -S, 0, models);
  const g = f.group;
  const setFocus = highlight(g, 12);
  const face = new THREE.MeshStandardMaterial({ map: panelTex, roughness: 0.18, metalness: 0.45, emissive: 0x0c2f55, emissiveIntensity: 0.35 });
  const panels = new THREE.InstancedMesh(new THREE.BoxGeometry(2.1, 0.07, 1.3), [M.light, M.light, face, M.dark, M.light, M.dark], 20);
  for (let i = 0; i < 20; i++) {
    panels.setMatrixAt(i, tf([-4.6 + (i % 4) * 2.3, TOP + 0.85, -4.9 + Math.floor(i / 4) * 1.9], [0.42, 0, 0]));
  }
  panels.castShadow = true;
  panels.receiveShadow = true;
  g.add(panels);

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

function wind(models: Models): Facility {
  const f = facility("wind", -S, S, models);
  const g = f.group;
  const setFocus = highlight(g, 12);
  const spots: [number, number, number][] = [[-3.2, -3.0, 8.4], [2.6, -3.6, 9.2], [-3.4, 2.8, 7.6], [2.4, 2.2, 8.0]];
  const rotors = spots.map(([x, z, h]) => {
    const head = new THREE.Group(); // faces the camera's side (+x +z), like the nacelles
    head.position.set(x, TOP + h + 0.1, z);
    head.rotation.y = Math.PI / 4;
    const rotor = new THREE.Group();
    rotor.position.z = 0.55;
    rotor.rotation.z = x;
    const blades = models.take("rotor").clone();
    blades.traverse((o) => { o.castShadow = false; });
    rotor.add(blades);
    head.add(rotor);
    g.add(head);
    return rotor;
  });
  f.update = (dt) => {
    setFocus(f.focus);
    for (const r of rotors) r.rotation.z -= dt * (0.4 + 3.2 * Math.min(1, f.level * 6));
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

/** Matrix that lays local +x along a→b, keeping local +y as close to up as possible. */
function along(a: THREE.Vector3, b: THREE.Vector3, lift = 0) {
  const d = b.clone().sub(a).normalize();
  const up = new THREE.Vector3(0, 1, 0).addScaledVector(d, -d.y).normalize();
  const side = new THREE.Vector3().crossVectors(d, up);
  const m = new THREE.Matrix4().makeBasis(d, up, side);
  return m.setPosition(a.clone().add(b).multiplyScalar(0.5).addScaledVector(up, lift));
}

function cogen(models: Models): Facility {
  const f = facility("cogen", 0, S, models);
  const g = f.group;
  const setFocus = highlight(g, 11);
  const a = new THREE.Vector3(4.5, TOP + 1.1, -3.9);
  const b = new THREE.Vector3(2.62, TOP + 2.6, -2.2);
  const len = a.distanceTo(b);
  beltTex.repeat.set(len / 0.6, 1);
  const belt = new THREE.Mesh(
    new THREE.PlaneGeometry(len, 0.3).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: beltTex, color: 0xd9b56a, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
  );
  belt.applyMatrix4(along(a, b, 0.26));
  g.add(belt);
  const chimney = new THREE.Vector3(-0.6, TOP + 8, -2.0);
  const smoke = plume([chimney.clone().setY(chimney.y + 0.1)], 18, 4.5, 1.6, new THREE.Color(0.66, 0.66, 0.66));
  g.add(smoke.object);
  const steam = plume([new THREE.Vector3(-3.6, TOP + 3.6, -2), new THREE.Vector3(-3.5, TOP + 3.1, 1.7)], 14, 4, 1.8, new THREE.Color(0.86, 0.88, 0.9));
  g.add(steam.object);
  const light = beacon(chimney.clone().setY(chimney.y + 0.1), 2.1);
  g.add(light.object);
  f.update = (dt) => {
    setFocus(f.focus);
    const k = Math.min(1, f.level * 8);
    for (const p of [smoke, steam]) {
      p.set(k);
      p.update();
    }
    light.update();
    beltTex.offset.x -= dt * (0.3 + 0.9 * k);
  };
  return f;
}

// ---- substation and city -------------------------------------------------------------

function substation(models: Models): Facility {
  const f = facility("grid", S, 0, models);
  const setFocus = highlight(f.group, 11);
  const light = beacon(new THREE.Vector3(3, TOP + 9.6, -3.9), 0.4);
  f.group.add(light.object);
  f.update = () => {
    setFocus(f.focus);
    light.update();
  };
  return f;
}

export type City = Facility & { setPriceColor(c: THREE.Color): void };

function city(models: Models): City {
  const f = facility("city", S, -S, models);
  const g = f.group;
  const setFocus = highlight(g, 12);
  // The glow around the city, colored by the spot price.
  const halo = underGlow(15, 15);
  halo.position.y = 0.08;
  g.add(halo);
  const y = TOP + 0.04;
  const streets: [THREE.Vector3, THREE.Vector3][] = [
    [new THREE.Vector3(-5.6, 0, -1.9), new THREE.Vector3(5.6, 0, -1.9)],
    [new THREE.Vector3(-5.6, 0, 1.25), new THREE.Vector3(5.6, 0, 1.25)],
    [new THREE.Vector3(1.1, 0, -5.6), new THREE.Vector3(1.1, 0, 5.6)],
    [new THREE.Vector3(-1.95, 0, 5.6), new THREE.Vector3(-1.95, 0, -5.6)],
  ];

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
  const lights = [beacon(new THREE.Vector3(-3.6, TOP + 9.35, -3.7), 0), beacon(new THREE.Vector3(3, TOP + 9.6, 4.5), 2)];
  for (const l of lights) g.add(l.object);
  f.update = () => {
    setFocus(f.focus);
    halo.material.opacity = 0.5 + 0.08 * Math.sin(clock.t * 1.6);
    for (const l of lights) l.update();
    cars.forEach((c, i) => {
      const [a, b] = streets[c.street]!;
      const t = (((c.s + clock.t * c.speed * c.dir) % 1) + 1) % 1;
      tmp.copy(a).lerp(b, t);
      side.set(b.z - a.z, 0, a.x - b.x).normalize().multiplyScalar(0.14 * c.dir);
      carPos.set([tmp.x + side.x, y + 0.08, tmp.z + side.z], i * 3);
    });
    carGeo.attributes.position!.needsUpdate = true;
    carMat.size = Math.max(2.5, view.pxPerUnit * 0.32);
  };
  return Object.assign(f, {
    setPriceColor(c: THREE.Color) {
      halo.material.color.copy(c);
      SURFACE.price.emissive.copy(c);
    },
  });
}

/** Every facility, in label order. */
export function buildFacilities(models: Models) {
  const water = hydro(models);
  const town = city(models);
  const all: Facility[] = [hub(models), water, thermal(models), solar(models), wind(models), cogen(models), substation(models), town];
  return { all, hydro: water, city: town };
}
