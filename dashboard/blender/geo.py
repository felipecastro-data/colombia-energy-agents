"""Geometry kit for build_world.py: shapes with vertex colors, ambient-occlusion baking
and a compact GLB writer. Coordinates are three.js ones (y up, meters-ish world units)."""

import gzip
import json
import math
import struct

import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

TOP = 0.86  # platform surface, as in src/app/world/models.ts


def srgb(hex_color):
    """'#rrggbb' -> linear RGB."""
    v = np.array([int(hex_color[i:i + 2], 16) / 255 for i in (1, 3, 5)])
    return np.where(v <= 0.04045, v / 12.92, ((v + 0.055) / 1.055) ** 2.4)


def rot(rx=0.0, ry=0.0, rz=0.0):
    cx, sx, cy, sy, cz, sz = (f(a) for a in (rx, ry, rz) for f in (math.cos, math.sin))
    x = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]])
    y = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    z = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])
    return x @ y @ z


def align_y(d):
    """Rotation taking +y to direction d."""
    d = np.asarray(d, float) / np.linalg.norm(d)
    ref = np.array([1.0, 0, 0]) if abs(d[0]) < 0.9 else np.array([0, 0, 1.0])
    s = np.cross(ref, d)
    s /= np.linalg.norm(s)
    return np.stack([np.cross(d, s), d, s], axis=1)


