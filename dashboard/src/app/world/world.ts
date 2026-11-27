// The isometric grid world: every plant type feeds the central energy hub through glowing
// grid lines; the hub feeds the substation, whose transmission line carries the energy to
// the city. Objects and labels are clickable; selecting one calls `onSelect`.
// `setTheme` switches between the night (dark) and day (light) look.

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { catenary, clock, floor, gridLines, motes, view, wires } from "./fx";
import type { Flow } from "./fx";
import { approach, BG } from "./kit";
import { nonOverlapping } from "./labels";
import type { Box } from "./labels";
import { applyDay, DAY_BG, NIGHT_BG } from "./theme";
import { city, cogen, hub, hydro, pylon, solar, substation, thermal, TOP, wind } from "./models";
import type { Facility, NodeKey } from "./models";

export type { NodeKey } from "./models";

export interface WorldLabel {
  key: NodeKey;
  title: string;
  color: string;
  rows: [string, string][];
  /** Short name and one value for the compact (phone) label. */
  abbr: string;
  short: string;
}

const S = 18;
const DIR = new THREE.Vector3(1, 0.95, 1).normalize();
const HOME = new THREE.Vector3(-6.5, 0, -6.5);
/** Phones have no KPI row over the scene, so they center lower. */
const HOME_COMPACT = new THREE.Vector3(-5.5, 0, -5.5);
/** Below this camera zoom, desktop labels switch to the short one-line form. */
const MINI_ZOOM = 0.85;
const v3 = (x: number, z: number, y = 0.04) => new THREE.Vector3(x, y, z);

export class World {
  onSelect?: (key: NodeKey | null) => void;

