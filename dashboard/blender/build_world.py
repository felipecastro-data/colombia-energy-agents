"""Builds the 3D world's models for the dashboard and writes public/models/world*.glb.gz.

    blender -b --factory-startup -P blender/build_world.py            # both versions
    blender -b --factory-startup -P blender/build_world.py -- lite    # one version

Everything static is modeled here with its shading baked into vertex colors; the page
(src/app/world/) supplies the materials and adds what moves. Positions here and in
models.ts must agree: facility centers, platform sizes, spillways, chimneys, rotors.
"""

import math
import os
import sys

import numpy as np
from mathutils import Vector, noise

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import geo  # noqa: E402
from geo import Glb, Kit, TOP, bake_ao, bvh_of, index_mesh, rot, srgb, subdivide  # noqa: E402

S = 18
CENTERS = {
    "hub": (0, 0), "hydro": (-S, -S), "thermal": (0, -S), "solar": (-S, 0),
    "wind": (-S, S), "cogen": (0, S), "grid": (S, 0), "city": (S, -S),
}
SIZES = {"hub": 10.4, "hydro": 15, "thermal": 12, "solar": 12, "wind": 12, "cogen": 11, "grid": 11, "city": 12}

CONCRETE, CONCRETE_D, WHITE, CREAM = "#c4beb2", "#98938a", "#e9e6df", "#ddd2bd"
ASPHALT, GRAVEL, GRASS, GRASS_D = "#474b52", "#a89d8a", "#7a9a4c", "#5f8240"
STEEL, STEEL_D, DARK = "#a3abb3", "#5d666f", "#353a41"
TERRA, TERRA_D, BRICK = "#c0643f", "#a24f31", "#a65a41"
BLUE_ROOF, YELLOW, RED, ROCK, WOOD = "#4f7390", "#e3b23c", "#c9463a", "#8a857b", "#80603f"

LITE = False
TREES = []  # (kind, x, y, z, size)


def tree(kind, x, z, y=TOP, s=1.0, at=(0, 0)):
    TREES.append((kind, at[0] + x, y, at[1] + z, s))


# ---- shared parts --------------------------------------------------------------------------

def platform(k, w, top=GRASS, side=CONCRETE):
    """A raised plot: concrete retaining wall, curb, and small accent lights along the rim."""
    k.box(w, 0.8, w, (0, -TOP, 0), side, b=0.09)
    k.box(w + 0.05, 0.1, w + 0.05, (0, -TOP + 0.26, 0), CONCRETE_D, b=0)
    k.box(w - 0.55, 0.07, w - 0.55, (0, -0.07, 0), top, b=0.02)
    n = int((w - 1.2) / 1.5)
    for i in range(n + 1):
        u = -n * 0.75 + i * 1.5
        for sg in (-1, 1):
            v = sg * (w / 2 - 0.15)
            k.box(0.34, 0.035, 0.1, (u, -0.06, v), "#ffffff", "glow", b=0)
            k.box(0.1, 0.035, 0.34, (v, -0.06, u), "#ffffff", "glow", b=0)


def plot(k, w, d, x, z, col, h=0.03, mat="matte", ry=0.0):
    k.box(w, h, d, (x, 0, z), col, mat, ry=ry, b=0)


