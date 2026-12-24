// The isometric grid world: every plant type feeds the central energy hub through glowing
// grid lines; the hub feeds the substation, whose transmission line carries the energy to
// the city. Objects and labels are clickable; selecting one calls `onSelect`.
// Selecting also flies the camera there. `setTheme` switches between night and day light.

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { catenary, clock, gridLines, motes, view, wires } from "./fx";
import type { Flow } from "./fx";
import { approach, BG, SURFACE, TEAL } from "./kit";
import { nonOverlapping } from "./labels";
import type { Box } from "./labels";
import { buildFacilities, loadModels, pylonTips, TOWERS } from "./models";
import type { City, Facility, Hydro, Models, NodeKey } from "./models";
import { QualityMeter } from "./quality";
import type { Tier } from "./quality";
import { applyDay, DAY_BG, NIGHT_BG } from "./theme";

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

const DIR = new THREE.Vector3(1, 0.95, 1).normalize();
const HOME = new THREE.Vector3(-6.5, 0, -6.5);
/** Phones have no KPI row over the scene, so they center lower. */
const HOME_COMPACT = new THREE.Vector3(-5.5, 0, -5.5);
/** Below this camera zoom, desktop labels switch to the short one-line form. */
const MINI_ZOOM = 0.85;
/** Zoom when the camera visits a facility, relative to the home view. */
const VISIT_ZOOM = 1.75;
/** Flow colors: each source keeps the color it has in the page's panels. */
const FLOW_COLORS: Partial<Record<NodeKey, THREE.Color>> = {
  hydro: new THREE.Color(0x3aa0ff), thermal: new THREE.Color(0xff7a59), solar: new THREE.Color(0xf6c445),
  wind: new THREE.Color(0xb48cff), cogen: new THREE.Color(0x7ee07e),
};
/** Spot price scale: cheap, middling, expensive (night, day). */
const PRICE_COLORS = [[0x19d4b4, 0x12a37c], [0xffb52e, 0xf09a00], [0xff3d2e, 0xe0301e]] as const;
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
  private hydroNode: Hydro;
  private cityNode: City;
  private line!: ReturnType<typeof wires>;
  private pickable: THREE.Object3D[] = [];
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
  private rim = new THREE.DirectionalLight(0xffa066, 0.5);
  private light = false;
  private price: number | null = null;
  private quality: QualityMeter;
  /** Camera flight in progress: from/to target and zoom, progress 0..1. */
  private flight: { from: THREE.Vector3; to: THREE.Vector3; z0: number; z1: number; t: number } | null = null;
  /** The view to return to when the card closes. */
  private before: { target: THREE.Vector3; zoom: number } | null = null;

  /** Loads the models (a lighter set on phones), then builds the world. */
  static async create(container: HTMLElement, light: boolean) {
    const phone = container.clientWidth < 640 || matchMedia("(pointer: coarse)").matches;
    return new World(container, await loadModels(phone), phone ? 1 : 0, light);
  }

  private constructor(private container: HTMLElement, models: Models, tier: Tier, light: boolean) {
    const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance" });
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false; // only still parts cast shadows: drawn once per theme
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
    sun.position.set(-34, 40, 20);
    sun.castShadow = true;
    sun.shadow.mapSize.setScalar(tier === 0 ? 4096 : 2048);
    sun.shadow.camera.left = -46;
    sun.shadow.camera.right = 46;
    sun.shadow.camera.top = 46;
    sun.shadow.camera.bottom = -46;
    sun.shadow.camera.far = 160;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.03;
    scene.add(sun);
    this.rim.position.set(20, 14, -40);
    scene.add(this.rim);

    scene.add(models.take("land"), ...models.trees);
    scene.add(this.dust.object);
    const { all, hydro, city } = buildFacilities(models);
    this.facilities = all;
    this.hydroNode = hydro;
    this.cityNode = city;
    for (const f of all) scene.add(f.group);
    this.buildFlows();
    this.pickable = [...all.map((f) => f.group), ...[...this.flows.values()].flat().map((f) => f.object)];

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
      const clamped = new THREE.Vector3(THREE.MathUtils.clamp(t.x, -34, 34), 0, THREE.MathUtils.clamp(t.z, -34, 34));
      if (!clamped.equals(new THREE.Vector3(t.x, 0, t.z))) {
        const d = clamped.sub(new THREE.Vector3(t.x, 0, t.z));
        t.add(d);
        this.camera.position.add(d);
      }
    });
    controls.addEventListener("start", () => { this.flight = null; }); // the viewer takes over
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

    this.quality = new QualityMeter(tier);
    this.applyQuality();
    this.wireEvents();
    this.resize();
    this.reset();
    this.setTheme(light);
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(container);
    const io = new IntersectionObserver(([e]) => { this.visible = !!e?.isIntersecting; });
    io.observe(container);
    this.observers.push(ro, io);
    this.loop();
  }

  private buildFlows() {
    const routes: [NodeKey, THREE.Vector3[]][] = [
      ["hydro", [v3(-11, -13), v3(-8, -13), v3(-8, -3.5), v3(-3.9, -3.5)]],
      ["thermal", [v3(0, -12.4), v3(0, -5.25)]],
      ["solar", [v3(-12.4, 0.4), v3(-5.25, 0.4)]],
      ["wind", [v3(-12.4, 14), v3(-8, 14), v3(-8, 3.5), v3(-3.9, 3.5)]],
      ["cogen", [v3(-1.5, 13), v3(-1.5, 5.05)]],
      ["grid", [v3(5.25, 0), v3(12.6, 0)]],
    ];
    for (const [key, pts] of routes) {
      const flow = gridLines(pts.map((p) => p.setY(0.06)), FLOW_COLORS[key] ?? TEAL);
      flow.object.userData.node = key;
      this.scene.add(flow.object);
      this.flows.set(key, [flow]);
    }
    // Transmission line: substation tower -> middle tower -> city tower.
    const [a, b, c] = TOWERS.map((t) => pylonTips(t));
    this.line = wires(a!.map((tip, i) => [...catenary(tip, b![i]!, 0.6), ...catenary(b![i]!, c![i]!, 0.6).slice(1)]), 2);
    this.line.object.userData.node = "city";
    this.scene.add(this.line.object);
    this.flows.set("city", [this.line]);
  }

  // ---- public API --------------------------------------------------------------------

  /**
   * Output shares (0..1) per node, the reservoir level, where the spot price sits between
   * cheap (0) and expensive (1), and the label contents. With a day selected, `pace` says how
   * each source did that day against its month (0 = lowest, 1 = highest).
   */
  setData(shares: Partial<Record<NodeKey, number>>, reservoirPct: number | null, price: number | null, labels: WorldLabel[], pace: Partial<Record<NodeKey, number>> = {}) {
    for (const f of this.facilities) {
      const share = shares[f.key];
      // Square root so small sources still visibly move.
      f.level = share === undefined ? 0.6 : Math.min(1, Math.sqrt(Math.max(0, share)) * 1.1);
      const p = pace[f.key];
      if (p !== undefined) f.level *= 0.35 + 0.9 * p;
      for (const flow of this.flows.get(f.key) ?? []) flow.level = f.level;
    }
    this.hydroNode.setReservoir(reservoirPct);
    this.price = price;
    this.applyPrice();
    this.renderLabels(labels);
  }

  select(key: NodeKey | null) {
    if (key !== this.selected) this.visit(key);
    this.selected = key;
    for (const [k, el] of this.labels) el.classList.toggle("on", k === key);
  }

  /** Day (light) or night (dark) look: the same world under different light. */
  setTheme(light: boolean) {
    this.light = light;
    BG.copy(light ? DAY_BG : NIGHT_BG);
    applyDay(this.scene, light);
    this.hemi.color.set(light ? 0xd6e8ff : 0x7f9fe0);
    this.hemi.groundColor.set(light ? 0xb3a98a : 0x1c2536);
    this.hemi.intensity = light ? 1.5 : 0.7;
    this.sun.color.set(light ? 0xfff0d6 : 0x9fbcff);
    this.sun.intensity = light ? 2.9 : 1.1;
    this.rim.intensity = light ? 0.25 : 0.7;
    this.scene.environmentIntensity = light ? 0.4 : 0.16;
    SURFACE.window.emissiveIntensity = light ? 0 : 1.5;
    SURFACE.lamp.emissiveIntensity = light ? 0 : 2.6;
    SURFACE.glow.emissive.set(light ? 0x2f63e8 : 0x19d4b4);
    SURFACE.glow.emissiveIntensity = light ? 0.8 : 1.15;
    SURFACE.price.emissiveIntensity = light ? 0.9 : 1.6;
    this.bloom.strength = light ? 0.08 : 0.38;
    this.bloom.threshold = light ? 1.4 : 0.95;
    this.applyPrice();
    this.renderer.shadowMap.needsUpdate = true;
  }

  /** Tints the city's surroundings and its transmission line by spot price. */
  private applyPrice() {
    const p = THREE.MathUtils.clamp(this.price ?? 0, 0, 1) * 2;
    const i = Math.min(1, Math.floor(p));
    const at = (k: number) => new THREE.Color(PRICE_COLORS[k]![this.light ? 1 : 0]);
    const c = at(i).lerpHSL(at(i + 1), p - i);
    if (!this.light) c.offsetHSL(0, -0.2, 0).multiplyScalar(0.75); // bloom adds the rest
    this.cityNode.setPriceColor(c);
    this.line.setColor(c.clone().multiplyScalar(this.light ? 1 : 2));
  }

  zoom(factor: number) {
    this.flight = null;
    this.camera.zoom = THREE.MathUtils.clamp(this.camera.zoom * factor, this.controls.minZoom, this.controls.maxZoom);
    this.camera.updateProjectionMatrix();
  }

  reset() {
    this.flight = this.before = null;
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

  /** Flies to a facility, or back to where the viewer was when `key` is null. */
  private visit(key: NodeKey | null) {
    const c = this.controls.target;
    let to: THREE.Vector3;
    let zoom: number;
    if (key) {
      this.before ??= { target: c.clone(), zoom: this.camera.zoom };
      zoom = Math.max(VISIT_ZOOM, this.before.zoom);
      const group = this.facilities.find((f) => f.key === key)!.group;
      // Aim behind the plot so the building, not its base, is centered; on desktops also
      // to the right, since the card covers that side.
      const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0).setY(0).normalize();
      const back = new THREE.Vector3(right.z, 0, -right.x);
      const card = this.compact ? 0 : Math.min(420, this.container.clientWidth * 0.45);
      const unitsPerPx = (this.camera.top - this.camera.bottom) / this.container.clientHeight / zoom;
      to = group.position.clone().addScaledVector(back, 4).addScaledVector(right, (card / 2) * unitsPerPx);
    } else {
      if (!this.before) return;
      to = this.before.target;
      zoom = this.before.zoom;
      this.before = null;
    }
    this.flight = { from: c.clone(), to, z0: this.camera.zoom, z1: zoom, t: matchMedia("(prefers-reduced-motion: reduce)").matches ? 1 : 0 };
  }

  private fly(dt: number) {
    const f = this.flight;
    if (!f) return;
    f.t = Math.min(1, f.t + dt / 0.9);
    const k = f.t < 0.5 ? 4 * f.t ** 3 : 1 - (-2 * f.t + 2) ** 3 / 2;
    const step = f.from.clone().lerp(f.to, k).sub(this.controls.target);
    this.controls.target.add(step);
    this.camera.position.add(step);
    this.camera.zoom = f.z0 * (f.z1 / f.z0) ** k;
    this.camera.updateProjectionMatrix();
    if (f.t === 1) this.flight = null;
  }

  private applyQuality() {
    const { tier } = this.quality;
    const r = this.renderer;
    r.setPixelRatio(Math.min(window.devicePixelRatio, this.compact ? (tier === 2 ? 1.25 : 1.75) : tier === 0 ? 1.5 : 1.25));
    this.composer.setPixelRatio(r.getPixelRatio());
    this.bloom.enabled = tier < 2;
  }

  private renderLabels(labels: WorldLabel[]) {
    for (const l of labels) {
      let el = this.labels.get(l.key);
      if (!el) {
        el = document.createElement("button");
        el.type = "button";
        el.className = "wlabel";
        el.dataset.node = l.key;
        el.style.visibility = "hidden"; // until placeLabels positions it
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
    for (const h of this.raycaster.intersectObjects(this.pickable, true)) {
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
    // decides: the city's plot reaches about 34 units right of center (wind as far left).
    const half = compact ? Math.max(15, 35 / aspect) : Math.max(24, 36 / aspect);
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
    const elapsed = now - this.last;
    const dt = Math.min(0.05, elapsed / 1000);
    this.last = now;
    if (!this.visible || document.hidden) return;
    if (this.quality.frame(elapsed) !== null) {
      this.applyQuality();
      this.resize();
    }
    clock.t += dt;
    this.fly(Math.min(0.1, elapsed / 1000));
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
      const side: Facility["side"] = mini ? "top" : f.side;
      let x = (p.x * 0.5 + 0.5) * w;
      const y = (-p.y * 0.5 + 0.5) * h;
      const off = x < -40 || x > w + 40 || y < -20 || y > h + 60;
      if (!off) {
        // Keep labels inside the frame.
        const lw = el.offsetWidth;
        const [before, after] = { top: [lw / 2 + 6, lw / 2 + 6], left: [lw + 24, 0], right: [0, lw + 24] }[side] as [number, number];
        x = Math.min(Math.max(x, before), w - after);
      }
      if (this.compact) {
        // ...and out from under the zoom buttons in the top-right corner.
        const tools = this.container.querySelector<HTMLElement>(".world-tools");
        if (tools && y - 12 - el.offsetHeight < tools.offsetTop + tools.offsetHeight + 4) {
          x = Math.min(x, tools.offsetLeft - 6 - el.offsetWidth / 2);
        }
      }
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