class Kit:
    """Triangle soup per material: positions, normals and linear vertex colors."""

    def __init__(self, lite=False, y0=TOP):
        self.lite, self.y0 = lite, y0
        self.parts = {}

    def add(self, mat, pos, nor, tris, col, r=None, t=(0, 0, 0), s=1.0, thin=False):
        """`thin` parts are too slim to show a shading gradient, so they are not subdivided."""
        pos, nor, tris = np.asarray(pos, float), np.asarray(nor, float), np.asarray(tris, int)
        s = np.broadcast_to(np.asarray(s, float), 3)
        pos, nor = pos * s, nor / s
        if r is not None:
            pos, nor = pos @ r.T, nor @ r.T
        nor = nor / np.maximum(np.linalg.norm(nor, axis=1, keepdims=True), 1e-9)
        pos = pos + np.asarray(t, float) + [0, self.y0, 0]
        c = srgb(col) if isinstance(col, str) else np.asarray(col, float)
        c = np.broadcast_to(c, (len(pos), 3))
        # Wind every triangle to agree with its normals.
        p, n = pos[tris], nor[tris].sum(1)
        flip = np.einsum("ij,ij->i", np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]), n) < 0
        tris = tris.copy()
        tris[flip] = tris[flip][:, ::-1]
        self.parts.setdefault(mat, []).append((pos[tris], nor[tris], c[tris], thin))

    # ---- shapes (p is the center of the shape's base) ----

    def box(self, w, h, d, p, col, mat="matte", ry=0.0, b=0.035, r=None):
        """Box with softly rounded edges (a chamfer shaded as a curve)."""
        half = np.array([w, h, d]) / 2
        b = 0 if self.lite or min(w, h, d) < 0.14 else min(b, min(w, h, d) * 0.3)
        pos, nor, idx = [], [], {}
        for sx in (-1, 1):
            for sy in (-1, 1):
                for sz in (-1, 1):
                    sg = np.array([sx, sy, sz])
                    for ax in range(3):
                        q = sg * (half - b)
                        q[ax] = sg[ax] * half[ax]
                        n = np.zeros(3)
                        n[ax] = sg[ax]
                        idx[(sx, sy, sz, ax)] = len(pos)
                        pos.append(q)
                        nor.append(n)
        tris = []
        quad = lambda a, c, e, f: tris.extend([(a, c, e), (a, e, f)])
        for ax in range(3):
            u, v = (ax + 1) % 3, (ax + 2) % 3
            for sg in (-1, 1):
                if ax == 1 and sg < 0:
                    continue  # bases are never seen
                k = []
                for su, sv in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                    c = [0, 0, 0]
                    c[ax], c[u], c[v] = sg, su, sv
                    k.append(idx[(*c, ax)])
                quad(*k)
            if b:
                for su in (-1, 1):
                    for sv in (-1, 1):
                        c0, c1 = [0, 0, 0], [0, 0, 0]
                        c0[ax], c1[ax] = -1, 1
                        c0[u] = c1[u] = su
                        c0[v] = c1[v] = sv
                        quad(idx[(*c0, u)], idx[(*c1, u)], idx[(*c1, v)], idx[(*c0, v)])
        if b:
            for sx in (-1, 1):
                for sy in (-1, 1):
                    for sz in (-1, 1):
                        tris.append(tuple(idx[(sx, sy, sz, a)] for a in range(3)))
        m = r if r is not None else rot(0, ry, 0)
        t = np.array(p, float) + ([0, h / 2, 0] if r is None else m @ [0, h / 2, 0])
        self.add(mat, pos, nor, tris, col, m, t, thin=sum(q < 0.13 for q in (w, h, d)) > 1)

    def lathe(self, prof, p, col, mat="matte", seg=24, r=None, cap=True, s=1.0, crease=35, thin=False):
        """Revolve [(radius, y), ...] (bottom to top) around y."""
        seg = max(6, int(seg * 0.6)) if self.lite else seg
        a = np.linspace(0, 2 * math.pi, seg + 1)
        ca, sa = np.cos(a), np.sin(a)
        prof = [np.array(q, float) for q in prof]
        nseg = []
        for q0, q1 in zip(prof, prof[1:]):
            dr, dy = q1 - q0
            n = np.array([dy, -dr])
            nseg.append(n / max(np.linalg.norm(n), 1e-9))
        pos, nor, tris = [], [], []
        smooth = lambda i, j: 0 <= j < len(nseg) and nseg[i] @ nseg[j] > math.cos(math.radians(crease))
        for i, (q0, q1) in enumerate(zip(prof, prof[1:])):
            n0 = nseg[i] + (nseg[i - 1] if smooth(i, i - 1) else 0)
            n1 = nseg[i] + (nseg[i + 1] if smooth(i, i + 1) else 0)
            base = len(pos)
            for q, n in ((q0, n0), (q1, n1)):
                for c, z in zip(ca, sa):
                    pos.append((q[0] * c, q[1], q[0] * z))
                    nor.append((n[0] * c, n[1], n[0] * z))
            for k in range(seg):
                u, v = base + k, base + seg + 1 + k
                tris += [(u, u + 1, v + 1), (u, v + 1, v)]
        if cap and prof[-1][0] > 1e-4:
            base = len(pos)
            pos.append((0, prof[-1][1], 0))
            nor.append((0, 1, 0))
            for c, z in zip(ca, sa):
                pos.append((prof[-1][0] * c, prof[-1][1], prof[-1][0] * z))
                nor.append((0, 1, 0))
            tris += [(base, base + 1 + k, base + 2 + k) for k in range(seg)]
        self.add(mat, pos, nor, tris, col, r, p, s, thin)

    def cyl(self, r0, r1, h, p, col, mat="matte", seg=24, r=None):
        """Cylinder from radius r0 (base) to r1 (top), with a small rounded rim."""
        b = 0 if self.lite or min(r1, h) < 0.12 else min(0.04, r1 * 0.2)
        prof = [(r0, 0), (r1, h)] if not b else [(r0, 0), (r1, h - b), (r1 - b * 0.3, h - b * 0.3), (r1 - b, h)]
        self.lathe(prof, p, col, mat, seg, r, crease=50, thin=max(r0, r1) < 0.12)

    def tube(self, a, b, rad, col, mat="metal", seg=8):
        a, b = np.array(a, float), np.array(b, float)
        self.lathe([(rad, 0), (rad, np.linalg.norm(b - a))], a, col, mat, seg, align_y(b - a), cap=False, thin=rad < 0.12)

    def strut(self, a, b, rad, col, mat="metal"):
        """Thin three-sided bar, for lattice towers."""
        a, b = np.array(a, float), np.array(b, float)
        m = align_y(b - a)
        ln = np.linalg.norm(b - a)
        pos, nor, tris = [], [], []
        for k in range(3):
            t0, t1 = k * 2.0944, (k + 1) * 2.0944
            n = (math.cos((t0 + t1) / 2), 0, math.sin((t0 + t1) / 2))
            i = len(pos)
            for t, y in ((t0, 0), (t1, 0), (t1, ln), (t0, ln)):
                pos.append((math.cos(t) * rad, y, math.sin(t) * rad))
                nor.append(n)
            tris += [(i, i + 1, i + 2), (i, i + 2, i + 3)]
        self.add(mat, pos, nor, tris, col, m, a, thin=True)

    def torus(self, R, rad, p, col, mat="matte", seg=48, tube=6, r=None, arc=2 * math.pi):
        seg = max(10, seg // 2) if self.lite else seg
        pos, nor, tris = [], [], []
        for i in range(seg + 1):
            a = i / seg * arc
            for j in range(tube + 1):
                t = j / tube * 2 * math.pi
                n = np.array([math.cos(t) * math.cos(a), math.sin(t), math.cos(t) * math.sin(a)])
                pos.append(np.array([R * math.cos(a), 0, R * math.sin(a)]) + rad * n)
                nor.append(n)
                if i < seg and j < tube:
                    q = i * (tube + 1) + j
                    tris += [(q, q + 1, q + tube + 2), (q, q + tube + 2, q + tube + 1)]
        self.add(mat, pos, nor, tris, col, r, p)

    def dome(self, rad, p, col, mat="matte", seg=20, squash=1.0):
        prof = [(rad * math.cos(t), rad * squash * math.sin(t)) for t in np.linspace(0, math.pi / 2, 6)]
        prof[-1] = (0, prof[-1][1])
        self.lathe(prof, p, col, mat, seg, crease=60)

    def poly(self, faces, col, mat="matte", r=None, p=(0, 0, 0)):
        """Flat polygons (convex, any winding); `faces` is [(points, outward hint), ...]."""
        for pts, hint in faces:
            pts = np.array(pts, float)
            n = np.cross(pts[1] - pts[0], pts[2] - pts[0])
            n /= max(np.linalg.norm(n), 1e-9)
            if n @ np.array(hint, float) < 0:
                n = -n
            self.add(mat, pts, np.tile(n, (len(pts), 1)), [(0, i, i + 1) for i in range(1, len(pts) - 1)], col, r, p)

    def prism(self, prof, x0, x1, col, mat="matte", r=None, p=(0, 0, 0)):
        """Extrude a convex (z, y) outline along x."""
        prof = [np.array(q, float) for q in prof]
        mid = sum(prof) / len(prof)
        faces = [([(x, y, z) for z, y in prof], (s, 0, 0)) for x, s in ((x0, -1), (x1, 1))]
        for q0, q1 in zip(prof, prof[1:] + prof[:1]):
            e = q1 - q0
            n = np.array([e[1], -e[0]])
            if n @ ((q0 + q1) / 2 - mid) < 0:
                n = -n
            faces.append(([(x0, q0[1], q0[0]), (x1, q0[1], q0[0]), (x1, q1[1], q1[0]), (x0, q1[1], q1[0])], (0, n[1], n[0])))
        self.poly(faces, col, mat, r, p)

    def blob(self, rad, p, col, mat="matte", seed=0, rough=0.18, s=(1, 1, 1), sub=1):
        """Faceted boulder or shrub."""
        import bmesh
        bm = bmesh.new()
        bmesh.ops.create_icosphere(bm, subdivisions=1 if self.lite else sub, radius=rad)
        rng = np.random.default_rng(seed)
        v = np.array([q.co[:] for q in bm.verts]) * (1 + rng.uniform(-rough, rough, (len(bm.verts), 1))) * np.array(s)
        self.poly([(v[[q.index for q in f.verts]], v[[q.index for q in f.verts]].mean(0)) for f in bm.faces], col, mat, rot(0, seed, 0), p)
        bm.free()

    def windows(self, w, h, d, p, rows, cols_x, cols_z, rng, lit=0.5, size=(0.6, 0.55), y0=0.0, warm=0.7):
        """Window panes on the +z and +x walls of a box at p (the walls the camera sees)."""
        x, y, z = p
        for side, span, cols in (("z", w, cols_x), ("x", d, cols_z)):
            if not cols:
                continue
            cw, rh = span / cols, (h - y0) / rows
            pw, ph = cw * size[0] / 2, rh * size[1] / 2
            for i in range(rows):
                for j in range(cols):
                    u, v = -span / 2 + (j + 0.5) * cw, y + y0 + (i + 0.5) * rh
                    on = rng.random() < lit
                    c = srgb("#ffc77a" if rng.random() < warm else "#bfe3ff") * rng.uniform(0.45, 1.0) if on else np.full(3, 0.012)
                    if side == "z":
                        q, n = [(x + u + a, v + b, z + d / 2 + 0.012) for a, b in ((-pw, -ph), (pw, -ph), (pw, ph), (-pw, ph))], (0, 0, 1)
                    else:
                        q, n = [(x + w / 2 + 0.012, v + b, z - u + a) for a, b in ((-pw, -ph), (pw, -ph), (pw, ph), (-pw, ph))], (1, 0, 0)
                    self.poly([(q, n)], c, "window")


# ---- baking and export ---------------------------------------------------------------------

def subdivide(tri, nor, col, limit):
    """Split edges longer than `limit` so baked shading has vertices to live on."""
    while True:
        e = np.linalg.norm(tri - np.roll(tri, -1, axis=1), axis=2)
        k = e.argmax(1)
        big = e[np.arange(len(e)), k] > limit
        if not big.any():
            return tri, nor, col
        out = []
        for a in (tri, nor, col):
            i, kk = np.where(big)[0], k[big]
            p0, p1, p2 = a[i, kk], a[i, (kk + 1) % 3], a[i, (kk + 2) % 3]
            m = (p0 + p1) / 2
            out.append(np.concatenate([a[~big], np.stack([p0, m, p2], 1), np.stack([m, p1, p2], 1)]))
        tri, nor, col = out


def bvh_of(soups):
    tri = np.concatenate([s.reshape(-1, 3) for s in soups])
    n = len(tri) // 3
    return BVHTree.FromPolygons(tri.tolist(), np.arange(n * 3).reshape(n, 3).tolist())


def sphere_dirs(n):
    i = np.arange(n) + 0.5
    phi, th = np.arccos(1 - 2 * i / n), math.pi * (1 + 5 ** 0.5) * i
    return np.stack([np.cos(th) * np.sin(phi), np.cos(phi), np.sin(th) * np.sin(phi)], 1)


def bake_ao(pos, nor, bvh, rays=64, dist=4.0):
    """0 (enclosed) .. 1 (open) per vertex, by casting rays over its hemisphere."""
    dirs = sphere_dirs(rays)
    out = np.empty(len(pos))
    cast = bvh.ray_cast
    for i, (p, n) in enumerate(zip(pos, nor)):
        c = dirs @ n
        o = Vector(p + n * 0.03)
        occ = tot = 0.0
        for d, w in zip(dirs[c > 0.05], c[c > 0.05]):
            tot += w
            hit = cast(o, Vector(d), dist)[3]
            if hit is not None:
                occ += w * (1 - hit / dist)
        out[i] = 1 - occ / tot
    return out


def index_mesh(tri, nor, col):
    """Merge equal corners. Returns pos, nor, col, triangles."""
    flat = np.concatenate([tri.reshape(-1, 3), nor.reshape(-1, 3), col.reshape(-1, 3)], 1)
    key = np.round(np.concatenate([flat[:, :3] * 500, flat[:, 3:6] * 60, flat[:, 6:] * 400], 1))
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    t = inv.reshape(-1, 3)
    t = t[(t[:, 0] != t[:, 1]) & (t[:, 1] != t[:, 2]) & (t[:, 0] != t[:, 2])]
    v = flat[first]
    return v[:, :3], v[:, 3:6], v[:, 6:], t


class Glb:
    """Writes quantized meshes (KHR_mesh_quantization) and instances (EXT_mesh_gpu_instancing)."""

    def __init__(self):
        self.bin = bytearray()
        self.j = {
            "asset": {"version": "2.0", "generator": "dashboard/blender/build_world.py"},
            "extensionsUsed": ["KHR_mesh_quantization", "EXT_mesh_gpu_instancing"],
            "extensionsRequired": ["KHR_mesh_quantization", "EXT_mesh_gpu_instancing"],
            "scene": 0, "scenes": [{"nodes": []}], "nodes": [], "meshes": [], "materials": [],
            "accessors": [], "bufferViews": [], "buffers": [],
        }
        self.mats = {}

    def _acc(self, arr, ctype, kind, norm=False, target=None, stride=None, bounds=False):
        off = len(self.bin)
        self.bin += arr.tobytes()
        self.bin += b"\0" * (-len(self.bin) % 4)
        view = {"buffer": 0, "byteOffset": off, "byteLength": arr.nbytes}
        if target:
            view["target"] = target
        if stride:
            view["byteStride"] = stride
        self.j["bufferViews"].append(view)
        n = {"SCALAR": 1, "VEC3": 3, "VEC4": 4}[kind]
        acc = {"bufferView": len(self.j["bufferViews"]) - 1, "componentType": ctype, "count": arr.size // arr.shape[-1] if kind != "SCALAR" else arr.size, "type": kind}
        if norm:
            acc["normalized"] = True
        if bounds:
            acc["min"], acc["max"] = (f(0)[:n].tolist() for f in (arr.min, arr.max))
        self.j["accessors"].append(acc)
        return len(self.j["accessors"]) - 1

    def _mat(self, name):
        if name not in self.mats:
            self.mats[name] = len(self.j["materials"])
            self.j["materials"].append({"name": name})
        return self.mats[name]

    def mesh(self, name, prims, instances=None):
        """prims: {material: (pos, nor, col, tris)}; instances: (T, quaternion, S, color)."""
        every = np.concatenate([p[0] for p in prims.values()])
        lo, hi = every.min(0), every.max(0)
        c, s = (lo + hi) / 2, max((hi - lo).max() / 2, 1e-6)
        out = []
        for mat, (pos, nor, col, tris) in prims.items():
            q = np.zeros((len(pos), 4), "<i2")
            q[:, :3] = np.round((pos - c) / s * 32767)
            n8 = np.zeros((len(pos), 4), "i1")
            n8[:, :3] = np.round(nor * 127)
            c16 = np.full((len(pos), 4), 65535, "<u2")
            c16[:, :3] = np.round(np.clip(col, 0, 1) * 65535)
            small = len(pos) < 65536
            out.append({
                "attributes": {
                    "POSITION": self._acc(q, 5122, "VEC3", True, 34962, 8, True),
                    "NORMAL": self._acc(n8, 5120, "VEC3", True, 34962, 4),
                    "COLOR_0": self._acc(c16, 5123, "VEC4", True, 34962, 8),
                },
                "indices": self._acc(tris.astype("<u2" if small else "<u4").reshape(-1), 5123 if small else 5125, "SCALAR", target=34963),
                "material": self._mat(mat),
            })
        self.j["meshes"].append({"name": name, "primitives": out})
        node = {"name": name, "mesh": len(self.j["meshes"]) - 1, "translation": c.tolist(), "scale": [s] * 3}
        if instances:
            # Instance transforms apply before the node's, so fold the quantization into them.
            t, r, sc, color = (np.asarray(a, "<f4") for a in instances)
            rc = np.array([rot(0, 2 * math.atan2(q[1], q[3]), 0) @ (c * k) for q, k in zip(r, sc)])
            node = {"name": name, "mesh": node["mesh"], "extensions": {"EXT_mesh_gpu_instancing": {"attributes": {
                "TRANSLATION": self._acc((t + rc).astype("<f4"), 5126, "VEC3", bounds=True),
                "ROTATION": self._acc(r, 5126, "VEC4"),
                "SCALE": self._acc((sc * s).astype("<f4"), 5126, "VEC3"),
                "_COLOR_0": self._acc(color, 5126, "VEC3"),
            }}}}
        self.j["nodes"].append(node)
        self.j["scenes"][0]["nodes"].append(len(self.j["nodes"]) - 1)

    def write(self, path):
        self.j["buffers"] = [{"byteLength": len(self.bin)}]
        js = json.dumps(self.j, separators=(",", ":")).encode()
        js += b" " * (-len(js) % 4)
        # Gzipped here and unpacked by the page: hosts don't compress .glb files.
        with open(path, "wb") as raw, gzip.GzipFile("", "wb", 9, raw, 0) as f:
            f.write(struct.pack("<III", 0x46546C67, 2, 28 + len(js) + len(self.bin)))
            f.write(struct.pack("<II", len(js), 0x4E4F534A) + js)
            f.write(struct.pack("<II", len(self.bin), 0x004E4942) + self.bin)