def pylon(k, h, base, arm, x, z, y=0.0, col=STEEL):
    """Lattice transmission tower; wire tips must match pylonTips() in models.ts."""
    waist = base * 0.28
    width = lambda q: base + (waist - base) * (q / (0.6 * h)) if q < 0.6 * h else waist
    lv = [f * h for f in (0, 0.14, 0.28, 0.43, 0.6, 0.7, 0.8, 0.9)]
    o = np.array([x, y, z])
    ring = lambda q: [o + [a * width(q) / 2, q, b * width(q) / 2] for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
    thick, thin = 0.05 * h / 9.5 + 0.018, 0.022 * h / 9.5 + 0.01
    for i, q in enumerate(lv):
        r = ring(q)
        if i:
            lo = ring(lv[i - 1])
            for a in range(4):
                k.strut(lo[a], r[a], thick, col)
                k.strut(lo[a], r[(a + 1) % 4], thin, col)
                if not LITE:
                    k.strut(lo[(a + 1) % 4], r[a], thin, col)
                    k.strut(r[a], r[(a + 1) % 4], thin, col)
        else:
            for c in r:
                k.box(0.3 * base / 2, 0.14, 0.3 * base / 2, tuple(c), CONCRETE)
    for c in ring(lv[-1]):
        k.strut(c, o + [0, h, 0], thick, col)
    for q in (0.7 * h, 0.8 * h):
        r = ring(q)
        for sg in (-1, 1):
            tip = o + [sg * arm, q, 0]
            c0, c1 = (r[0], r[3]) if sg < 0 else (r[1], r[2])
            up = np.array([0, 0.05 * h, 0])
            for c in (c0, c1, c0 + up, c1 + up):
                k.strut(c, tip, thin * 1.3, col)
            for j in range(3):
                k.cyl(0.05, 0.05, 0.05, tuple(tip - [0, 0.15 + j * 0.14, 0]), "#7a4a34", seg=8)


def exit_tower(k, at, post):
    pylon(k, 5.2, 1.3, 1.1, *at)
    k.box(0.5, 1.6, 0.5, (post[0], 0, post[1]), STEEL_D, "paint")
    k.box(0.62, 0.1, 0.62, (post[0], 1.6, post[1]), "#ffffff", "glow")


def transformer(k, x, z, s=1.0):
    k.box(1.8 * s, 0.1, 1.5 * s, (x, 0, z), CONCRETE)
    k.box(1.3 * s, 1.1 * s, 0.85 * s, (x, 0.1, z), "#8a969c", "paint", b=0.06)
    for i in range(-3, 4):
        k.box(0.05, 0.8 * s, 1.22 * s, (x + i * 0.17 * s, 0.2, z), "#6f7b82", "paint")
    k.tube((x - 0.5 * s, 1.5 * s, z - 0.25 * s), (x + 0.35 * s, 1.5 * s, z - 0.25 * s), 0.15 * s, "#8a969c", "paint", 10)
    for i in (-1, 0, 1):
        for j in range(3):
            k.cyl(0.085 * s, 0.05 * s, 0.13 * s, (x + i * 0.4 * s, 0.1 + (1.1 + j * 0.14) * s, z + 0.18 * s), "#8b4f36", "paint", 10)
        k.cyl(0.03, 0.03, 0.2 * s, (x + i * 0.4 * s, 0.1 + 1.5 * s, z + 0.18 * s), STEEL, "metal", 6)


def house(k, x, z, w=0.9, d=0.7, h=0.5, ry=0.0, wall=WHITE, roof=TERRA, y=0.0, rng=None):
    """Small gabled house with overhanging roof, door and lit windows."""
    m = rot(0, ry, 0)
    at = lambda a, b, c: tuple(m @ np.array([a, b, c]) + [x, y, z])
    k.box(w, h, d, (x, y, z), wall, ry=ry, b=0.02)
    e, r = 0.09, d * 0.42
    k.prism([(-d / 2, h), (d / 2, h), (0, h + r)], -w / 2, w / 2, wall, r=m, p=(x, y, z))
    for sg in (-1, 1):
        z0, y0 = sg * (d / 2 + e), h - e * 0.84
        k.poly([([(-w / 2 - e, y0, z0), (w / 2 + e, y0, z0), (w / 2 + e, h + r + 0.03, 0), (-w / 2 - e, h + r + 0.03, 0)], (0, 1, sg))], roof, r=m, p=(x, y, z))
        k.poly([([(-w / 2 - e, y0, z0), (w / 2 + e, y0, z0), (w / 2 + e, y0 - 0.05, z0), (-w / 2 - e, y0 - 0.05, z0)], (0, 0, sg))], TERRA_D, r=m, p=(x, y, z))
    glow = srgb("#ffc77a") * 0.8
    for a in (-w * 0.27, w * 0.27):
        k.poly([([(a - 0.08, h * 0.42, d / 2 + 0.01), (a + 0.08, h * 0.42, d / 2 + 0.01), (a + 0.08, h * 0.78, d / 2 + 0.01), (a - 0.08, h * 0.78, d / 2 + 0.01)], (0, 0, 1))], glow, "window", r=m, p=(x, y, z))
    k.poly([([(w / 2 + 0.01, h * 0.42, -0.09), (w / 2 + 0.01, h * 0.42, 0.09), (w / 2 + 0.01, h * 0.78, 0.09), (w / 2 + 0.01, h * 0.78, -0.09)], (1, 0, 0))], glow, "window", r=m, p=(x, y, z))
    k.poly([([(-0.07, 0, d / 2 + 0.01), (0.07, 0, d / 2 + 0.01), (0.07, h * 0.7, d / 2 + 0.01), (-0.07, h * 0.7, d / 2 + 0.01)], (0, 0, 1))], WOOD, r=m, p=(x, y, z))


def lamp(k, x, z, h=0.85, y=0.0):
    k.cyl(0.025, 0.018, h, (x, y, z), STEEL_D, "metal", 6)
    k.box(0.16, 0.05, 0.16, (x, y + h, z), "#ffd9a0", "lamp", b=0)


def office(k, w, h, d, x, z, rng, wall=WHITE, y=0.0, lit=0.6):
    """Low control building: ribbon windows, parapet and rooftop units."""
    k.box(w, h, d, (x, y, z), wall, b=0.05)
    k.box(w + 0.12, 0.12, d + 0.12, (x, y, z), CONCRETE_D, b=0.02)
    k.windows(w - 0.2, h, d - 0.2, (x + 0.1, y, z + 0.1), max(1, round(h / 0.75)), max(2, round(w / 0.55)), max(2, round(d / 0.55)), rng, lit, (0.78, 0.5))
    k.box(w + 0.1, 0.12, d + 0.1, (x, y + h, z), CONCRETE, b=0.03)
    k.box(w - 0.15, 0.03, d - 0.15, (x, y + h + 0.1, z), "#8f959a", b=0)
    k.box(0.45, 0.26, 0.4, (x - w * 0.18, y + h + 0.12, z - d * 0.12), STEEL, "paint")
    k.box(0.3, 0.2, 0.3, (x + w * 0.2, y + h + 0.12, z + d * 0.1), STEEL_D, "paint")


def fence(k, pts, h=0.7):
    for (ax, az), (bx, bz) in zip(pts, pts[1:]):
        n = max(1, round(math.hypot(bx - ax, bz - az) / 1.0))
        for i in range(n + 1):
            t = i / n
            k.box(0.05, h, 0.05, (ax + (bx - ax) * t, 0, az + (bz - az) * t), STEEL_D, "paint", b=0)
        for q in (0.3, 0.62, 0.95):
            k.strut((ax, h * q, az), (bx, h * q, bz), 0.018, STEEL, "metal")


def tank(k, x, z, r, h, col=WHITE, y=0.0):
    k.cyl(r, r, h, (x, y, z), col, "paint", 28)
    k.dome(r * 0.98, (x, y + h - 0.02, z), col, "paint", 28, 0.3)
    k.torus(r + 0.015, 0.025, (x, y + h * 0.66, z), STEEL, "metal", 28, 4)
    for i in range(int(h / 0.16)):
        k.box(0.14, 0.02, 0.05, (x + r * 0.72, y + 0.1 + i * 0.16, z + r * 0.72), STEEL_D, "metal", ry=math.pi / 4, b=0)


def cooling_tower(k, x, z, rb, h):
    """Hyperboloid shell on X-braced legs; steam leaves at y = h."""
    legs, rw, rt, yw = 0.6, rb * 0.64, rb * 0.74, 0.74 * h

    def rad(y):
        q = (y - yw) / (yw - legs) if y < yw else (y - yw) / (h - yw)
        return rw * math.sqrt(1 + q * q * ((rb / rw) ** 2 - 1 if y < yw else (rt / rw) ** 2 - 1))
    n = 14 if LITE else 26
    prof = [(rad(legs + i / n * (h - legs)), legs + i / n * (h - legs)) for i in range(n + 1)]
    k.lathe(prof, (x, 0, z), CREAM, "matte", 56, cap=False)
    k.lathe([(r - 0.09, y) for r, y in reversed(prof[n // 2:])], (x, 0, z), "#6d6a64", "matte", 40, cap=False)
    k.lathe([(rt - 0.1, h), (rt + 0.07, h), (rt + 0.07, h - 0.16), (rt, h - 0.18)], (x, 0, z), WHITE, "matte", 56, cap=False)
    ribs = 0 if LITE else 40
    for i in range(ribs):
        a = i / ribs * 2 * math.pi
        at = lambda y: (x + math.cos(a) * (rad(y) + 0.005), y, z + math.sin(a) * (rad(y) + 0.005))
        ys = np.linspace(legs, h - 0.18, 7)
        for y0, y1 in zip(ys, ys[1:]):
            k.strut(at(y0), at(y1), 0.022, "#cfc6b4", "matte")
    for y in (h * 0.93, h * 0.86):
        k.torus(rad(y) + 0.012, 0.05, (x, y, z), RED if y > h * 0.9 else WHITE, "paint", 56, 5)
    k.lathe([(rb * 1.12, 0), (rb * 1.12, 0.14), (rb * 1.02, 0.14)], (x, 0, z), CONCRETE_D, seg=48)
    m = 14 if LITE else 26
    for i in range(m):
        a0, a1 = i / m * 2 * math.pi, (i + 1) / m * 2 * math.pi
        q = lambda a, y, r: (x + math.cos(a) * r, y, z + math.sin(a) * r)
        k.strut(q(a0, 0.1, rb * 1.04), q(a1, legs + 0.05, rb), 0.04, CONCRETE, "matte")
        k.strut(q(a1, 0.1, rb * 1.04), q(a0, legs + 0.05, rb), 0.04, CONCRETE, "matte")


def chimney(k, x, z, H, r0, y=0.0):
    r = lambda q: r0 - 0.24 * r0 * q / H
    k.box(r0 * 2.6, 0.5, r0 * 2.6, (x, y, z), CONCRETE_D)
    k.cyl(r0, r(H), H, (x, y, z), WHITE, "matte", 24)
    for i in range(4):
        q = H * (0.62 + i * 0.1)
        k.lathe([(r(q) + 0.012, q), (r(q + H * 0.05) + 0.012, q + H * 0.05)], (x, y, z), RED, "paint", 24, cap=False)
    for q in (0.6, 0.93):
        k.lathe([(r(H * q), H * q), (r(H * q) + 0.2, H * q + 0.02), (r(H * q) + 0.2, H * q + 0.07)], (x, y, z), STEEL_D, "metal", 24)
        k.torus(r(H * q) + 0.19, 0.016, (x, y + H * q + 0.28, z), YELLOW, "paint", 24, 4)
    k.lathe([(r(H) - 0.08, H + 0.012), (0.001, H + 0.012)], (x, y, z), "#1d1c1b", "matte", 20)


def roof_fan(k, x, y, z, s=1.0):
    """Housing only; the rotor spins in models.ts."""
    k.box(1.0 * s, 0.28 * s, 1.0 * s, (x, y, z), STEEL, "paint")
    k.lathe([(0.44 * s, 0.28 * s), (0.44 * s, 0.36 * s), (0.4 * s, 0.36 * s), (0.4 * s, 0.29 * s)], (x, y, z), STEEL_D, "paint", 24)


# ---- facilities ----------------------------------------------------------------------------

def hub(k, rng):
    k.lathe([(5.25, -TOP), (5.2, -0.16), (5.08, -0.06), (4.7, -0.06), (4.7, 0), (0, 0)], (0, 0, 0), CONCRETE, seg=72, crease=30)
    k.lathe([(5.27, -0.62), (5.27, -0.5)], (0, 0, 0), "#ffffff", "glow", 72, cap=False)
    # Paving: alternating slabs in rings.
    for r0, r1, n, c in ((2.9, 3.5, 24, ("#8d929a", "#7d838c")), (3.95, 4.65, 32, ("#9ba0a7", "#868c95"))):
        for i in range(n):
            a0, a1 = (i + 0.04) / n * 2 * math.pi, (i + 0.96) / n * 2 * math.pi
            am = (a0 + a1) / 2
            q = lambda r, a: (r * math.cos(a), 0.022, r * math.sin(a))
            k.poly([([q(r0, a0), q(r1, a0), q(r1 * 1.004, am), q(r1, a1), q(r0, a1)], (0, 1, 0))], c[i % 2])
    k.torus(3.72, 0.05, (0, 0.03, 0), "#ffffff", "glow", 96)
    # Stepped plinth with ribs and a machined crown the coin floats over.
    k.lathe([(2.75, 0), (2.7, 0.3), (2.62, 0.36), (2.35, 0.36), (2.3, 0.6), (2.2, 0.68), (1.5, 0.68), (1.42, 0.92), (1.3, 1.0), (1.0, 1.0), (0.85, 0.86), (0, 0.86)],
            (0, 0, 0), "#d9d6cf", "paint", 72)
    k.torus(2.32, 0.045, (0, 0.38, 0), "#ffffff", "glow", 72)
    k.torus(1.0, 0.05, (0, 1.0, 0), "#ffffff", "glow", 48)
    for i in range(36):
        a = i / 36 * 2 * math.pi
        k.box(0.1, 0.26, 0.2, (math.cos(a) * 2.76, 0.02, math.sin(a) * 2.76), STEEL_D, "metal", ry=-a, b=0.02)
    for i in range(8):
        a = i / 8 * 2 * math.pi + math.pi / 8
        x, z = math.cos(a) * 4.3, math.sin(a) * 4.3
        k.cyl(0.36, 0.33, 0.16, (x, 0, z), DARK, "paint", 20)
        k.cyl(0.2, 0.17, 0.95, (x, 0.16, z), WHITE, "paint", 16)
        for j in range(4):
            k.torus(0.2, 0.035, (x, 0.4 + j * 0.16, z), "#8b4f36", "paint", 20, 6)
        k.dome(0.17, (x, 1.1, z), "#ffffff", "glow", 16)


# The dam's shape, in the plant's own coordinates (+z is downstream). models.ts lays the
# moving water on the same profile, so change both together.
DAM_Z, DAM_H, SILL, SPILL = -1.2, 5.2, 3.3, 3.75  # axis, crest, spillway sill, half width
TOE = DAM_Z + 4.2


def spill_y(z):
    """Height of the spillway's concrete: an S-curve from the sill down to the basin."""
    return 0.12 + (SILL + 0.18) * (1 - smooth(DAM_Z + 0.1, TOE, z))


def hydro_ground(x, z):
    """The rocky valley around the dam: rims hold the reservoir, banks fall to the river."""
    x, z = np.asarray(x, float), np.asarray(z, float)
    n = fbm(x, z, 0.45, 31, 4)
    up = 1 - smooth(DAM_Z + 0.2, DAM_Z + 0.6, z)
    rim = np.maximum(smooth(5.2, 6.0, np.abs(x)), smooth(-5.4, -6.2, z)) * (DAM_H + 0.45 + 0.6 * np.maximum(n, -0.3))
    left = smooth(6.9, 0.2, z) ** 0.75 * smooth(4.0, 5.3, -x) * (DAM_H + 0.1 + 1.1 * n)
    right = smooth(2.0, 0.1, z) * smooth(4.0, 4.7, x) * (DAM_H - 0.2 + 0.5 * n)
    h = np.where(z < DAM_Z + 0.4, rim * up + (1 - up) * np.maximum(left, right), np.maximum(left, right))
    edge = np.minimum(7.3 - np.abs(x), 7.3 - np.abs(z)) + 0.35 * n
    h = h * smooth(-0.1, 0.7 + 0.8 * smooth(DAM_Z - 1, DAM_Z + 1.5, z), edge) ** 0.7
    # Weathered into ledges, so the rock reads as layers instead of one sheer face.
    step = 0.95
    q = h / step + 0.35 * n
    return np.maximum(0, h + 0.75 * step * (np.floor(q) + smooth(0.35, 0.95, q - np.floor(q)) - q) * smooth(0.3, 1.2, h) * smooth(DAM_Z, DAM_Z + 1, z))


def hydro(k, rng):
    W, dz, H = 15, DAM_Z, DAM_H
    SAND, SAND_D, GLASS = "#cbbfa6", "#aa9d84", "#2f6f93"
    platform(k, W, GRASS_D)
    # Valley sides: a faceted height field, rock where steep and grass where flat.
    ax = np.linspace(-7.35, 7.35, 28 if LITE else 64)
    X, Z = np.meshgrid(ax, ax, indexing="ij")
    j = np.random.default_rng(3)
    inner = (np.abs(X) < 7.3) & (np.abs(Z) < 7.3)
    X, Z = X + j.uniform(-0.09, 0.09, X.shape) * inner, Z + j.uniform(-0.09, 0.09, Z.shape) * inner
    P = np.stack([X, hydro_ground(X, Z), Z], -1).reshape(-1, 3)
    i = np.arange(X.size).reshape(X.shape)
    a, b, c, d = i[:-1, :-1].ravel(), i[1:, :-1].ravel(), i[1:, 1:].ravel(), i[:-1, 1:].ravel()
    f = P[np.concatenate([np.stack([a, d, c], 1), np.stack([a, c, b], 1)])]
    f = f[f[:, :, 1].max(1) > 0.06]
    n = np.cross(f[:, 1] - f[:, 0], f[:, 2] - f[:, 0])
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    mid = f.mean(1)
    steep = smooth(0.8, 0.6, n[:, 1])[:, None]
    strata = (0.5 + 0.5 * np.sin(mid[:, 1] * 5 + mid[:, 0] * 0.7))[:, None]
    rock = srgb("#94836a") * (1 - strata) + srgb("#ab9a7e") * strata
    col = (rock * steep + srgb("#6f8c46") * (1 - steep)) * j.uniform(0.85, 1.12, (len(f), 1))
    k.add("matte", f.reshape(-1, 3), np.repeat(n, 3, 0), np.arange(len(f) * 3).reshape(-1, 3), np.repeat(col, 3, 0))
    ground = lambda x, z: float(hydro_ground([x], [z])[0])

    # Spillway: one wide curved chute between training walls, with a sill at the toe.
    zs = np.linspace(dz - 0.5, TOE, 9 if LITE else 18)
    for z0, z1 in zip(zs, zs[1:]):
        y0, y1 = float(spill_y(z0)), float(spill_y(z1))
        k.prism([(z0, 0), (z1, 0), (z1, y1), (z0, y0)], -SPILL, SPILL, SAND_D)
        for sg in (-1, 1):
            k.prism([(z0, 0), (z1, 0), (z1, y1 + 0.8), (z0, y0 + 0.8)], sg * (SPILL + 0.2) - 0.2, sg * (SPILL + 0.2) + 0.2, SAND)
    for sg in (-1, 1):  # walls along the basin, down to the river
        k.box(0.4, 0.75, 7.45 - TOE, (sg * (SPILL + 0.2), 0, (7.45 + TOE) / 2), SAND)
        k.box(0.5, 0.9, 0.5, (sg * (SPILL + 0.2), 0, 7.2), SAND_D)
    # Piers and steel gates, held part open: water runs out beneath them.
    for x in (-1.25, 1.25):
        k.prism([(dz - 1.0, 0), (dz + 0.9, 0), (dz + 1.5, SILL - 0.2), (dz + 0.7, H), (dz - 1.0, H)], x - 0.2, x + 0.2, SAND)
    for x in (-2.5, 0, 2.5):
        k.box(2.12, 1.3, 0.14, (x, SILL + 0.52, dz + 0.05), "#3a6d94", "paint")
        for y in (0.62, 1.05, 1.5):
            k.box(2.12, 0.09, 0.12, (x, SILL + y, dz + 0.16), "#2b5270", "paint", b=0)
        for u in (-0.7, 0, 0.7):
            k.box(0.08, 1.2, 0.1, (x + u, SILL + 0.55, dz + 0.16), "#2b5270", "paint", b=0)
    # Towers either side, ribbed like cast concrete, and wing walls into the rock.
    for sg in (-1, 1):
        x = sg * 5.0
        k.box(2.1, H, 3.0, (x, 0, dz), SAND, b=0.06)
        for u in np.linspace(-0.85, 0.85, 5):
            k.box(0.2, H - 0.35, 0.12, (x + u, 0, dz + 1.53), SAND_D)
        for u in np.linspace(-1.2, 1.2, 6):
            k.box(0.12, H - 0.35, 0.2, (x + 1.08, 0, dz + u), SAND_D)
        k.box(2.3, 0.22, 3.2, (x, H - 0.22, dz), CONCRETE, b=0.04)
        k.box(0.8, H, 1.5, (sg * 6.3, 0, dz - 0.2), SAND, b=0.05)
    # Crest road on girders, with railings and lamps.
    k.box(13.5, 0.22, 1.5, (0, H, dz - 0.2), CONCRETE)
    k.box(13.5, 0.02, 1.0, (0, H + 0.22, dz - 0.2), ASPHALT, b=0)
    for z in (dz - 0.75, dz + 0.35):
        k.box(7.9, 0.34, 0.16, (0, H - 0.34, z), SAND_D)
    for z in (dz - 0.92, dz + 0.52):
        for x in np.linspace(-6.7, 6.7, 10 if LITE else 20):
            k.box(0.045, 0.4, 0.045, (x, H + 0.22, z), STEEL_D, "paint", b=0)
        for y in (0.42, 0.6):
            k.strut((-6.7, H + y, z), (6.7, H + y, z), 0.022, STEEL_D, "metal")
    for i in range(12):
        k.box(0.5, 0.012, 0.05, (-6.05 + i * 1.1, H + 0.24, dz - 0.2), WHITE, b=0)
    for x in (-6.5, -3.2, 0, 3.2, 6.5):
        lamp(k, x, dz + 0.45, 0.8, H + 0.22)
    # Control house on the left tower, hoist house on the right, a gantry crane between.
    for x, w, h in ((-5.0, 1.9, 1.5), (5.0, 1.5, 1.05)):
        k.box(w, h, 0.95, (x, H, dz + 1.0), CREAM, b=0.05)
        k.box(w - 0.3, h * 0.42, 0.03, (x, H + h * 0.4, dz + 1.49), GLASS, "glass", b=0)
        k.windows(w - 0.2, h, 0.85, (x + 0.1, H, dz + 1.1), 1, 4, 2, rng, 0.8, (0.8, 0.42), h * 0.15)
        k.box(w + 0.22, 0.13, 1.2, (x, H + h, dz + 1.0), SAND_D, b=0.03)
        k.box(0.4, 0.2, 0.35, (x - 0.3, H + h + 0.13, dz + 0.9), STEEL, "paint")
    k.strut((-5.6, H + 1.6, dz + 0.9), (-5.6, H + 2.9, dz + 0.9), 0.03, STEEL_D)
    for x in (1.3, 2.5):
        for z in (dz - 0.85, dz + 0.45):
            k.box(0.12, 1.3, 0.12, (x, H + 0.22, z), YELLOW, "paint", b=0)
        k.box(0.14, 0.16, 1.7, (x, H + 1.5, dz - 0.2), YELLOW, "paint")
    k.box(1.5, 0.14, 0.3, (1.9, H + 1.64, dz - 0.2), YELLOW, "paint")
    k.box(0.45, 0.3, 0.4, (1.9, H + 1.75, dz - 0.2), DARK, "paint")

    # Powerhouse on the right bank, fed by penstocks down the slope.
    k.box(2.9, 0.12, 5.0, (5.85, 0, 4.1), CONCRETE)
    office(k, 2.2, 1.9, 3.2, 6.0, 3.5, rng, CREAM)
    for z in (2.4, 3.5, 4.6):
        k.box(0.12, 1.9, 0.16, (7.14, 0, z), SAND_D)
        k.cyl(0.24, 0.24, 0.28, (6.0, 2.0, z), STEEL, "metal", 14)
    for x in (5.4, 6.4):
        p0, p1 = np.array((x, H - 1.2, dz + 1.2)), np.array((x, 0.9, 2.0))
        k.tube(p0, p1, 0.27, "#7f98a8", "metal", 14)
        for t in (0.25, 0.5, 0.75):
            q = p0 + (p1 - p0) * t
            k.box(0.7, q[1] + 0.05, 0.2, (x, 0, q[2]), CONCRETE)
    for x, z in ((5.0, 6.0), (5.0, 6.8)):
        k.box(0.35, 0.4, 0.35, (x, 0.12, z), "#3a6d94", "paint")
    exit_tower(k, (6.0, 6.2), (W / 2 - 0.5, 5.0))
    # Boulders at the foot of the banks.
    r = np.random.default_rng(9)
    for q in range(10 if LITE else 26):
        x, z = -r.uniform(4.4, 7.0), r.uniform(1.5, 7.0)
        k.blob(r.uniform(0.16, 0.42), (x, ground(x, z), z), "#9b8c74" if r.random() < 0.6 else "#857a69", seed=q + 40, s=(1, 0.75, 1))
    for q in range(6 if LITE else 16):  # shrubs on the ledges
        x, z = (-r.uniform(4.6, 6.6), r.uniform(0.6, 5.0)) if q % 2 else (r.uniform(6.3, 6.9), r.uniform(-5.5, 1.0))
        k.blob(r.uniform(0.16, 0.3), (x, ground(x, z), z), "#5f8a3c", "leaf", seed=q + 90, s=(1, 0.8, 1))
    at = CENTERS["hydro"]
    for kind, x, z, s in (
        ("pine", -6.6, 0.9, 1.0), ("pine", -5.4, 1.4, 0.75), ("pine", -6.4, 2.3, 0.95), ("pine", -5.2, 3.2, 0.8), ("broad", -6.7, 4.4, 0.8), ("pine", -5.3, 4.9, 0.7),
        ("broad", -6.3, 5.9, 0.7), ("pine", -6.6, -3.0, 0.9), ("pine", -6.5, -4.7, 1.1), ("pine", -6.3, -6.4, 1.0), ("pine", -4.0, -6.6, 1.15),
        ("broad", -1.8, -6.7, 0.8), ("pine", 0.6, -6.6, 1.0), ("pine", 3.1, -6.7, 1.1), ("pine", 5.4, -6.5, 0.9), ("pine", 6.6, -5.4, 0.8), ("broad", 6.7, -3.4, 0.6),
    ):
        tree(kind, x, z, TOP + ground(x, z) - 0.05, s, at)


def thermal(k, rng):
    platform(k, 12, "#8e8f8a")
    plot(k, 5.4, 11, -3.1, 0, "#a39d90")
    cooling_tower(k, -3.2, -3.0, 2.2, 6.6)
    cooling_tower(k, -3.5, 2.1, 1.85, 5.6)
    # Boiler houses: steel-framed blocks with louvers, windows and rooftop plant.
    for i, bx in enumerate((1.1, 3.75)):
        k.box(2.3, 4.7, 2.4, (bx, 0, -2.1), "#c9d0d3" if i else "#d8dcdb", "paint", b=0.05)
        for q in (1.55, 3.1, 4.55):
            k.box(2.42, 0.12, 2.52, (bx, q, -2.1), BLUE_ROOF, "paint", b=0.02)
        for c in (-1.12, -0.38, 0.38, 1.12):
            k.box(0.1, 4.7, 0.1, (bx + c, 0, -0.87), "#9aa5ab", "paint", b=0)
            k.box(0.1, 4.7, 0.1, (bx + 1.18, 0, -2.1 + c), "#9aa5ab", "paint", b=0)
        k.windows(2.2, 1.4, 2.3, (bx + 0.06, 1.68, -2.05), 2, 3, 3, rng, 0.75, (0.6, 0.6))
        k.windows(2.2, 1.35, 2.3, (bx + 0.06, 3.2, -2.05), 2, 3, 3, rng, 0.6, (0.6, 0.6))
        k.box(2.0, 0.08, 2.1, (bx, 4.7, -2.1), "#8f979c", b=0)
        k.box(0.8, 0.5, 0.6, (bx - 0.5, 4.75, -1.6), STEEL, "paint")
        k.box(0.55, 0.35, 0.9, (bx + 0.5, 4.75, -2.6), STEEL_D, "paint")
        k.cyl(0.2, 0.2, 0.55, (bx + 0.6, 4.75, -1.4), STEEL, "metal", 14)
        k.tube((bx - 0.9, 4.95, -2.9), (bx + 0.9, 4.95, -2.9), 0.09, YELLOW, "paint", 8)
    for q in (2.2, 3.6):  # link bridges between the blocks
        k.box(0.5, 0.45, 0.6, (2.42, q, -2.3), BLUE_ROOF, "paint")
    for cx in (0.4, 2.2, 4.0):
        chimney(k, cx, -4.5, 9.4, 0.42)
        k.box(0.55, 0.55, 1.0, (cx, 2.7, -3.7), STEEL, "paint")
    # Turbine hall with a sawtooth roof.
    k.box(5.4, 1.5, 4.0, (2.3, 0, 1.1), "#dad6cc", b=0.05)
    k.box(5.52, 0.16, 4.12, (2.3, 0, 1.1), CONCRETE_D, b=0.02)
    k.windows(5.2, 1.3, 3.8, (2.41, 0.15, 1.21), 1, 7, 5, rng, 0.85, (0.62, 0.5))
    for i in range(3):
        x0 = -0.3 + i * 1.15
        k.prism([(2.2, 1.5), (3.05, 1.5), (3.05, 2.0)], x0, x0 + 1.05, BLUE_ROOF, "paint")
    k.box(1.0, 1.0, 0.05, (4.2, 0, 3.12), YELLOW, "paint")
    for i, tx in enumerate((0.4, 1.65, 2.9, 4.15)):
        tank(k, tx, 0.1, 0.5, 1.0, WHITE, 1.5)
    k.tube((0.4, 2.0, 0.72), (4.15, 2.0, 0.72), 0.06, YELLOW, "paint")
    for x in (3.55, 4.55):
        roof_fan(k, x, 1.5, 2.3, 0.85)
    # Pipe racks from the towers.
    for y, z in ((2.2, -2.6), (2.45, -2.3)):
        k.tube((-1.55, y, z), (0, y, z), 0.13, STEEL)
    k.tube((-1.9, 1.0, 2.0), (-0.4, 1.0, 2.0), 0.16, STEEL)
    k.tube((-0.75, 1.0, 2.0), (-0.75, 2.2, 2.0), 0.12, STEEL)
    k.tube((-0.75, 2.2, 2.0), (-0.75, 2.2, -1.0), 0.12, STEEL)
    for z in (1.4, 0.2, -1.0):
        k.box(0.1, 2.1, 0.1, (-0.95, 0, z), STEEL_D, "paint", b=0)
        k.box(0.55, 0.08, 0.08, (-0.78, 2.05, z), STEEL_D, "paint", b=0)
    for bx in (-4.5, -3.0, -1.4):
        transformer(k, bx, 4.9, 0.72)
        k.box(0.1, 0.95, 1.3, (bx + 0.78, 0, 4.9), CONCRETE)
    k.box(0.1, 0.95, 1.3, (-5.28, 0, 4.9), CONCRETE)
    # Coal yard and road.
    plot(k, 1.0, 11, 5.35, 0, ASPHALT)
    exit_tower(k, (3.6, 5.0), (0.0, 5.6))
    for x, z in ((5.0, 4.0), (5.0, 1.0), (-0.3, 3.9)):
        lamp(k, x, z, 1.1)


def solar(k, rng):
    """The tilted panels themselves are instanced in models.ts."""
    platform(k, 12, "#8fa35a")
    for r in range(5):
        z = -4.9 + r * 1.9
        for c in range(4):
            x = -4.6 + c * 2.3
            for sx in (-0.75, 0.75):
                k.box(0.07, 0.62, 0.07, (x + sx, 0, z + 0.32), STEEL, "metal", b=0)
                k.box(0.07, 1.05, 0.07, (x + sx, 0, z - 0.35), STEEL, "metal", b=0)
        k.tube((-5.6, 0.6, z + 0.32), (3.3, 0.6, z + 0.32), 0.035, STEEL)
        k.tube((-5.6, 1.02, z - 0.35), (3.3, 1.02, z - 0.35), 0.035, STEEL)
        plot(k, 9.0, 0.5, -1.15, z + 0.95, "#a59a77", 0.015)
    plot(k, 1.7, 11, 4.65, 0, GRAVEL)
    for z in (-3.9, -1.9, 0.1, 2.0):
        k.box(1.0, 0.1, 1.1, (4.6, 0, z), CONCRETE)
        k.box(0.8, 1.0, 0.9, (4.6, 0.1, z), WHITE, "paint", b=0.05)
        k.box(0.82, 0.07, 0.5, (4.6, 0.8, z + 0.21), "#ffffff", "glow", b=0)
        for i in range(4):
            k.box(0.02, 0.04, 0.55, (5.01, 0.25 + i * 0.1, z), STEEL_D, "paint", b=0)
    office(k, 2.7, 1.3, 1.7, -3.6, 4.55, rng)
    transformer(k, 0.4, 4.7, 0.8)
    exit_tower(k, (3.0, 4.6), (5.6, 0.4))
    at = CENTERS["solar"]
    for x, z in ((-5.5, 4.9), (-1.4, 5.3), (5.4, 5.3), (-5.6, 3.7)):
        tree("broad", x, z, s=0.8, at=at)


WIND_SPOTS = ((-3.2, -3.0, 8.4), (2.6, -3.6, 9.2), (-3.4, 2.8, 7.6), (2.4, 2.2, 8.0))


def wind(k, rng):
    platform(k, 12, "#a9b06a")
    for x, z, h in WIND_SPOTS:
        k.cyl(1.05, 1.0, 0.05, (x, 0, z), GRAVEL)
        k.lathe([(0.6, 0), (0.58, 0.2), (0.34, 0.26)], (x, 0, z), CONCRETE, seg=24)
        n = 10
        k.lathe([(0.3 - 0.16 * i / n, h * i / n) for i in range(n + 1)], (x, 0, z), "#f1f2f0", "paint", 24)
        k.lathe([(0.302, 0.1), (0.29, 0.75)], (x, 0, z), "#d9dcdb", "paint", 24, cap=False)
        k.box(0.03, 0.38, 0.2, (x + 0.29, 0.28, z), DARK, "paint", b=0)
        # Nacelle, turned to the rotor's heading.
        m = rot(0, math.pi / 4, 0)
        prof = [(0.12, -0.95), (0.25, -0.85), (0.31, -0.4), (0.31, 0.2), (0.24, 0.42), (0.2, 0.45)]
        k.lathe(prof, (x, h + 0.1, z), "#f1f2f0", "paint", 20, m @ rot(math.pi / 2, 0, 0))
        p = m @ np.array([0, 0.42, -0.55])
        k.box(0.36, 0.1, 0.4, (x + p[0], h + 0.05 + p[1], z + p[2]), STEEL, "paint", ry=math.pi / 4)
    for x0, z0, x1, z1 in ((-3.2, 0, 2.6, 0), (-3.2, -3, -3.2, 2.8), (2.6, -3.6, 2.6, 2.2), (2.6, 0, 5.8, 0)):
        plot(k, max(abs(x1 - x0), 0.55) + 0.001, max(abs(z1 - z0), 0.55), (x0 + x1) / 2, (z0 + z1) / 2, "#c2b48f", 0.02 + 0.004 * abs(z1))
    office(k, 1.9, 1.1, 1.4, 0.0, -0.6, rng)
    transformer(k, 0.1, 1.5, 0.75)
    exit_tower(k, (4.6, -1.4), (5.6, -4.0))
    at = CENTERS["wind"]
    r = np.random.default_rng(31)
    for x, z in ((-5.2, -0.2), (-0.4, -5.2), (-5.3, 5.1), (0.2, 5.3), (4.9, 4.9), (5.2, 2.4), (-1.6, 4.4), (-5.4, -5.0), (4.9, -5.4), (-5.2, 2.0), (3.4, 5.2)):
        tree("palm" if z > 1 else "broad", x, z, s=r.uniform(0.8, 1.15), at=at)
    for _ in range(8 if LITE else 22):
        x, z = r.uniform(-5.5, 5.5, 2)
        if all(math.hypot(x - a, z - b) > 1.4 for a, b, _ in WIND_SPOTS) and abs(z) > 0.8 and not (-1.5 < x < 1.3 and -1.5 < z < 2.3):
            k.blob(r.uniform(0.1, 0.2), (x, 0.04, z), "#7f8f49", seed=int(r.integers(99)))


def blade_mesh(k):
    """One rotor: three tapered, twisted blades and a spinner, axis along +z."""
    n = 8 if LITE else 14
    for b in range(3):
        m = rot(0, 0, b * 2 * math.pi / 3)
        rings = []
        for i in range(n + 1):
            t = i / n
            chord = np.interp(t, [0, 0.08, 0.22, 1], [0.16, 0.18, 0.4, 0.07])
            thick = np.interp(t, [0, 0.12, 0.3, 1], [0.16, 0.12, 0.06, 0.015])
            tw = math.radians(np.interp(t, [0, 0.25, 1], [28, 16, 1]))
            ring = []
            for j in range(10):
                a = j / 10 * 2 * math.pi
                u, v = math.cos(a) * chord / 2 - chord * 0.12, math.sin(a) * thick / 2
                ring.append((0.12 + t * 3.1, u * math.cos(tw) - v * math.sin(tw), u * math.sin(tw) + v * math.cos(tw)))
            rings.append(ring)
        for i in range(n):
            col = RED if 0.8 < (i + 0.5) / n < 0.93 else "#f4f5f3"
            for j in range(10):
                q = [rings[i][j], rings[i + 1][j], rings[i + 1][(j + 1) % 10], rings[i][(j + 1) % 10]]
                k.poly([(q, np.mean(q, 0) - np.mean(rings[i] + rings[i + 1], 0))], col, "paint", m)
    k.lathe([(0.24, -0.12), (0.25, 0.08), (0.2, 0.24), (0.1, 0.34), (0, 0.37)], (0, 0, 0), "#f1f2f0", "paint", 20, rot(math.pi / 2, 0, 0), crease=50)


def cogen(k, rng):
    platform(k, 11, "#8c9b58")
    plot(k, 10.2, 3.3, 0, 3.6, "#b5a98d")
    plot(k, 3.4, 6.0, 3.4, -2.4, "#a99c80", 0.034)
    cooling_tower(k, -3.6, -2.0, 1.25, 3.6)
    cooling_tower(k, -3.5, 1.7, 1.1, 3.1)
    # Brick boiler hall with arched windows and a clay-tile roof lantern.
    H = 3.0
    k.box(4.0, H, 3.2, (0.6, 0, -1.0), BRICK, b=0.04)
    k.box(4.14, 0.35, 3.34, (0.6, 0, -1.0), CREAM)
    k.box(4.22, 0.2, 3.42, (0.6, H - 0.12, -1.0), CREAM)
    for x in (-1.4, -0.4, 0.6, 1.6, 2.6):
        k.box(0.2, 2.55, 0.1, (x, 0.35, 0.64), "#b9694d", b=0.02)
    for z in (-2.6, -1.53, -0.47, 0.6):
        k.box(0.1, 2.55, 0.2, (2.64, 0.35, z), "#b9694d", b=0.02)

    def arch(x, z, side):
        m = rot(0, math.pi / 2 if side else 0, 0)
        out = lambda w, h, dep: [(math.cos(a) * w / 2, h - w / 2 + math.sin(a) * w / 2, dep) for a in np.linspace(0, math.pi, 9)] + [(-w / 2, 0, dep), (w / 2, 0, dep)]
        k.poly([(out(0.68, 2.0, 0.02), (0, 0, 1))], CREAM, r=m, p=(x, 0.55, z))
        k.poly([(out(0.52, 1.88, 0.03), (0, 0, 1))], srgb("#ffbe6b") * 0.85, "window", r=m, p=(x, 0.61, z))
        for q, w, h in (((0, 0), 0.03, 1.8), ((0, 0.6), 0.52, 0.03), ((0, 1.2), 0.52, 0.03)):
            k.poly([([(-w / 2, q[1], 0.04), (w / 2, q[1], 0.04), (w / 2, q[1] + h, 0.04), (-w / 2, q[1] + h, 0.04)], (0, 0, 1))], CREAM, r=m, p=(x, 0.61, z))
    for x in (-0.9, 0.1, 1.1, 2.1):
        arch(x, 0.6, False)
    for z in (-2.07, -1.0, 0.07):
        arch(2.6, z, True)
    k.box(3.9, 0.08, 3.1, (0.6, H + 0.06, -1.0), "#8c8279", b=0)
    k.prism([(-1.9, H + 0.5), (0.05, H + 0.5), (-0.92, H + 1.15)], 0.55, 2.35, TERRA)
    k.box(1.6, 0.5, 1.7, (1.45, H + 0.08, -0.92), BRICK)
    k.windows(1.5, 0.45, 1.6, (1.5, H + 0.1, -0.87), 1, 5, 5, rng, 0.9, (0.7, 0.6))
    k.box(1.3, 0.8, 1.2, (-0.6, H + 0.08, -0.3), CREAM)
    k.box(1.4, 0.1, 1.3, (-0.6, H + 0.88, -0.3), TERRA_D)
    chimney(k, -0.6, -2.0, 5.0, 0.36, H)
    # Cane mill: long shed with a clay roof, conveyor and yard.
    k.box(5.2, 1.0, 1.7, (1.0, 0, 2.75), CREAM)
    k.prism([(1.75, 1.0), (3.75, 1.0), (2.75, 1.6)], -1.75, 3.75, TERRA)
    k.windows(5.0, 0.95, 1.6, (1.11, 0.05, 2.81), 1, 8, 3, rng, 0.8, (0.55, 0.45))
    k.box(0.9, 0.85, 0.05, (3.0, 0, 3.61), WOOD)
    tank(k, -2.2, 3.0, 0.55, 1.3, "#d7dadb")
    plot(k, 10.4, 1.0, 0, 4.65, ASPHALT, 0.045)
    for x in (-2.6, 1.4):  # cane trucks
        k.box(0.5, 0.52, 0.6, (x + 0.8, 0.17, 4.65), RED if x < 0 else YELLOW, "paint", b=0.05)
        k.box(1.34, 0.1, 0.66, (x - 0.14, 0.17, 4.65), DARK, "paint")
        for i in range(5):
            k.tube((x - 0.75, 0.34 + (i % 2) * 0.14, 4.45 + i * 0.1), (x + 0.48, 0.34 + (i % 2) * 0.14, 4.45 + i * 0.1), 0.09, "#9fae58", "matte", 6)
        for wx in (-0.55, 0.05, 0.8):
            for wz in (-0.3, 0.3):
                k.tube((x + wx, 0.17, 4.65 + wz - 0.06), (x + wx, 0.17, 4.65 + wz + 0.06), 0.14, "#26282b", "matte", 12)
                k.cyl(0.06, 0.06, 0.02, (x + wx, 0.17, 4.65 + wz + 0.065), STEEL, "metal", 8, rot(math.pi / 2, 0, 0))
    for x, z, s, q in ((4.2, -3.6, 1.25, 1.0), (4.2, -1.9, 1.05, 0.9), (3.6, -4.5, 0.7, 0.8)):  # bagasse
        k.blob(s, (x, -0.1, z), "#c9ae74", seed=int(s * 20), rough=0.07, s=(1, q, 1.1), sub=3)
    a, b = np.array([4.5, 1.1, -3.9]), np.array([2.62, 2.6, -2.2])
    k.tube(a, b, 0.24, BLUE_ROOF, "paint", 10)
    mid = (a + b) / 2
    k.box(0.12, mid[1], 0.12, (mid[0], 0, mid[2]), STEEL_D, "paint")
    k.box(0.6, 0.55, 0.7, (2.85, 2.35, -2.2), BLUE_ROOF, "paint")
    transformer(k, 0.6, -4.0, 0.75)
    exit_tower(k, (-4.2, -4.2), (-1.5, -5.0))
    at = CENTERS["cogen"]
    for x, z in ((-4.95, 3.4), (4.95, 1.0), (4.95, 2.4), (-4.9, 0.0)):
        tree("palm", x, z, s=0.95, at=at)


def grid(k, rng):
    platform(k, 11, "#8d8f8c")
    plot(k, 9.8, 9.8, 0, 0, "#aaa79f")
    for x in (-2.8, 0, 2.8):
        transformer(k, x, 2.4, 1.15)
        plot(k, 2.2, 2.0, x, 2.4, CONCRETE_D, 0.045)
    for z in (-1.6, 0.4):  # busbar gantries
        for x in (-4.0, 0, 4.0) if z < 0 else (-4.0, 4.0):
            for s in (-0.12, 0.12):
                k.strut((x + s * 1.6, 0, z), (x + s * 0.6, 3.6, z), 0.05, STEEL)
            for i in range(6):
                k.strut((x - 0.17 + i * 0.018, i * 0.6, z), (x + 0.17 - i * 0.018, (i + 1) * 0.6, z), 0.022, STEEL)
        for y in (3.45, 3.7):
            k.tube((-4.2, y, z), (4.2, y, z), 0.05, STEEL)
        for i in range(28):
            s = i % 2
            k.strut((-4.2 + i * 0.3, 3.45 + s * 0.25, z), (-3.9 + i * 0.3, 3.7 - s * 0.25, z), 0.02, STEEL)
        for x in (-2.8, 0, 2.8):
            for j in range(5):
                k.cyl(0.08, 0.05, 0.08, (x, 2.95 + j * 0.1, z), "#8b4f36", "paint", 10)
    for x in (-2.8, 0, 2.8):
        for s in (-0.5, 0, 0.5):
            k.tube((x + s, 2.95, -1.8), (x + s, 2.95, 0.6), 0.03, "#c08a4a", "metal", 6)
            k.tube((x + s * 0.92, 2.95, 0.6), (x + s * 0.92, 1.95, 2.6), 0.018, "#c08a4a", "metal", 6)
        for z in (-0.6,):  # circuit breakers
            for s in (-0.5, 0, 0.5):
                k.box(0.22, 0.75, 0.22, (x + s, 0, z), STEEL_D, "paint")
                for j in range(6):
                    k.cyl(0.09, 0.06, 0.11, (x + s, 0.75 + j * 0.12, z), "#d7d3ca", "paint", 10)
    office(k, 3.0, 1.4, 1.8, -2.8, -3.7, rng, CREAM)
    fence(k, [(-4.95, -1.1), (-4.95, -4.95), (4.95, -4.95), (4.95, 4.95), (-4.95, 4.95), (-4.95, 1.1)], 0.8)
    for x, z in ((-4.3, 4.3), (4.3, 4.3), (4.3, -1.0)):
        k.cyl(0.08, 0.02, 5.0, (x, 0, z), STEEL, "metal", 8)
    for x, z in ((-4.4, -2.4), (4.4, 0.6), (0, 4.4)):
        lamp(k, x, z, 1.3)
    pylon(k, 9.5, 2.0, 2.2, 3, -4.5 + 0.6)


def city(k, rng):
    platform(k, 12, "#9a9c9e")
    streets_x, streets_z = (-1.9, 1.25), (-1.95, 1.1)
    for z in streets_x:
        plot(k, 11.3, 0.62, 0, z, ASPHALT, 0.03)
    for x in streets_z:
        plot(k, 0.62, 11.3, x, 0, ASPHALT, 0.034)
    for i in range(18):
        for z in streets_x:
            plot(k, 0.26, 0.03, -5.4 + i * 0.64, z, WHITE, 0.04)
        for x in streets_z:
            plot(k, 0.03, 0.26, x, -5.4 + i * 0.64, WHITE, 0.044)

    def roof_plant(x, z, w, d, y, n=2):
        k.box(w, 0.14, 0.08, (x, y, z + d / 2 - 0.04), CONCRETE)
        k.box(w, 0.14, 0.08, (x, y, z - d / 2 + 0.04), CONCRETE)
        k.box(0.08, 0.14, d, (x + w / 2 - 0.04, y, z), CONCRETE)
        k.box(0.08, 0.14, d, (x - w / 2 + 0.04, y, z), CONCRETE)
        for _ in range(n):
            k.box(0.42, 0.26, 0.34, (x + rng.uniform(-0.3, 0.3) * (w - 0.7), y, z + rng.uniform(-0.3, 0.3) * (d - 0.7)), STEEL, "paint")

    def tower(x, z, w, h, d, wall, lit=0.55, steps=()):
        k.box(w, h, d, (x, 0, z), wall, "paint", b=0.05)
        k.box(w + 0.16, 0.42, d + 0.16, (x, 0, z), CONCRETE_D, b=0.03)
        rows, cx, cz = round(h / 0.36), round(w / 0.32), round(d / 0.32)
        k.windows(w - 0.2, h - 0.12, d - 0.2, (x + 0.1, 0, z + 0.1), rows, cx, cz, rng, lit, (0.66, 0.6), 0.5)
        y, cw, cd = h, w, d
        for f, dh in steps:
            cw, cd = cw * f, cd * f
            k.box(cw, dh, cd, (x, y, z), wall, "paint", b=0.05)
            k.windows(cw - 0.12, dh, cd - 0.12, (x + 0.06, y, z + 0.06), max(1, round(dh / 0.36)), max(2, round(cw / 0.32)), max(2, round(cd / 0.32)), rng, lit, (0.66, 0.6))
            y += dh
        roof_plant(x, z, cw, cd, y, 1 if cw < 1.3 else 2)
        return y

    def curtain(x, z, w, h, d):
        """Glass tower: floor plates around a glazed core."""
        k.box(w, h, d, (x, 0, z), "#44657c", "glass", b=0.06)
        k.windows(w, h, d, (x, 0, z), round(h / 0.3), round(w / 0.3), round(d / 0.3), rng, 0.42, (0.86, 0.72), 0.45, 0.35)
        for i in range(int(h / 0.6) + 1):
            k.box(w + 0.06, 0.045, d + 0.06, (x, i * 0.6, z), "#c9d3d8", "paint", b=0)
        roof_plant(x, z, w, d, h, 2)

    curtain(-3.6, -3.7, 1.9, 7.4, 1.9)
    k.cyl(0.05, 0.02, 1.9, (-3.6, 7.4, -3.7), STEEL, "metal", 8)
    tower(-4.6, -4.9, 1.0, 4.4, 1.0, BRICK)
    tower(-0.45, -4.0, 1.9, 5.0, 2.0, "#d8cdb9", steps=((0.72, 1.2), (0.6, 0.8)))
    tower(2.4, -3.6, 1.5, 6.4, 1.9, "#dfe2e1")
    curtain(4.4, -4.1, 1.5, 4.6, 1.6)
    tower(4.6, -2.7, 1.0, 2.6, 0.7, BRICK)
    tower(-4.4, -0.5, 1.5, 3.8, 1.6, "#cfd6d9", steps=((0.7, 0.8),))
    tower(-2.9, 0.1, 0.9, 2.4, 1.2, TERRA)
    tower(-0.45, -0.35, 1.9, 3.1, 1.9, "#e4ddcf")
    k.cyl(0.62, 0.62, 0.07, (-0.45, 3.1, -0.35), DARK, "paint", 28)
    k.torus(0.48, 0.03, (-0.45, 3.18, -0.35), "#ffffff", "glow", 28)
    tower(2.2, -0.35, 1.1, 4.2, 1.7, "#b9c6cc")
    tower(3.8, -0.4, 1.3, 3.0, 1.6, "#ddd2bd")
    # Park with a church, and terracotta-roofed houses toward the front.
    plot(k, 2.6, 3.6, -0.42, 3.6, GRASS, 0.05)
    k.box(0.9, 0.8, 1.5, (-0.7, 0.05, 3.3), WHITE)
    k.prism([(2.5, 0.85), (4.1, 0.85), (3.3, 1.35)], -1.2, -0.2, TERRA)
    k.box(0.5, 1.7, 0.5, (0.05, 0.05, 3.75), WHITE)
    k.lathe([(0.4, 1.75), (0.0, 2.45)], (0.05, 0, 3.75), TERRA, seg=4, r=rot(0, math.pi / 4, 0))
    k.poly([([(-0.06, 1.2, 4.01), (0.16, 1.2, 4.01), (0.16, 1.55, 4.01), (-0.06, 1.55, 4.01)], (0, 0, 1))], srgb("#ffc77a"), "window")
    for x, z in ((-5.0, 2.3), (-3.9, 2.2), (-2.8, 2.3), (-5.0, 3.5), (-3.8, 3.4), (-2.8, 3.5), (-4.9, 4.7), (-3.7, 4.7), (4.6, 2.2), (5.0, 3.4), (4.9, 4.7), (2.0, 2.2), (3.2, 2.2)):
        house(k, x, z, 0.85, 0.75, rng.uniform(0.5, 0.95), 0, ("#e9e6df", "#e6cf9f", "#d9a98a", "#b9cdd3")[rng.integers(4)], TERRA if rng.random() < 0.75 else TERRA_D)
    pylon(k, 9.5, 2.0, 2.2, 3, 4.5)
    for x in (-4.6, -0.4, 3.0):
        for z in (-2.32, 1.67):
            lamp(k, x, z, 0.75)
    for z in (-4.4, 3.0, 5.0):
        lamp(k, 1.52, z, 0.75)
    # Price ring: the page colors this by spot price.
    for sg in (-1, 1):
        k.box(11.6, 0.05, 0.09, (0, 0, sg * 5.76), "#ffffff", "price", b=0)
        k.box(0.09, 0.05, 11.6, (sg * 5.76, 0, 0), "#ffffff", "price", b=0)
    at = CENTERS["city"]
    for x, z in ((-1.3, 2.3), (0.5, 2.4), (0.6, 4.9), (-1.3, 4.9), (-0.4, 5.1), (0.7, 3.2), (1.9, 3.5), (-3.3, -1.3), (5.3, -1.2), (3.3, 3.2)):
        tree("broad", x, z, s=0.62, at=at)


# ---- land ----------------------------------------------------------------------------------

WATER_Y = -0.22
ROUTES = [
    [(-11, -13), (-8, -13), (-8, -3.5), (-3.9, -3.5)], [(0, -12.4), (0, -5.25)], [(-12.4, 0.4), (-5.25, 0.4)],
    [(-12.4, 14), (-8, 14), (-8, 3.5), (-3.9, 3.5)], [(-1.5, 13), (-1.5, 5.05)], [(5.25, 0), (12.6, 0)],
]
ROADS = [
    [(5.9, -18), (12.2, -18)], [(18, -12.2), (18, -5.4)], [(-10.6, -20), (-5.9, -20)],
    [(5.3, 18), (9.5, 18), (9.5, 7.5), (15, 7.5), (15, 5.4)], [(-12.2, 20.5), (-5.3, 20.5)],
    [(23.4, 0), (40, 0)], [(23.9, -18), (40, -18)], [(9.5, 18), (9.5, 40)], [(8.4, -18), (8.4, -5.5), (18, -5.5)],
    [(-12.2, -4), (-10, -4), (-10, 9), (-16, 9), (-16, 12.2)],
]
RIVER = [(-18, -10.0), (-18.6, -8.5), (-22, -8.2), (-26.5, -7.0), (-28.6, -2.5), (-28.0, 3), (-29.5, 8), (-31, 14), (-34, 22)]

POOL = [(-20.4, -9.3), (-15.6, -9.3)]  # where the dam's water lands


def river_dist(x, z):
    """Distance to the river's course, which widens into a pool below the dam."""
    return np.minimum(seg_dist(x, z, RIVER), np.maximum(seg_dist(x, z, POOL) - 1.0, 0))


def seg_dist(x, z, pts):
    best = np.full(np.shape(x), 1e9)
    for (ax, az), (bx, bz) in zip(pts, pts[1:]):
        dx, dz = bx - ax, bz - az
        t = np.clip(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz), 0, 1)
        best = np.minimum(best, np.hypot(x - ax - t * dx, z - az - t * dz))
    return best


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def plate_dist(x, z):
    """Distance to the nearest facility platform."""
    d = np.full(np.shape(x), 1e9)
    for n, (cx, cz) in CENTERS.items():
        h = SIZES[n] / 2
        if n == "hub":
            q = np.hypot(x, z) - h
        else:
            q = np.hypot(np.maximum(np.abs(x - cx) - h, 0), np.maximum(np.abs(z - cz) - h, 0))
        d = np.minimum(d, q)
    return np.maximum(d, 0)


def under_plate(x, z, margin):
    """Whether points lie at least `margin` inside a platform's outline."""
    hid = np.hypot(x, z) < SIZES["hub"] / 2 - margin
    for n, (cx, cz) in CENTERS.items():
        if n != "hub":
            hid |= np.maximum(np.abs(x - cx), np.abs(z - cz)) < SIZES[n] / 2 - margin
    return hid


def fbm(x, z, f, seed=0.0, octaves=4):
    v = np.array([noise.fractal(Vector((a * f + seed, b * f - seed, seed)), 1.0, 2.0, octaves) for a, b in zip(np.ravel(x), np.ravel(z))])
    return v.reshape(np.shape(x))


def ridge(x, z, f, seed):
    v = np.array([noise.ridged_multi_fractal(Vector((a * f + seed, b * f, seed)), 1.0, 2.0, 5, 1.0, 2.0) for a, b in zip(np.ravel(x), np.ravel(z))])
    return v.reshape(np.shape(x))


def coast(x, z):
    """Positive inland, negative out at sea (the Caribbean, front left)."""
    wob = 1.6 * np.sin(x * 0.23 + 1.0) + 1.0 * np.sin(x * 0.51)
    front = 27.6 + wob + 0.55 * np.maximum(x + 3, 0) ** 1.12 - z
    left = x + 33.5 + 1.2 * np.sin(z * 0.3) + 30 * smooth(12, 2, z)
    return np.minimum(front, left)


def land_height(x, z):
    x, z = np.asarray(x, float), np.asarray(z, float)
    pd = plate_dist(x, z)
    rd = np.minimum.reduce([seg_dist(x, z, r) for r in ROUTES + ROADS])
    free = smooth(0.8, 9, pd) * smooth(0.9, 5, rd)
    back = -(x + z) / math.sqrt(2)
    side = np.abs(z - x) / math.sqrt(2)
    andes = smooth(17, 34, back + 3 * np.sin(side * 0.2)) * smooth(0.8, 10, pd)
    hills = 0.5 + fbm(x, z, 0.09, 3.1)
    h = free * np.maximum(0, hills) * 0.8
    h += andes * (1.5 + 3.6 * np.clip(ridge(x, z, 0.055, 7.7), 0, 2.4)) * (0.65 + 0.35 * smooth(40, 10, side))
    riv = river_dist(x, z)
    w = 1.25 + 0.6 * smooth(-10, 14, z)
    c = coast(x, z)
    sea = smooth(1.2, -9, c)
    h = h * smooth(w, w + 5, riv) * smooth(0, 7, c) - 2.4 * sea
    h -= 0.75 * (1 - smooth(w - 0.7, w + 0.75, riv)) * (1 - sea)  # the river cuts through the beach to the sea
    return np.where(pd <= 0.6, np.minimum(h, 0.0), h)


FIELDS = [(12.6, 13.2, 5.0, 6.6, "cane"), (18.6, 13.2, 5.4, 6.6, "corn"), (12.6, 21.0, 5.0, 7.0, "coffee"), (18.8, 21.0, 5.6, 7.0, "cane"), (25.5, 13.0, 6.0, 6.0, "corn"), (25.8, 6.6, 3.6, 4.6, "coffee")]
FIELD_COL = {"cane": "#8fae4b", "corn": "#c2b052", "coffee": "#5b7a3a"}


def land(res):
    """Terrain and water: grids with vertex colors, finer toward the middle."""
    axis = lambda lo, hi: np.unique(np.concatenate([np.arange(lo, -34, res * 2), np.arange(-34, 30, res), np.arange(30, hi + res, res * 2)]))
    xs, zs = axis(-74, 60), axis(-74, 60)
    X, Z = np.meshgrid(xs, zs, indexing="ij")
    j = np.random.default_rng(4)
    pd = plate_dist(X, Z)
    jit = res * 0.3 * smooth(1, 5, pd)
    X = X + j.uniform(-1, 1, X.shape) * jit
    Z = Z + j.uniform(-1, 1, Z.shape) * jit
    Y = land_height(X, Z)
    nx, nz = X.shape
    i = np.arange(nx * nz).reshape(nx, nz)
    a, b, c, d = i[:-1, :-1].ravel(), i[1:, :-1].ravel(), i[1:, 1:].ravel(), i[:-1, 1:].ravel()
    tris = np.concatenate([np.stack([a, d, c], 1), np.stack([a, c, b], 1)])
    P = np.stack([X.ravel(), Y.ravel(), Z.ravel()], 1)
    # Drop hidden ground under platforms and the far corners the fade hides.
    m = P[tris].mean(1)
    keep = ~under_plate(m[:, 0], m[:, 2], res * 1.6) & (np.hypot(m[:, 0] + 7, m[:, 2] + 7) < 66)
    tris = tris[keep]
    n = np.zeros_like(P)
    fn = np.cross(P[tris][:, 1] - P[tris][:, 0], P[tris][:, 2] - P[tris][:, 0])
    for q in range(3):
        np.add.at(n, tris[:, q], fn)
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
    # Color by height, slope, moisture and use.
    x, y, z = P.T
    big, fine = fbm(x, z, 0.07, 11), fbm(x, z, 0.35, 5, 3)
    mix = lambda c0, c1, t: c0 + (c1 - c0) * np.clip(t, 0, 1)[:, None]
    col = mix(srgb("#7f9d4d")[None], srgb("#5c8240")[None], 0.5 + 0.9 * big)
    col = mix(col, srgb("#a3a657")[None], smooth(0.12, 0.5, fine) * 0.55)
    col = mix(col, srgb("#47693a")[None], smooth(0.8, 3.0, y) * 0.75)
    col = mix(col, srgb("#8d8a5a")[None], smooth(5.0, 7.0, y + fine) * 0.8)
    col = mix(col, srgb("#857f76")[None], smooth(0.86, 0.66, n[:, 1]) * smooth(1.2, 3, y))
    col = mix(col, srgb("#7b766f")[None], smooth(7.4, 8.6, y + fine))
    col = mix(col, srgb("#f3f6f8")[None], smooth(8.8, 9.7, y + 0.8 * fine + 0.6 * (n[:, 1] - 0.7)))
    for fx, fz, fw, fd, kind in FIELDS:
        inside = (np.abs(x - fx) < fw / 2) & (np.abs(z - fz) < fd / 2)
        col[inside] = srgb("#8a6f4c" if kind == "coffee" else FIELD_COL[kind]) * 0.8
    co, riv = coast(x, z), river_dist(x, z)
    col = mix(col, srgb("#e2cf9d")[None], smooth(2.6, 1.0, co) * (pd.ravel() > 0.3))
    col = mix(col, srgb("#a99c78")[None], smooth(2.7, 1.9, riv) * 0.8)
    col *= (1 + 0.22 * fine)[:, None]
    # Water: a sheet over everything below the shore, with its depth in red.
    wet = (Y.ravel()[tris] < WATER_Y + 0.12).any(1)
    wt = tris[wet]
    used, inv = np.unique(wt, return_inverse=True)
    depth = np.clip((WATER_Y - P[used, 1]) / 2.2, 0, 1)
    wp = np.stack([P[used, 0], np.full(len(used), WATER_Y), P[used, 2]], 1)
    foam = np.exp(-seg_dist(P[used, 0], P[used, 2], [(-21.2, -10.2), (-14.8, -10.2)]) / 0.8)  # green: white water; blue: river
    isriv = smooth(-3, 1.5, co[used])
    water = (wp, np.tile([0.0, 1, 0], (len(used), 1)), np.stack([depth, foam, isriv], 1), inv.reshape(-1, 3))
    used, inv = np.unique(tris, return_inverse=True)
    return (P[used], n[used], col[used], inv.reshape(-1, 3)), water


def ribbon(k, pts, w, y, col, mat="matte"):
    pts = [np.array(p, float) for p in pts]
    for a, b in zip(pts, pts[1:]):
        d = (b - a) / np.linalg.norm(b - a)
        s = np.array([-d[1], d[0]]) * w / 2
        n = max(1, int(np.linalg.norm(b - a) / 1.2))
        a2, b2 = a - d * w / 2, b + d * w / 2
        for i in range(n):
            p, q = a2 + (b2 - a2) * i / n, a2 + (b2 - a2) * (i + 1) / n
            k.poly([([(p[0] + s[0], y, p[1] + s[1]), (q[0] + s[0], y, q[1] + s[1]), (q[0] - s[0], y, q[1] - s[1]), (p[0] - s[0], y, p[1] - s[1])], (0, 1, 0))], col, mat)


def scenery(k, rng):
    """Roads, bridges, fields, villages, the middle pylon and boats (ground at y = 0)."""
    for i, r in enumerate(ROADS):
        ribbon(k, r, 1.15, 0.02 + i * 0.001, "#a39c8c")
        ribbon(k, r, 0.9, 0.035 + i * 0.001, ASPHALT)
        for a, b in zip(r, r[1:]):
            a, b = np.array(a, float), np.array(b, float)
            ln = np.linalg.norm(b - a)
            for t in np.arange(0.5, ln, 1.0):
                p = a + (b - a) * t / ln
                along = abs(b[0] - a[0]) > 0.1
                k.box(0.4 if along else 0.05, 0.006, 0.05 if along else 0.4, (p[0], 0.05, p[1]), "#e8dfc4", b=0)
    for i, r in enumerate(ROUTES):  # conduit beds under the energy lines
        ribbon(k, r, 1.75, 0.012 + i * 0.0005, "#5e636b")
    for fx, fz, fw, fd, kind in FIELDS:
        rows = int(fd / (0.5 if not LITE else 0.9))
        for i in range(rows):
            z = fz - fd / 2 + (i + 0.5) * fd / rows
            h = {"cane": 0.42, "corn": 0.3, "coffee": 0.22}[kind]
            if fw * LITE:
                k.box(fw - 0.3, h, 0.4, (fx, 0, z), FIELD_COL[kind], b=0)
            else:
                for q in range(int(fw / 0.62)):
                    c = srgb(FIELD_COL[kind]) * rng.uniform(0.8, 1.15)
                    k.box(0.56, h * rng.uniform(0.8, 1.2), 0.3, (fx - fw / 2 + 0.35 + q * 0.62, 0, z + rng.uniform(-0.04, 0.04)), c, b=0.09)
    walls = ("#efece4", "#ecd9ae", "#dfb294", "#c2d4d8")
    spots = [(6.0, -9.2, 0.0), (7.0, -10.4, 0.3), (5.8, -11.2, 0), (10.0, -9.6, 1.57), (10.1, -11.0, 1.57), (11.4, -10.2, 0.2), (12.6, -8.6, 0), (10.6, -7.4, 0),
             (12.8, -10.8, 0.4), (10.2, -13.4, 1.57), (6.6, -7.6, 0), (11.2, 6.0, 0.1), (12.6, 5.6, 0), (7.6, 9.4, 1.57), (7.7, 11.0, 1.57), (7.5, 14.6, 1.57), (11.4, 9.0, 0),
             (-11.8, 7.0, 1.57), (-12.0, 5.2, 1.4), (-13.8, 7.4, 0.1), (-11.7, 10.6, 1.57), (-9.6, 22.2, 0), (-8.0, 22.4, 0.15), (-10.9, 22.4, -0.1), (-7.2, 18.8, 0), (-9.4, 18.6, 0)]
    for x, z, ry in spots:
        if plate_dist(np.array(x), np.array(z)) > 0.7:
            house(k, x, z, rng.uniform(0.95, 1.25), rng.uniform(0.75, 0.95), rng.uniform(0.5, 0.75), ry, walls[rng.integers(4)], TERRA if rng.random() < 0.8 else "#8e7a63", float(land_height(x, z)))
    for r, step in ((ROADS[8], 2.6), (ROADS[3], 2.6), (ROADS[1], 2.2), (ROADS[4], 2.2), (ROADS[9], 2.6)):
        for a, b in zip(r, r[1:]):
            a, b = np.array(a, float), np.array(b, float)
            ln = np.linalg.norm(b - a)
            for t in np.arange(1.0, ln - 0.4, step):
                p = a + (b - a) * t / ln
                o = 0.72
                x, z = (p[0], p[1] - o) if abs(b[0] - a[0]) > 0.1 else (p[0] - o, p[1])
                if plate_dist(np.array(x), np.array(z)) > 0.3:
                    lamp(k, x, z, 0.9)
    pylon(k, 9.5, 2.0, 2.2, S + 3, -9)
    # Boulders on the slopes and shore, a jetty and boats.
    for _ in range(25 if LITE else 90):
        x, z = rng.uniform(-45, 30, 2)
        y = float(land_height(x, z))
        c = float(coast(x, z))
        if plate_dist(np.array(x), np.array(z)) > 1.2 and (y > 1.2 or 0 < c < 2) and min(float(seg_dist(x, z, r)) for r in ROADS + ROUTES) > 1:
            k.blob(rng.uniform(0.25, 0.7), (x, y, z), ROCK if y > 1 else "#b5a98f", seed=int(rng.integers(999)), s=(1, 0.75, 1))
    k.box(0.5, 0.08, 3.6, (-9.5, 0.1, 28.0), WOOD)
    for z in (26.6, 27.8, 29.0, 29.6):
        for sx in (-0.22, 0.22):
            k.cyl(0.04, 0.04, 0.75, (-9.5 + sx, -0.6, z), "#5d4630", seg=6)
    for x, z, ry, c in ((-8.2, 29.4, 0.3, RED), (-11.4, 30.0, -0.4, "#3f7fa8"), (-17, 31.0, 0.9, YELLOW)):
        m = rot(0, ry, 0)
        k.prism([(-0.28, 0.24), (0.28, 0.24), (0.16, -0.05), (-0.16, -0.05)], -0.6, 0.55, c, "paint", m, (x, WATER_Y, z))
        k.poly([([(0.55, 0.24, 0.28), (0.55, 0.24, -0.28), (1.0, 0.28, 0)], (0, 1, 0)), ([(0.55, 0.24, 0.28), (0.55, -0.05, 0.16), (1.0, 0.28, 0)], (0.3, 0, 1)), ([(0.55, 0.24, -0.28), (0.55, -0.05, -0.16), (1.0, 0.28, 0)], (0.3, 0, -1))], c, "paint", m, (x, WATER_Y, z))
        p = m @ np.array([-0.15, 0, 0])
        k.box(0.42, 0.3, 0.34, (x + p[0], WATER_Y + 0.24, z + p[2]), WHITE, "paint", ry=ry)


def forest(rng):
    """Scatters trees over free land: palms by the coast, pines on slopes, broadleaf below."""
    n, tries = (260, 6000) if LITE else (820, 16000)
    x, z = rng.uniform(-50, 34, (2, tries))
    y, pd, c, rv = land_height(x, z), plate_dist(x, z), coast(x, z), river_dist(x, z)
    rd = np.minimum.reduce([seg_dist(x, z, r) for r in ROUTES + ROADS])
    den = fbm(x, z, 0.12, 21, 3)
    ok = (pd > 0.8) & (rd > 1.25) & (c > 1.3) & (rv > 2.3) & (y < 7.2) & (den + rng.uniform(-0.35, 0.35, tries) + smooth(0.6, 3, y) * 0.35 > 0.02)
    for fx, fz, fw, fd, _ in FIELDS:
        ok &= ~((np.abs(x - fx) < fw / 2 + 0.3) & (np.abs(z - fz) < fd / 2 + 0.3))
    # The hub's plaza stays open so the energy lines read clearly.
    ok &= np.hypot(x, z) > 7.5
    done = []
    for q in np.where(ok)[0]:
        if len(done) >= n:
            break
        if any((x[q] - a) ** 2 + (z[q] - b) ** 2 < 0.55 for a, b in done):
            continue
        done.append((x[q], z[q]))
        kind = "palm" if c[q] < 6 and rng.random() < 0.8 else "pine" if y[q] > 1.6 and rng.random() < 0.85 else "broad"
        TREES.append((kind, x[q], y[q] - 0.05, z[q], rng.uniform(0.75, 1.35)))


def tree_mesh(k, kind):
    """Tree models; `leaf` vertex colors multiply each instance's tint."""
    if kind == "pine":
        k.cyl(0.09, 0.06, 0.5, (0, 0, 0), "#6b4f38", seg=6)
        for i, (r, y, h) in enumerate(((0.62, 0.38, 0.85), (0.5, 0.82, 0.8), (0.36, 1.24, 0.75), (0.2, 1.65, 0.6))):
            if LITE and i == 1:
                continue
            k.lathe([(r * 0.25, y + 0.05), (r, y), (0.0, y + h)], (0, 0, 0), np.full(3, 0.6 + 0.12 * i), "leaf", 9, rot(0, i, 0), crease=10)
    elif kind == "broad":
        k.cyl(0.1, 0.06, 0.6, (0, 0, 0), "#6b4f38", seg=6)
        for i, (x, y, z, r) in enumerate(((0, 1.0, 0, 0.58), (0.3, 0.82, 0.16, 0.4), (-0.28, 0.86, 0.14, 0.4), (0.02, 0.84, -0.32, 0.38))):
            if LITE and i > 1:
                continue
            k.blob(r, (x, y, z), np.full(3, 0.95 if i == 0 else 0.75), "leaf", seed=i, rough=0.1, s=(1, 0.85, 1), sub=1)
    else:
        pts = [(0, 0, 0), (0.05, 0.5, 0), (0.13, 1.0, 0.02), (0.24, 1.45, 0.04)]
        for i, (a, b) in enumerate(zip(pts, pts[1:])):
            k.tube(a, b, 0.065 - i * 0.01, "#9b8264", "matte", 6)
        for i in range(5 if LITE else 8):
            a = i / (5 if LITE else 8) * 2 * math.pi + 0.3
            m = rot(0, a, 0)
            seg = [(0, 0, 0.05), (0.32, 0.14, 0.11), (0.62, 0.03, 0.1), (0.85, -0.25, 0.02)]
            for (r0, y0, w0), (r1, y1, w1) in zip(seg, seg[1:]):
                q = [(r0, y0, -w0), (r1, y1, -w1), (r1, y1, w1), (r0, y0, w0)]
                k.poly([(q, (0, 1, 0)), (q, (0, -1, 0))], np.full(3, 0.75 + 0.25 * (r0 > 0.2)), "leaf", m, (0.24, 1.45, 0.04))


TINT = {"pine": ("#3f6b45", "#4f7a48", "#35604a"), "broad": ("#6f9a3f", "#5a8a3c", "#8aa848", "#4f7f3a"), "palm": ("#7ba24a", "#659446")}


# ---- build ---------------------------------------------------------------------------------

def finish(kit, bvh, offset, limit, ao=True, rays=64):
    """Kit -> {material: indexed mesh} with occlusion multiplied into the colors."""
    out = {}
    for mat, parts in kit.parts.items():
        lit = mat in ("glow", "lamp", "window", "price")
        groups = [[p[:3] for p in parts if p[3] == thin] for thin in (False, True)]
        soups = [[np.concatenate([p[i] for p in g]) for i in range(3)] for g in groups if g]
        if ao and not lit and groups[0]:
            soups[0] = subdivide(*soups[0], limit)
        tri, nor, col = (np.concatenate([q[i] for q in soups]) for i in range(3))
        pos, n, c, t = index_mesh(tri, nor, col)
        n = n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
        if ao and not lit:
            a = bake_ao(pos + [offset[0], 0, offset[1]], n, bvh, rays)
            c = c * (0.28 + 0.72 * a ** 1.25)[:, None]
        out[mat] = (pos, n, c, t)
    return out


def build(lite, path):
    global LITE
    LITE = geo_lite = lite
    TREES.clear()
    kits, soups = {}, []
    makers = {"hub": hub, "hydro": hydro, "thermal": thermal, "solar": solar, "wind": wind, "cogen": cogen, "grid": grid, "city": city}
    for i, (name, make) in enumerate(makers.items()):
        k = Kit(geo_lite)
        make(k, np.random.default_rng(100 + i))
        kits[name] = k
        off = [CENTERS[name][0], 0, CENTERS[name][1]]
        soups += [p[0] + off for parts in k.parts.values() for p in parts]
    sc = Kit(geo_lite, 0.0)
    scenery(sc, np.random.default_rng(77))
    soups += [p[0] for parts in sc.parts.values() for p in parts]
    (tp, tn, tc, tt), water = land(1.7 if lite else 0.85)
    soups.append(tp[tt])
    forest(np.random.default_rng(55))
    # Rough stand-ins for trees, so they darken the ground beneath them.
    for _, x, y, z, s in TREES:
        q = np.array([[-0.45, 0.45, 0], [0.45, 0.45, -0.4], [0.45, 0.45, 0.4]]) * s + [x, y, z]
        soups.append(q[None])
    bvh = bvh_of(soups)

    glb, total = Glb(), 0
    limit, rays = (2.0, 40) if lite else (0.85, 72)
    for name, k in kits.items():
        prims = finish(k, bvh, CENTERS[name], limit, rays=rays)
        total += sum(len(p[3]) for p in prims.values())
        glb.mesh(name, prims)
    prims = finish(sc, bvh, (0, 0), limit, rays=rays)
    a = bake_ao(tp, tn, bvh, rays, 5.0)
    prims["terrain"] = (tp, tn, tc * (0.35 + 0.65 * a ** 1.2)[:, None], tt)
    prims["water"] = water
    total += sum(len(p[3]) for p in prims.values())
    glb.mesh("land", prims)

    blade = Kit(geo_lite, 0.0)
    blade_mesh(blade)
    glb.mesh("rotor", finish(blade, None, (0, 0), 1, ao=False))
    rng = np.random.default_rng(8)
    for kind in ("pine", "broad", "palm"):
        k = Kit(geo_lite, 0.0)
        tree_mesh(k, kind)
        prims = finish(k, None, (0, 0), 1, ao=False)
        for m, (p, n, c, t) in prims.items():  # darker toward the ground
            prims[m] = (p, n, c * np.clip(0.45 + 0.4 * p[:, 1], 0.45, 1)[:, None], t)
        put = [t for t in TREES if t[0] == kind]
        yaw = rng.uniform(0, 2 * math.pi, len(put))
        tint = np.array([srgb(TINT[kind][rng.integers(len(TINT[kind]))]) * rng.uniform(0.8, 1.2) for _ in put])
        inst = ([t[1:4] for t in put], np.stack([0 * yaw, np.sin(yaw / 2), 0 * yaw, np.cos(yaw / 2)], 1), [[t[4]] * 3 for t in put], tint)
        for m, prim in prims.items():
            glb.mesh(f"{kind}_{m}", {m: prim}, inst if m == "leaf" else (*inst[:3], np.ones((len(put), 3))))
        total += sum(len(p[3]) for p in prims.values()) * len(put)
    glb.write(path)
    print(f"{os.path.basename(path)}: {os.path.getsize(path) / 1e6:.2f} MB, {total:,} triangles, {len(TREES)} trees")


if __name__ == "__main__":
    only = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    out = os.path.join(HERE, "..", "public", "models")
    os.makedirs(out, exist_ok=True)
    if "lite" not in only and "full" not in only or "full" in only:
        build(False, os.path.join(out, "world.glb.gz"))
    if "lite" not in only and "full" not in only or "lite" in only:
        build(True, os.path.join(out, "world-lite.glb.gz"))