  private renderer: THREE.WebGLRenderer;
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 600);
  private controls: OrbitControls;
  private facilities: Facility[] = [];
  private flows = new Map<NodeKey, Flow[]>();
  private hydroNode: ReturnType<typeof hydro>;
  private labels = new Map<NodeKey, HTMLButtonElement>();
  private labelLayer: HTMLDivElement;
  private selected: NodeKey | null = null;
  private hovered: NodeKey | null = null;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private pointerDirty = false;
  private visible = true;
  private compact = false;
  private frame = 0;
  private last = performance.now();
  private observers: { disconnect(): void }[] = [];
  private dust = motes();
  private hemi = new THREE.HemisphereLight(0xcfe3ff, 0x1a1d21, 0.75);
  private sun = new THREE.DirectionalLight(0xffffff, 1.55);

  constructor(private container: HTMLElement) {
    const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.domElement.className = "world-canvas";
    container.prepend(renderer.domElement);
    this.renderer = renderer;

    const scene = this.scene;
    scene.background = BG;
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.35;

    scene.add(this.hemi);
    const sun = this.sun;
    sun.position.set(-26, 46, 14);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -46;
    sun.shadow.camera.right = 46;
    sun.shadow.camera.top = 46;
    sun.shadow.camera.bottom = -46;
    sun.shadow.camera.far = 140;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.03;
    scene.add(sun);
    const rim = new THREE.DirectionalLight(0x7fe9da, 0.35);
    rim.position.set(30, 18, -30);
    scene.add(rim);

    scene.add(floor());
    scene.add(this.dust.object);
    this.hydroNode = hydro(-S, -S);
    const sub = substation(S, 0);
    const town = city(S, -S);
    this.facilities = [hub(), this.hydroNode, thermal(0, -S), solar(-S, 0), wind(-S, S), cogen(0, S), sub, town];
    for (const f of this.facilities) scene.add(f.group);
    this.buildFlows(sub.tower, town.tower);

    // Camera, controls, post-processing.
    this.camera.position.copy(HOME).addScaledVector(DIR, 160);
    this.camera.lookAt(HOME);
    const controls = new OrbitControls(this.camera, renderer.domElement);
    controls.target.copy(HOME);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.screenSpacePanning = true;
    controls.minZoom = 0.45;
    controls.maxZoom = 3.5;
    controls.zoomToCursor = true;
    controls.minAzimuthAngle = Math.PI / 4 - 0.55;
    controls.maxAzimuthAngle = Math.PI / 4 + 0.55;
    controls.minPolarAngle = 0.75;
    controls.maxPolarAngle = 1.12;
    controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE };
    controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    controls.addEventListener("change", () => {
      const t = controls.target;
      const clamped = new THREE.Vector3(THREE.MathUtils.clamp(t.x, -30, 24), 0, THREE.MathUtils.clamp(t.z, -30, 24));
      if (!clamped.equals(new THREE.Vector3(t.x, 0, t.z))) {
        const d = clamped.sub(new THREE.Vector3(t.x, 0, t.z));
        t.add(d);
        this.camera.position.add(d);
      }
    });
    this.controls = controls;

    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(renderer, target);
    this.composer.addPass(new RenderPass(scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.42, 0.45, 1.0);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.labelLayer = document.createElement("div");
    this.labelLayer.className = "world-labels";
    container.append(this.labelLayer);

    this.wireEvents();
    this.resize();
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(container);
    const io = new IntersectionObserver(([e]) => { this.visible = !!e?.isIntersecting; });
    io.observe(container);
    this.observers.push(ro, io);
    this.loop();
  }

  private buildFlows(subTower: { object: THREE.Object3D; tips: THREE.Vector3[] }, cityTower: { object: THREE.Object3D; tips: THREE.Vector3[] }) {
    const routes: [NodeKey, THREE.Vector3[]][] = [
      ["hydro", [v3(-11, -13), v3(-8, -13), v3(-8, -3.5), v3(-3.9, -3.5)]],
      ["thermal", [v3(0, -12.4), v3(0, -5.25)]],
      ["solar", [v3(-12.4, 0.4), v3(-5.25, 0.4)]],
      ["wind", [v3(-12.4, 14), v3(-8, 14), v3(-8, 3.5), v3(-3.9, 3.5)]],
      ["cogen", [v3(-1.5, 13), v3(-1.5, 5.05)]],
      ["grid", [v3(5.25, 0), v3(12.6, 0)]],
    ];
    for (const [key, pts] of routes) {
      const flow = gridLines(pts);
      flow.object.userData.node = key;
      this.scene.add(flow.object);
      this.flows.set(key, [flow]);
    }
    // Transmission line: substation tower -> middle tower -> city tower.
    const mid = pylon(9.5, 2.0, 2.2);
    mid.object.position.set(S + 3, TOP - 0.86, -9);
    this.scene.add(mid.object);
    subTower.object.updateWorldMatrix(true, false);
    cityTower.object.updateWorldMatrix(true, false);
    const world = (o: THREE.Object3D, p: THREE.Vector3) => p.clone().applyMatrix4(o.matrixWorld);
    const spans = subTower.tips.map((tip, i) => {
      const a = world(subTower.object, tip);
      const b = mid.tips[i]!.clone().add(mid.object.position);
      const c = world(cityTower.object, cityTower.tips[i]!);
      return [...catenary(a, b, 0.8), ...catenary(b, c, 0.8).slice(1)];
    });
    const line = wires(spans, 2);
    line.object.userData.node = "city";
    this.scene.add(line.object);
    this.flows.set("city", [line]);
  }

  // ---- public API --------------------------------------------------------------------

  /** Output shares (0..1) per node, the reservoir level and the label contents. */
  setData(shares: Partial<Record<NodeKey, number>>, reservoirPct: number | null, labels: WorldLabel[]) {
    for (const f of this.facilities) {
      const share = shares[f.key];
      // Square root so small sources still visibly move.
      f.level = share === undefined ? 0.6 : Math.min(1, Math.sqrt(Math.max(0, share)) * 1.1);
      for (const flow of this.flows.get(f.key) ?? []) flow.level = f.level;
    }
    this.hydroNode.setReservoir(reservoirPct);
    this.renderLabels(labels);
  }

  select(key: NodeKey | null) {
    this.selected = key;
    for (const [k, el] of this.labels) el.classList.toggle("on", k === key);
  }

  /** Day (light) or night (dark) look. */
  setTheme(light: boolean) {
    BG.copy(light ? DAY_BG : NIGHT_BG);
    applyDay(this.scene, light);
    this.hemi.color.set(light ? 0xffffff : 0xcfe3ff);
    this.hemi.groundColor.set(light ? 0xc9d3e2 : 0x1a1d21);
    this.hemi.intensity = light ? 1.5 : 0.75;
    this.sun.intensity = light ? 1.9 : 1.55;
    this.bloom.strength = light ? 0.12 : 0.42;
    this.bloom.threshold = light ? 1.4 : 1.0;
  }

  zoom(factor: number) {
    this.camera.zoom = THREE.MathUtils.clamp(this.camera.zoom * factor, this.controls.minZoom, this.controls.maxZoom);
    this.camera.updateProjectionMatrix();
  }

  reset() {
    const home = this.compact ? HOME_COMPACT : HOME;
    this.controls.target.copy(home);
    this.camera.position.copy(home).addScaledVector(DIR, 160);
    this.camera.zoom = 1;
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    for (const o of this.observers) o.disconnect();
    this.controls.dispose();
    this.renderer.dispose();
  }

  // ---- internals ---------------------------------------------------------------------

  private renderLabels(labels: WorldLabel[]) {
    for (const l of labels) {
      let el = this.labels.get(l.key);
      if (!el) {
        el = document.createElement("button");
        el.type = "button";
        el.className = "wlabel";
        el.dataset.node = l.key;
        el.addEventListener("click", (e) => {
          e.stopPropagation();
          this.pick(l.key);
        });
        this.labelLayer.append(el);
        this.labels.set(l.key, el);
      }
      const head = document.createElement("div");
      head.className = "wl-head";
      const dot = document.createElement("i");
      dot.style.background = l.color;
      const title = document.createElement("span");
      title.className = "wl-title";
      title.textContent = l.title;
      const abbr = document.createElement("span");
      abbr.className = "wl-abbr";
      abbr.textContent = l.abbr;
      const short = document.createElement("b");
      short.className = "wl-short";
      short.textContent = l.short;
      head.append(dot, title, abbr, short);
      const rows = l.rows.map(([k, v]) => {
        const row = document.createElement("div");
        row.className = "wl-row";
        const a = document.createElement("span");
        a.textContent = k;
        const b = document.createElement("b");
        b.textContent = v;
        row.append(a, b);
        return row;
      });
      el.replaceChildren(head, ...rows);
      el.setAttribute("aria-label", `${l.title}: ${l.rows.map((r) => r.join(" ")).join(", ")}`);
    }
  }

  private pick(key: NodeKey | null) {
    this.select(key);
    this.onSelect?.(key);
  }

  private wireEvents() {
    const el = this.renderer.domElement;
    // On desktop the wheel zooms the scene. On phones the page scrolls instead, and zoom
    // is by pinch (ctrlKey) or with the buttons.
    this.container.addEventListener("wheel", (e) => {
      if (this.compact && !e.ctrlKey && !e.metaKey) e.stopPropagation();
    }, { capture: true });
    // Labels sit over the canvas; pass their wheel events on so zoom works over them too.
    this.labelLayer.addEventListener("wheel", (e) => {
      if (this.compact && !e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      el.dispatchEvent(new WheelEvent("wheel", e));
    }, { passive: false });
    let down: { x: number; y: number } | null = null;
    el.addEventListener("pointerdown", (e) => { down = { x: e.clientX, y: e.clientY }; });
    el.addEventListener("pointerup", (e) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;
      this.setPointer(e);
      this.pick(this.hit());
    });
    el.addEventListener("pointermove", (e) => {
      if (e.pointerType !== "mouse") return;
      this.setPointer(e);
      this.pointerDirty = true;
    });
    el.addEventListener("pointerleave", () => { this.hovered = null; el.style.cursor = ""; });
  }

  private setPointer(e: PointerEvent) {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  private hit(): NodeKey | null {
    this.raycaster.setFromCamera(this.pointer, this.camera);
    this.raycaster.params.Points = { threshold: 0 };
    this.raycaster.params.Line = { threshold: 0.05 };
    for (const h of this.raycaster.intersectObjects(this.scene.children, true)) {
      let o: THREE.Object3D | null = h.object;
      while (o && !o.userData.node) o = o.parent;
      if (o) return o.userData.node as NodeKey;
    }
    return null;
  }

  private resize() {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.bloom.resolution.set(w / 2, h / 2);
    const aspect = w / h;
    const compact = w < 640;
    // Half the visible height in world units, so the whole world fits. On phones the width
    // decides: the city's deck reaches about 34 units right of center (wind as far left).
    const half = compact ? Math.max(15, 36 / aspect) : Math.max(23, 32 / aspect);
    Object.assign(this.camera, { left: -half * aspect, right: half * aspect, top: half, bottom: -half });
    this.camera.updateProjectionMatrix();
    this.container.classList.toggle("compact", compact);
    if (compact !== this.compact) {
      this.compact = compact;
      this.reset();
    }
    view.dpr = this.renderer.getPixelRatio();
  }

  private loop = () => {
    this.frame = requestAnimationFrame(this.loop);
    const now = performance.now();
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    if (!this.visible || document.hidden) return;
    clock.t += dt;
    this.controls.update();
    if (this.pointerDirty) {
      this.pointerDirty = false;
      this.hovered = this.hit();
      this.renderer.domElement.style.cursor = this.hovered ? "pointer" : "";
    }
    view.pxPerUnit = (this.container.clientHeight / (this.camera.top - this.camera.bottom)) * this.camera.zoom;
    for (const f of this.facilities) {
      const goal = f.key === this.selected ? 1 : f.key === this.hovered ? 0.45 : 0;
      f.focus = approach(f.focus, goal, dt);
      f.update(dt);
      for (const flow of this.flows.get(f.key) ?? []) {
        flow.focus = f.focus;
        flow.update(dt);
      }
    }
    this.dust.update();
    this.composer.render(dt);
    this.placeLabels();
  };

  private placeLabels() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    const p = new THREE.Vector3();
    // Zoomed out, labels shrink to the phone's one-line pills above each facility.
    const mini = this.compact || this.camera.zoom < MINI_ZOOM;
    this.container.classList.toggle("mini", mini && !this.compact);
    // Selected and hovered labels win when two overlap, then the facilities in order. The
    // central "Total" goes last: it sits among the others and repeats the Total generation tile.
    const rank = (k: NodeKey) => (k === this.selected ? 0 : k === this.hovered ? 1 : k === "hub" ? 3 : 2);
    const order = [...this.facilities].sort((a, b) => rank(a.key) - rank(b.key));
    const placed: { el: HTMLElement; box: Box; off: boolean }[] = [];
    for (const f of order) {
      const el = this.labels.get(f.key);
      if (!el || el.offsetWidth === 0) continue; // missing, or hidden by CSS
      p.copy(mini ? f.top : f.anchor).project(this.camera);
      let x = (p.x * 0.5 + 0.5) * w;
      const y = (-p.y * 0.5 + 0.5) * h;
      const off = x < -40 || x > w + 40 || y < -20 || y > h + 60;
      if (this.compact) {
        // Keep phone labels inside the frame.
        const half = el.offsetWidth / 2 + 6;
        x = Math.min(Math.max(x, half), w - half);
        // ...and out from under the zoom buttons in the top-right corner.
        const tools = this.container.querySelector<HTMLElement>(".world-tools");
        if (tools && y - 12 - el.offsetHeight < tools.offsetTop + tools.offsetHeight + 4) {
          x = Math.min(x, tools.offsetLeft - 6 - el.offsetWidth / 2);
        }
      }
      const side: Facility["side"] = mini ? "top" : f.side;
      el.dataset.side = side;
      const shift = { top: "translate(-50%, calc(-100% - 12px))", left: "translate(calc(-100% - 18px), -50%)", right: "translate(18px, -50%)" }[side];
      el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) ${shift}`;
      // Each box is 3px shorter at top and bottom: stacked pills may touch by a few pixels
      // (as on phones at the default view) and still read fine.
      const bw = el.offsetWidth;
      const bh = el.offsetHeight - 6;
      const box = side === "top" ? { x: x - bw / 2, y: y - 15 - bh, w: bw, h: bh }
        : side === "left" ? { x: x - 18 - bw, y: y - bh / 2, w: bw, h: bh }
        : { x: x + 18, y: y - bh / 2, w: bw, h: bh };
      placed.push({ el, box, off });
    }
    const shown = nonOverlapping(placed.map((l) => (l.off ? { x: -1e6, y: -1e6, w: 0, h: 0 } : l.box)));
    placed.forEach((l, i) => (l.el.style.visibility = l.off || !shown[i] ? "hidden" : ""));
  }
}
