"""Beaver Brook -- procedural Blender asset build.

Low-poly (PS1 / N64 flavoured) models, flat shaded, vertex-coloured with a
lighter top, a darker bottom and a gradient in between. Everything is built
from Python inside Blender so the .blend and the exported GLB can be rebuilt
from source at any time.

Run inside Blender (for example through the Blender MCP server):

    exec(open(r'D:/.../tools/blender_build.py', encoding='utf-8').read())

Outputs:
    assets/blender/beaver_brook.blend   source scene (one object per asset)
    assets/models/beaver_brook.glb      all assets, vertex colours, no textures

Blender axes used while modelling: X right, Y forward (up-screen in the game),
Z up.  glTF export converts that to Y-up / -Z-forward, which is exactly what
the PlayCanvas game consumes.  Colours written to the mesh are the sRGB
palette values; tools/build-models.mjs turns them into linear floats at
runtime.
"""
import bpy
import math
import os
from mathutils import Vector, Euler

ROOT = r'D:/GIT/minit-beaver-brook'
BLEND_DIR = os.path.join(ROOT, 'assets', 'blender')
MODEL_DIR = os.path.join(ROOT, 'assets', 'models')
os.makedirs(BLEND_DIR, exist_ok=True)
os.makedirs(MODEL_DIR, exist_ok=True)


# ===========================================================================
# colour helpers (all in sRGB 0..1)
# ===========================================================================
def hexc(h):
    h = h.lstrip('#')
    return tuple(int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4))


def clamp01(x):
    return 0.0 if x < 0.0 else 1.0 if x > 1.0 else x


def mixc(a, b, t):
    t = clamp01(t)
    return tuple(a[i] + (b[i] - a[i]) * t for i in range(3))


def grad3(dark, mid, light, t):
    t = clamp01(t)
    if t < 0.5:
        return mixc(dark, mid, t * 2.0)
    return mixc(mid, light, (t - 0.5) * 2.0)


def pal(*hexes):
    return tuple(hexc(h) for h in hexes)


def hash01(*args):
    x = 0.0
    for i, a in enumerate(args):
        x += (float(a) + 1.2345) * (12.9898 + 78.233 * i)
    return (math.sin(x) * 43758.5453) % 1.0


def shade(p, t, seed=0.0, jitter=0.035):
    c = grad3(p[0], p[1], p[2], t)
    j = 1.0 + (hash01(seed, 3.7) - 0.5) * 2.0 * jitter
    return tuple(clamp01(v * j) for v in c)


def zgrad(p, z0, z1, jitter=0.035, salt=0.0, gamma=1.0):
    """Colour function: dark at z0, mid half-way, light at z1."""
    def fn(v, fc, fi, ci):
        t = clamp01((v.z - z0) / (z1 - z0)) if z1 != z0 else 0.5
        return shade(p, t ** gamma, fi + salt, jitter)
    return fn


def flat(p, jitter=0.0):
    def fn(v, fc, fi, ci):
        j = 1.0 + (hash01(fi, 1.3) - 0.5) * 2.0 * jitter
        return tuple(clamp01(x * j) for x in p)
    return fn


# ===========================================================================
# geometry primitives (return (verts, faces), faces CCW outward)
# ===========================================================================
def face_normal(pts):
    n = Vector((0.0, 0.0, 0.0))
    for i, a in enumerate(pts):
        b = pts[(i + 1) % len(pts)]
        n.x += (a.y - b.y) * (a.z + b.z)
        n.y += (a.z - b.z) * (a.x + b.x)
        n.z += (a.x - b.x) * (a.y + b.y)
    if n.length < 1e-9:
        return Vector((0.0, 0.0, 1.0))
    return n.normalized()


def orient_outward(verts, faces, center):
    c = Vector(center)
    out = []
    for f in faces:
        pts = [Vector(verts[i]) for i in f]
        fc = sum(pts, Vector()) / len(pts)
        if face_normal(pts).dot(fc - c) < 0.0:
            f = tuple(reversed(f))
        out.append(tuple(f))
    return out


def prim_ellipsoid(rx, ry, rz, seg=8, rings=6, hemisphere=False):
    verts = [(0.0, 0.0, rz)]
    if hemisphere:
        # theta 0..pi/2, last ring sits on z = 0
        for k in range(1, rings + 1):
            th = (k / rings) * (math.pi / 2.0)
            rr = math.sin(th)
            z = rz * math.cos(th)
            for j in range(seg):
                ph = 2.0 * math.pi * j / seg
                verts.append((rx * rr * math.cos(ph), ry * rr * math.sin(ph), z))
        last_ring = rings
        bottom = None
    else:
        for k in range(1, rings):
            th = (k / rings) * math.pi
            rr = math.sin(th)
            z = rz * math.cos(th)
            for j in range(seg):
                ph = 2.0 * math.pi * j / seg
                verts.append((rx * rr * math.cos(ph), ry * rr * math.sin(ph), z))
        bottom = len(verts)
        verts.append((0.0, 0.0, -rz))
        last_ring = rings - 1

    def ridx(k, j):
        return 1 + (k - 1) * seg + (j % seg)

    faces = []
    for j in range(seg):
        faces.append((0, ridx(1, j), ridx(1, j + 1)))
    for k in range(1, last_ring):
        for j in range(seg):
            faces.append((ridx(k, j), ridx(k, j + 1), ridx(k + 1, j + 1), ridx(k + 1, j)))
    if not hemisphere:
        for j in range(seg):
            faces.append((bottom, ridx(last_ring, j + 1), ridx(last_ring, j)))
    return verts, orient_outward(verts, faces, (0.0, 0.0, 0.0))


_ICO_CACHE = {}


def prim_ico(subdiv=1, radius=1.0, jitter=0.0, seed=0.0):
    if subdiv not in _ICO_CACHE:
        t = (1.0 + math.sqrt(5.0)) / 2.0
        vs = [(-1, t, 0), (1, t, 0), (-1, -t, 0), (1, -t, 0), (0, -1, t), (0, 1, t),
              (0, -1, -t), (0, 1, -t), (t, 0, -1), (t, 0, 1), (-t, 0, -1), (-t, 0, 1)]
        vs = [Vector(v).normalized() for v in vs]
        fs = [(0, 11, 5), (0, 5, 1), (0, 1, 7), (0, 7, 10), (0, 10, 11), (1, 5, 9), (5, 11, 4),
              (11, 10, 2), (10, 7, 6), (7, 1, 8), (3, 9, 4), (3, 4, 2), (3, 2, 6), (3, 6, 8),
              (3, 8, 9), (4, 9, 5), (2, 4, 11), (6, 2, 10), (8, 6, 7), (9, 8, 1)]
        for _ in range(subdiv):
            cache = {}
            nf = []

            def mid(a, b):
                key = (a, b) if a < b else (b, a)
                if key not in cache:
                    m = (vs[a] + vs[b]) * 0.5
                    m.normalize()
                    vs.append(m)
                    cache[key] = len(vs) - 1
                return cache[key]

            for a, b, c in fs:
                ab, bc, ca = mid(a, b), mid(b, c), mid(c, a)
                nf += [(a, ab, ca), (b, bc, ab), (c, ca, bc), (ab, bc, ca)]
            fs = nf
        _ICO_CACHE[subdiv] = (vs, fs)

    base_vs, base_fs = _ICO_CACHE[subdiv]
    out = []
    for i, v in enumerate(base_vs):
        k = 1.0 + (hash01(i, seed, 5.1) - 0.5) * 2.0 * jitter
        out.append(tuple(v * radius * k))
    return out, orient_outward(out, list(base_fs), (0.0, 0.0, 0.0))


def prim_cylinder(r_bot, r_top, h, sides=8, z0=0.0, caps=True, phase=0.0, ref=None):
    apex = r_top < 1e-6
    verts = []
    for j in range(sides):
        a = 2.0 * math.pi * j / sides + phase
        verts.append((r_bot * math.cos(a), r_bot * math.sin(a), z0))
    for j in range(sides):
        a = 2.0 * math.pi * j / sides + phase
        verts.append(((0.0 if apex else r_top) * math.cos(a), (0.0 if apex else r_top) * math.sin(a), z0 + h))
    cb = len(verts)
    verts.append((0.0, 0.0, z0))
    ct = len(verts)
    if not apex:
        verts.append((0.0, 0.0, z0 + h))
    faces = []
    for j in range(sides):
        j2 = (j + 1) % sides
        if apex:
            faces.append((j, j2, sides + j))
        else:
            faces.append((j, j2, sides + j2, sides + j))
    if caps:
        for j in range(sides):
            j2 = (j + 1) % sides
            faces.append((cb, j2, j))
            if not apex:
                faces.append((ct, sides + j, sides + j2))
    return verts, orient_outward(verts, faces, ref if ref else (0.0, 0.0, z0 + h * 0.5))


def prim_tube(p0, p1, r0, r1, sides=5, caps=True, phase=0.0):
    p0 = Vector(p0)
    p1 = Vector(p1)
    d = p1 - p0
    length = d.length
    verts, faces = prim_cylinder(r0, r1, length, sides=sides, z0=0.0, caps=caps, phase=phase,
                                 ref=(0.0, 0.0, length * 0.5))
    q = Vector((0.0, 0.0, 1.0)).rotation_difference(d.normalized())
    out = [tuple((q @ Vector(v)) + p0) for v in verts]
    return out, faces


def prim_box(sx, sy, sz, center=(0.0, 0.0, 0.0)):
    hx, hy, hz = sx * 0.5, sy * 0.5, sz * 0.5
    v = [(-hx, -hy, -hz), (hx, -hy, -hz), (hx, hy, -hz), (-hx, hy, -hz),
         (-hx, -hy, hz), (hx, -hy, hz), (hx, hy, hz), (-hx, hy, hz)]
    f = [(0, 1, 2, 3), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    f = orient_outward(v, f, (0.0, 0.0, 0.0))
    cx, cy, cz = center
    return [(x + cx, y + cy, z + cz) for x, y, z in v], f


def xform(verts, loc=(0, 0, 0), rot=(0, 0, 0), scale=(1, 1, 1)):
    e = Euler([math.radians(a) for a in rot], 'XYZ')
    out = []
    for v in verts:
        p = Vector((v[0] * scale[0], v[1] * scale[1], v[2] * scale[2]))
        p.rotate(e)
        out.append((p.x + loc[0], p.y + loc[1], p.z + loc[2]))
    return out


# ===========================================================================
# model accumulator
# ===========================================================================
class Model:
    def __init__(self, name):
        self.name = name
        self.verts = []
        self.faces = []
        self.cols = []

    def add(self, prim, color, loc=(0, 0, 0), rot=(0, 0, 0), scale=(1, 1, 1)):
        verts = xform(prim[0], loc, rot, scale)
        faces = prim[1]
        base = len(self.verts)
        self.verts += verts
        for f in faces:
            pts = [Vector(verts[i]) for i in f]
            fc = sum(pts, Vector()) / len(pts)
            fi = len(self.faces)
            self.faces.append(tuple(base + i for i in f))
            if callable(color):
                self.cols.append([tuple(clamp01(c) for c in color(Vector(verts[i]), fc, fi, ci))
                                  for ci, i in enumerate(f)])
            else:
                self.cols.append([tuple(color)] * len(f))

    def face(self, pts, colors, want_dir=None):
        pts = [Vector(p) for p in pts]
        cols = list(colors)
        if want_dir is not None:
            if face_normal(pts).dot(Vector(want_dir)) < 0.0:
                pts.reverse()
                cols.reverse()
        base = len(self.verts)
        self.verts += [tuple(p) for p in pts]
        self.faces.append(tuple(range(base, base + len(pts))))
        self.cols.append([tuple(clamp01(c) for c in col) for col in cols])


def ellipsoid(m, pal_, center, radii, seg=8, rings=6, dark=None, mid=None, light=None, jitter=0.035, salt=0.0):
    p = pal_ if dark is None else (hexc(dark), hexc(mid), hexc(light))
    rx, ry, rz = radii
    z0 = center[2] - rz
    z1 = center[2] + rz
    m.add(prim_ellipsoid(rx, ry, rz, seg, rings), zgrad(p, z0, z1, jitter, salt), loc=center)


def ico_blob(m, pal_, center, scale, subdiv=0, jitter=0.0, seed=0.0, zrange=None, face_jitter=0.04, salt=0.0):
    prim = prim_ico(subdiv, 1.0, jitter, seed)
    verts = xform(prim[0], loc=center, scale=scale)
    faces = prim[1]
    cz = center[2]
    z0, z1 = zrange if zrange else (cz - scale[2], cz + scale[2])
    base = len(m.verts)
    m.verts += verts
    for f in faces:
        pts = [Vector(verts[i]) for i in f]
        fc = sum(pts, Vector()) / len(pts)
        fi = len(m.faces)
        m.faces.append(tuple(base + i for i in f))
        m.cols.append([shade(pal_, clamp01((Vector(verts[i]).z - z0) / (z1 - z0)), fi + salt, face_jitter)
                       for i in f])


# ===========================================================================
# BEAVER
# ===========================================================================
FUR = pal('#482b17', '#7d4e2a', '#b17a48')
FUR_DARK = pal('#3b2313', '#64401f', '#8d6038')
TAN = pal('#9a6c44', '#ca9c6d', '#e8c294')
TAIL = pal('#33200f', '#55371f', '#7d5536')
TEETH = pal('#d6c7a2', '#f1e7cd', '#fffaf0')
NOSE = pal('#1c120c', '#35241a', '#523b2c')


def build_beaver():
    m = Model('beaver')
    # chubby body + lighter belly (the underside shows a little from the front)
    ellipsoid(m, FUR, (0.0, 0.0, 0.47), (0.42, 0.38, 0.42), 8, 6, salt=1.0)
    ellipsoid(m, TAN, (0.0, 0.28, 0.44), (0.27, 0.16, 0.29), 8, 4, salt=19.0)
    # big round head
    ellipsoid(m, FUR, (0.0, 0.05, 1.00), (0.39, 0.35, 0.31), 8, 6, salt=2.0)
    # cheeks
    for s in (-1.0, 1.0):
        ellipsoid(m, TAN, (s * 0.19, 0.25, 0.91), (0.17, 0.15, 0.12), 6, 4, salt=3.0 + s)
    # snout + nose
    ellipsoid(m, TAN, (0.0, 0.37, 0.94), (0.185, 0.16, 0.12), 8, 4, salt=5.0)
    ico_blob(m, NOSE, (0.0, 0.51, 1.025), (0.085, 0.062, 0.058), 0, 0.05, 2.0, salt=6.0)
    # buck teeth
    for s in (-1.0, 1.0):
        m.add(prim_box(0.062, 0.05, 0.14), zgrad(TEETH, 0.75, 0.895, 0.03, 7.0 + s),
              loc=(s * 0.052, 0.488, 0.825))
    # eyes (+ a little highlight each)
    for s in (-1.0, 1.0):
        ico_blob(m, pal('#0f0b09', '#1c1410', '#33261f'), (s * 0.205, 0.325, 1.085),
                 (0.052, 0.05, 0.058), 0, 0.0, 3.0 + s, face_jitter=0.0)
        ico_blob(m, pal('#dfe8ee', '#f6fbff', '#ffffff'), (s * 0.225, 0.362, 1.105),
                 (0.017, 0.015, 0.017), 0, 0.0, 4.0 + s, face_jitter=0.0)
    # round ears poke out from under the hat on both sides
    for s in (-1.0, 1.0):
        ellipsoid(m, FUR_DARK, (s * 0.345, 0.03, 1.15), (0.088, 0.066, 0.098), 6, 4, salt=8.0 + s)
        ellipsoid(m, TAN, (s * 0.362, 0.092, 1.155), (0.05, 0.034, 0.06), 6, 3, salt=9.0 + s)
        # inner ear on the camera-facing (-Y) side too, so it reads from behind
        ellipsoid(m, TAN, (s * 0.358, -0.036, 1.155), (0.048, 0.022, 0.058), 6, 3, salt=91.0 + s)
    # arms + paws
    for s in (-1.0, 1.0):
        ellipsoid(m, FUR, (s * 0.39, 0.10, 0.57), (0.11, 0.135, 0.22), 6, 4, salt=10.0 + s)
        ellipsoid(m, TAN, (s * 0.40, 0.21, 0.415), (0.105, 0.13, 0.09), 6, 4, salt=11.0 + s)
    # webbed feet splayed slightly outwards
    for s in (-1.0, 1.0):
        m.add(prim_ellipsoid(0.15, 0.24, 0.07, seg=6, rings=4),
              zgrad(FUR_DARK, 0.0, 0.13, 0.04, 12.0 + s),
              loc=(s * 0.225, 0.13, 0.062), rot=(0.0, 0.0, -18.0 * s))

    # ---- the paddle tail (hatched top, dark underside) -------------------
    cols_n, rows_n = 6, 8
    thickness = 0.05

    def tail_pt(c, r):
        v = r / (rows_n - 1)
        u = c / (cols_n - 1) * 2.0 - 1.0
        y = -0.17 - 0.93 * v
        w = 0.29 * (math.sin(math.pi * (0.10 + 0.86 * v)) ** 0.7) + 0.03
        z = 0.115 + 0.065 * v * v - 0.018 * (u * u) * (0.3 + v)
        return Vector((u * w, y, z))

    top = [[tail_pt(c, r) for c in range(cols_n)] for r in range(rows_n)]

    def tail_col(c, r, bright=1.0, fi=0.0):
        v = r / (rows_n - 1)
        t = clamp01(0.18 + 0.62 * v) * bright
        c_ = grad3(TAIL[0], TAIL[1], TAIL[2], t)
        j = 1.0 + (hash01(fi, 2.2) - 0.5) * 0.06
        return tuple(clamp01(x * j) for x in c_)

    for r in range(rows_n - 1):
        for c in range(cols_n - 1):
            checker = 1.0 if (r + c) % 2 == 0 else 0.66
            fi = len(m.faces)
            quad = [top[r][c], top[r + 1][c], top[r + 1][c + 1], top[r][c + 1]]
            ccols = [tail_col(c, r, checker, fi), tail_col(c, r + 1, checker, fi),
                     tail_col(c + 1, r + 1, checker, fi), tail_col(c + 1, r, checker, fi)]
            for tri, tcol in (([quad[0], quad[1], quad[2]], [ccols[0], ccols[1], ccols[2]]),
                              ([quad[0], quad[2], quad[3]], [ccols[0], ccols[2], ccols[3]])):
                m.face(tri, tcol, want_dir=(0, 0, 1))
            # underside
            low = [Vector((p.x, p.y, p.z - thickness)) for p in quad]
            dark0 = shade(pal('#2a1a10', '#3d2818', '#503521'), 0.35, fi, 0.03)
            dark1 = shade(pal('#2a1a10', '#3d2818', '#503521'), 0.25, fi + 3.0, 0.03)
            m.face([low[0], low[1], low[2]], [dark0, dark0, dark1], want_dir=(0, 0, -1))
            m.face([low[0], low[2], low[3]], [dark0, dark1, dark1], want_dir=(0, 0, -1))

    def wall(a, b, want, fi, bness=0.5):
        a2 = Vector((a.x, a.y, a.z - thickness))
        b2 = Vector((b.x, b.y, b.z - thickness))
        col_top = shade(TAIL, bness, fi, 0.035)
        col_bot = shade(TAIL, 0.12, fi, 0.03)
        m.face([a, b, b2, a2], [col_top, col_top, col_bot, col_bot], want_dir=want)

    # side walls along the tail, base edge and tip edge
    for r in range(rows_n - 1):
        wall(top[r][0], top[r + 1][0], (-1, 0, 0), 100.0 + r, 0.42)            # -x side
        wall(top[r + 1][cols_n - 1], top[r][cols_n - 1], (1, 0, 0), 200.0 + r, 0.42)  # +x side
    for c in range(cols_n - 1):
        wall(top[0][c + 1], top[0][c], (0, 1, 0), 300.0 + c, 0.3)              # base edge
        wall(top[rows_n - 1][c], top[rows_n - 1][c + 1], (0, -1, 0), 400.0 + c, 0.72)  # tip edge
    return m


# ===========================================================================
# HATS
# ===========================================================================
def build_hat_cap():
    m = Model('hat_cap')
    green = pal('#285c24', '#3f8b36', '#69bb52')
    # dome
    m.add(prim_ellipsoid(0.345, 0.345, 0.24, seg=9, rings=4, hemisphere=True),
          zgrad(green, 0.0, 0.245, 0.04, 11.0), loc=(0, 0, 0))
    # top button
    ico_blob(m, pal('#4b973d', '#69bb52', '#8fd677'), (0.0, 0.0, 0.248), (0.048, 0.048, 0.035), 0, 0.0, 1.0)
    # visor: a curved strip in front (+Y)
    n_a = 8
    a0, a1 = math.radians(-62), math.radians(62)
    inner, outer = [], []
    for i in range(n_a + 1):
        a = a0 + (a1 - a0) * i / n_a
        ca, sa = math.cos(a), math.sin(a)
        k = abs(a) / (a1)
        inner.append(Vector((0.31 * sa, 0.305 * ca, 0.02)))
        r = 0.565
        outer.append(Vector((r * sa, r * ca * 0.98, -0.022 - 0.03 * k * k)))
    dz = 0.032
    for i in range(n_a):
        fi = len(m.faces)
        top_q = [inner[i], inner[i + 1], outer[i + 1], outer[i]]
        cols = [shade(green, 0.55 + 0.25 * (i / n_a), fi, 0.04), shade(green, 0.55 + 0.25 * ((i + 1) / n_a), fi, 0.04),
                shade(green, 0.85, fi + 1, 0.04), shade(green, 0.85, fi + 1, 0.04)]
        m.face(top_q, cols, want_dir=(0, 0, 1))
        low = [Vector((p.x, p.y, p.z - dz)) for p in top_q]
        m.face(low, [green[0]] * 4, want_dir=(0, 0, -1))
        # outer rim
        rim = [outer[i], outer[i + 1], outer[i + 1] - Vector((0, 0, dz)), outer[i] - Vector((0, 0, dz))]
        mid = (outer[i] + outer[i + 1]) * 0.5
        m.face(rim, [green[1]] * 4, want_dir=(mid.x, mid.y, 0.0))
    # side edges of the visor
    for a_pts, sgn in ((0, -1.0), (n_a, 1.0)):
        p_in, p_out = inner[a_pts], outer[a_pts]
        q = [p_in, p_out, p_out - Vector((0, 0, dz)), p_in - Vector((0, 0, dz))]
        t = Vector((math.cos((a0 if a_pts == 0 else a1)), -math.sin((a0 if a_pts == 0 else a1)), 0.0)) * sgn
        m.face(q, [green[0]] * 4, want_dir=(t.x, t.y, 0.0))
    return m


def build_hat_cowboy():
    m = Model('hat_cowboy')
    brown = pal('#5e3c1d', '#94653a', '#c9965a')
    band = pal('#33200f', '#4a2e17', '#603e20')
    sides = 10
    # crown with a pinched, dented top
    rings = [(0.0, 0.305), (0.10, 0.295), (0.30, 0.245)]
    verts = []
    for z, r in rings:
        for j in range(sides):
            a = 2.0 * math.pi * j / sides
            verts.append((r * math.cos(a), r * math.sin(a), z))
    top_ring_start = len(verts)
    for j in range(sides):
        a = 2.0 * math.pi * j / sides
        r = 0.235
        # side peaks high, front/back lower -> classic pinch
        z = 0.365 - 0.062 * (abs(math.sin(a)) ** 1.3)
        verts.append((r * math.cos(a), r * math.sin(a), z))
    centre = len(verts)
    verts.append((0.0, 0.0, 0.275))
    faces = []
    for k in range(len(rings) - 1):
        for j in range(sides):
            j2 = (j + 1) % sides
            a, b = k * sides + j, k * sides + j2
            c, d = (k + 1) * sides + j2, (k + 1) * sides + j
            faces.append((a, b, c, d))
    for j in range(sides):
        j2 = (j + 1) % sides
        faces.append((top_ring_start + j, top_ring_start + j2, centre))
    faces = orient_outward(verts, faces, (0.0, 0.0, 0.18))
    base = len(m.verts)
    m.verts += verts
    for f in faces:
        pts = [Vector(verts[i]) for i in f]
        fc = sum(pts, Vector()) / len(pts)
        fi = len(m.faces)
        m.faces.append(tuple(base + i for i in f))
        m.cols.append([shade(brown, 0.15 + 0.8 * clamp01((Vector(verts[i]).z + 0.02) / 0.40), fi)
                       for i in f])
    # hat band
    band_verts, band_faces = prim_cylinder(0.316, 0.31, 0.075, sides=sides, z0=0.025, caps=False)
    m.add((band_verts, band_faces), zgrad(band, 0.025, 0.10, 0.04, 21.0))
    # buckle
    m.add(prim_box(0.085, 0.035, 0.08), zgrad(pal('#a8741f', '#e2ae3c', '#ffe391'), 0.035, 0.115, 0.03, 22.0),
          loc=(0.0, 0.318, 0.072))

    # brim: two concentric strips, curled up at the sides
    n_a = 14
    thick = 0.04

    def brim_pt(j, s):
        a = 2.0 * math.pi * j / n_a
        ca, sa = math.cos(a), math.sin(a)
        rx = 0.268 + (0.555 - 0.268) * s
        ry = 0.258 + (0.50 - 0.258) * s
        z_out = 0.05 + 0.105 * (abs(ca) ** 1.6) - 0.03 * (abs(sa) ** 2.0)
        z = 0.032 + (z_out - 0.032) * (s ** 1.35)
        return Vector((rx * ca, ry * sa, z))

    for j in range(n_a):
        j2 = (j + 1) % n_a
        for s0, s1 in ((0.0, 0.5), (0.5, 1.0)):
            p00, p10, p11, p01 = brim_pt(j, s0), brim_pt(j2, s0), brim_pt(j2, s1), brim_pt(j, s1)
            fi = len(m.faces)
            top_t = (0.48 + 0.42 * s1, 0.38 + 0.42 * s0)
            c00 = shade(brown, top_t[1] + 0.08, fi, 0.045)
            c10 = shade(brown, top_t[1] + 0.08, fi + 1, 0.045)
            c11 = shade(brown, top_t[0], fi + 1, 0.045)
            c01 = shade(brown, top_t[0], fi, 0.045)
            m.face([p00, p10, p11, p01], [c00, c10, c11, c01], want_dir=(0, 0, 1))
            lo = [Vector((p.x, p.y, p.z - thick)) for p in (p00, p10, p11, p01)]
            dark = shade(band, 0.25, fi, 0.03)
            dark2 = shade(band, 0.4, fi + 1, 0.03)
            m.face(lo, [dark, dark, dark2, dark2], want_dir=(0, 0, -1))
        # outer rim wall (only at the outermost strip)
        po0, po1 = brim_pt(j, 1.0), brim_pt(j2, 1.0)
        rim = [po0, po1, po1 - Vector((0, 0, thick)), po0 - Vector((0, 0, thick))]
        mid = (po0 + po1) * 0.5
        m.face(rim, [shade(brown, 0.55, len(m.faces), 0.04)] * 4, want_dir=(mid.x, mid.y, 0.0))
    return m


def build_hat_tophat():
    m = Model('hat_tophat')
    black = pal('#141419', '#2b2b34', '#4d4d5b')
    band = pal('#2b313b', '#3f4857', '#566275')
    sides = 10
    # crown
    verts, faces = prim_cylinder(0.255, 0.288, 0.60, sides=sides, z0=0.025, caps=False)
    m.add((verts, faces), zgrad(black, 0.02, 0.63, 0.05, 31.0))
    # crown top (slightly domed)
    top_verts = [(0.288 * math.cos(2 * math.pi * j / sides), 0.288 * math.sin(2 * math.pi * j / sides), 0.625)
                 for j in range(sides)]
    top_verts.append((0.0, 0.0, 0.646))
    for j in range(sides):
        j2 = (j + 1) % sides
        fi = len(m.faces)
        cols = [shade(black, 0.95, fi, 0.05), shade(black, 0.95, fi + 1, 0.05), shade(black, 1.0, fi + 2, 0.04)]
        m.face([top_verts[j], top_verts[j2], top_verts[-1]], cols, want_dir=(0, 0, 1))
    # band
    band_verts, band_faces = prim_cylinder(0.268, 0.272, 0.095, sides=sides, z0=0.06, caps=False)
    m.add((band_verts, band_faces), zgrad(band, 0.06, 0.155, 0.04, 32.0))
    # buckle
    m.add(prim_box(0.09, 0.032, 0.085), zgrad(pal('#a8741f', '#e2ae3c', '#ffe391'), 0.06, 0.15, 0.03, 33.0),
          loc=(0.0, 0.278, 0.108))
    # brim
    n_a = 14
    thick = 0.036
    def brim_pt(j, s):
        a = 2.0 * math.pi * j / n_a
        ca, sa = math.cos(a), math.sin(a)
        r = 0.258 + (0.445 - 0.258) * s
        z_out = 0.036 + 0.035 * (abs(ca) ** 2.0)
        z = 0.028 + (z_out - 0.028) * (s ** 1.4)
        return Vector((r * ca, r * sa, z))
    for j in range(n_a):
        j2 = (j + 1) % n_a
        p00, p10, p11, p01 = brim_pt(j, 0.0), brim_pt(j2, 0.0), brim_pt(j2, 1.0), brim_pt(j, 1.0)
        fi = len(m.faces)
        m.face([p00, p10, p11, p01],
               [shade(black, 0.45, fi, 0.05), shade(black, 0.45, fi + 1, 0.05),
                shade(black, 0.85, fi + 1, 0.05), shade(black, 0.85, fi, 0.05)], want_dir=(0, 0, 1))
        lo = [Vector((p.x, p.y, p.z - thick)) for p in (p00, p10, p11, p01)]
        m.face(lo, [shade(black, 0.1, fi, 0.03)] * 4, want_dir=(0, 0, -1))
        rim = [p01, p11, p11 - Vector((0, 0, thick)), p01 - Vector((0, 0, thick))]
        mid = (p01 + p11) * 0.5
        m.face(rim, [shade(black, 0.6, fi, 0.04)] * 4, want_dir=(mid.x, mid.y, 0.0))
    return m


def build_hat_hardhat():
    m = Model('hat_hardhat')
    yellow = pal('#b97e12', '#f0b622', '#ffe36b')
    # dome
    m.add(prim_ellipsoid(0.325, 0.335, 0.245, seg=10, rings=4, hemisphere=True),
          zgrad(yellow, 0.0, 0.245, 0.045, 41.0))
    # crest running front to back over the dome
    n_st = 7
    crest_w = 0.052
    top_pts, side_lo = [], []
    for i in range(n_st + 1):
        b = -0.12 + (math.pi + 0.24) * i / n_st   # 0 = front (+Y), pi = back (-Y)
        s = 1.09
        y = 0.335 * math.cos(b) * s
        z = 0.245 * math.sin(b) * s + 0.012
        top_pts.append((y, z))
    for i in range(n_st):
        y0, z0 = top_pts[i]
        y1, z1 = top_pts[i + 1]
        fi = len(m.faces)
        a0, b0 = Vector((-crest_w, y0, z0)), Vector((crest_w, y0, z0))
        a1, b1 = Vector((-crest_w, y1, z1)), Vector((crest_w, y1, z1))
        m.face([a0, b0, b1, a1],
               [shade(yellow, 0.86, fi, 0.03), shade(yellow, 0.86, fi + 1, 0.03),
                shade(yellow, 1.0, fi + 1, 0.03), shade(yellow, 1.0, fi, 0.03)], want_dir=(0, 0, 1))
        # low walls on both sides
        for sx in (-crest_w, crest_w):
            q = [Vector((sx, y0, z0)), Vector((sx, y1, z1)),
                 Vector((sx * 0.86, y1, z1 - 0.075)), Vector((sx * 0.86, y0, z0 - 0.075))]
            m.face(q, [shade(yellow, 0.62, fi, 0.03)] * 4, want_dir=(sx, 0.0, 0.25))
    # brim
    n_a = 14
    thick = 0.032

    def brim_pt(j, s):
        a = 2.0 * math.pi * j / n_a
        ca, sa = math.cos(a), math.sin(a)
        front = max(0.0, sa)
        outer_x, outer_y = 0.405, 0.415 + 0.06 * (front ** 2)
        rx = 0.305 + (outer_x - 0.305) * s
        ry = 0.315 + (outer_y - 0.315) * s
        z_out = 0.022 - 0.035 * (front ** 3)
        z = 0.03 + (z_out - 0.03) * (s ** 1.25)
        return Vector((rx * ca, ry * sa, z))

    for j in range(n_a):
        j2 = (j + 1) % n_a
        p00, p10, p11, p01 = brim_pt(j, 0.0), brim_pt(j2, 0.0), brim_pt(j2, 1.0), brim_pt(j, 1.0)
        fi = len(m.faces)
        m.face([p00, p10, p11, p01],
               [shade(yellow, 0.62, fi, 0.04), shade(yellow, 0.62, fi + 1, 0.04),
                shade(yellow, 0.96, fi + 1, 0.04), shade(yellow, 0.96, fi, 0.04)], want_dir=(0, 0, 1))
        lo = [Vector((p.x, p.y, p.z - thick)) for p in (p00, p10, p11, p01)]
        m.face(lo, [shade(yellow, 0.18, fi, 0.03)] * 4, want_dir=(0, 0, -1))
        rim = [p01, p11, p11 - Vector((0, 0, thick)), p01 - Vector((0, 0, thick))]
        mid = (p01 + p11) * 0.5
        m.face(rim, [shade(yellow, 0.72, fi, 0.04)] * 4, want_dir=(mid.x, mid.y, 0.0))
    return m


def build_hat_chicken():
    m = Model('hat_chicken')
    white = pal('#b3bcc7', '#e9edf1', '#ffffff')
    red = pal('#9e1c19', '#dc332a', '#ff6d55')
    beak = pal('#bf6e10', '#ee9a22', '#ffc552')
    # cushion base
    m.add(prim_cylinder(0.325, 0.335, 0.075, sides=10, z0=0.0, caps=True),
          zgrad(white, 0.0, 0.08, 0.035, 51.0))
    # plump head facing right (+X)
    ellipsoid(m, white, (0.02, 0.0, 0.30), (0.262, 0.248, 0.255), 9, 6, salt=52.0)
    # comb bumps along the top
    for cx, cz, r in ((0.155, 0.525, 0.075), (0.055, 0.575, 0.095), (-0.055, 0.578, 0.095), (-0.165, 0.535, 0.08)):
        ico_blob(m, red, (cx, 0.0, cz), (r, 0.058, r * 0.95), 0, 0.06, cx * 10.0,
                 zrange=(cz - r, cz + r), face_jitter=0.05, salt=53.0 + cx)
    # beak
    m.add(prim_tube((0.235, 0.0, 0.285), (0.43, 0.0, 0.252), 0.078, 0.0, sides=6, caps=True),
          zgrad(beak, 0.20, 0.37, 0.04, 54.0))
    # wattle
    ellipsoid(m, red, (0.245, 0.0, 0.155), (0.055, 0.048, 0.088), 6, 4, salt=55.0)
    # eyes
    for s in (-1.0, 1.0):
        ico_blob(m, pal('#0f0b09', '#1c1410', '#2d211b'), (0.205, s * 0.165, 0.365),
                 (0.036, 0.03, 0.038), 0, 0.0, 5.0 + s, face_jitter=0.0)
    # tail feathers at the back
    ellipsoid(m, white, (-0.25, 0.0, 0.35), (0.105, 0.10, 0.06), 6, 4, salt=56.0)
    ellipsoid(m, white, (-0.22, 0.0, 0.28), (0.10, 0.115, 0.07), 6, 4, salt=57.0)
    return m


# ===========================================================================
# FLOOR TILES
# ===========================================================================
# Grass is a flat 1x1 checker of two greens -- no gradients, no height noise.
# The checker parity repeats across tile seams (4 units = 4 cells, 2 units =
# 2 cells), so the floor reads as one continuous green / dark green grid.
GRASS_LIGHT = hexc('#5fa043')
GRASS_DARK = hexc('#417f35')
GRASS_LIP = hexc('#3a742f')
SOIL_TOP = hexc('#7c5533')
SOIL_DEEP = hexc('#573822')


def build_grass_tile():
    m = Model('grass_tile')
    cn, rn = 4, 2
    W, D = 4.0, 2.0
    for i in range(cn):
        for j in range(rn):
            x0 = -W / 2 + W * i / cn
            x1 = -W / 2 + W * (i + 1) / cn
            y0 = -D / 2 + D * j / rn
            y1 = -D / 2 + D * (j + 1) / rn
            c = GRASS_LIGHT if (i + j) % 2 == 0 else GRASS_DARK
            m.face([(x0, y0, 0.0), (x1, y0, 0.0), (x1, y1, 0.0), (x0, y1, 0.0)],
                   [c, c, c, c], want_dir=(0, 0, 1))
    # simple flat-coloured bank: grass lip and two soil bands, no gradients
    levels = [0.0, -0.065, -0.26, -0.46]
    bands = [GRASS_LIP, SOIL_TOP, SOIL_DEEP]
    for i in range(cn):
        x0 = -W / 2 + W * i / cn
        x1 = -W / 2 + W * (i + 1) / cn
        for r in range(len(bands)):
            zt, zb = levels[r], levels[r + 1]
            c = bands[r]
            m.face([(x0, -D / 2, zb), (x1, -D / 2, zb), (x1, -D / 2, zt), (x0, -D / 2, zt)],
                   [c, c, c, c], want_dir=(0, -1, 0))
    for sx, wd in ((W / 2, (1, 0, 0)), (-W / 2, (-1, 0, 0))):
        for j in range(rn):
            y0 = -D / 2 + D * j / rn
            y1 = -D / 2 + D * (j + 1) / rn
            for r in range(len(bands)):
                zt, zb = levels[r], levels[r + 1]
                c = bands[r]
                m.face([(sx, y0, zb), (sx, y1, zb), (sx, y1, zt), (sx, y0, zt)],
                       [c, c, c, c], want_dir=wd)
    return m


# Water is only the top surface: the water shader (src/models.js) animates it
# and draws it semi-transparent, so logs and the depth below show through.
# Vertex colours are a quiet two-tone blue 1x1 checker used as the base colour.
WATER_LIGHT = hexc('#4aa8d8')
WATER_DARK = hexc('#3592c4')


def build_river_tile():
    m = Model('river_tile')
    cn, rn = 8, 4          # 0.5 unit cells give the shader waves something to bend
    W, D = 4.0, 2.0
    colors = [WATER_LIGHT, WATER_DARK]
    for i in range(cn):
        for j in range(rn):
            x0 = -W / 2 + W * i / cn
            x1 = -W / 2 + W * (i + 1) / cn
            y0 = -D / 2 + D * j / rn
            y1 = -D / 2 + D * (j + 1) / rn
            c = colors[((i // 2) + (j // 2)) % 2]
            m.face([(x0, y0, 0.0), (x1, y0, 0.0), (x1, y1, 0.0), (x0, y1, 0.0)],
                   [c, c, c, c], want_dir=(0, 0, 1))
    return m


# ===========================================================================
# LOG
# ===========================================================================
BARK = pal('#3f2818', '#77502f', '#a17143')


LOG_RADIUS = 0.34   # thicker logs; with the mesh centred on y = 0 they sit half in the water


def build_log():
    m = Model('log')
    sides = 8
    r = LOG_RADIUS
    xs = [-0.5, -0.42, 0.42, 0.5]
    rs = [r * 0.78, r, r, r * 0.78]
    rings = []
    for x, rr in zip(xs, rs):
        ring = []
        for j in range(sides):
            a = 2.0 * math.pi * j / sides + math.pi / 8.0
            ring.append(Vector((x, rr * math.cos(a), rr * math.sin(a))))
        rings.append(ring)
    for k in range(len(xs) - 1):
        for j in range(sides):
            j2 = (j + 1) % sides
            fi = len(m.faces)
            quad = [rings[k][j], rings[k + 1][j], rings[k + 1][j2], rings[k][j2]]
            cols = []
            for idx, p in enumerate(quad):
                t = 0.5 + 0.46 * (p.z / r) + 0.1 * (hash01(k, (j + (idx // 2)) % sides, 7.7) - 0.5) * 2.0
                cols.append(shade(BARK, t, fi + (idx in (1, 2)), 0.045))
            fc = sum(quad, Vector()) / 4.0
            m.face(quad, cols, want_dir=(0.0, fc.y, fc.z))
    # end caps with cut-wood colours
    wood = pal('#a87a48', '#d7a96a', '#f1d39b')
    for x, ring, sgn in ((xs[0], rings[0], -1.0), (xs[-1], rings[-1], 1.0)):
        ctr = Vector((x, 0.0, 0.0))
        for j in range(sides):
            j2 = (j + 1) % sides
            fi = len(m.faces)
            pts = [ctr, ring[j], ring[j2]]
            cols = [shade(wood, 0.95, fi, 0.035), shade(wood, 0.62, fi, 0.035), shade(wood, 0.5, fi + 1, 0.035)]
            m.face(pts, cols, want_dir=(sgn, 0.0, 0.0))
    # stubs / branches (raised to match the thicker trunk)
    for p0, p1, r0, r1 in (((-0.17, 0.09, 0.28), (-0.11, 0.34, 0.53), 0.078, 0.046),
                           ((0.17, -0.11, 0.27), (0.27, -0.38, 0.47), 0.068, 0.040),
                           ((0.03, 0.25, 0.23), (0.07, 0.43, 0.39), 0.056, 0.034)):
        m.add(prim_tube(p0, p1, r0, r1, sides=5, caps=True),
              zgrad(BARK, 0.14, 0.56, 0.05, 61.0 + p0[0]))
    return m


# ===========================================================================
# DECOR
# ===========================================================================
def build_grass_tuft():
    m = Model('grass_tuft')
    green = pal('#2a6024', '#4a9037', '#86c95a')
    blades = ((0.0, 0.0, 0.40, 0.02, 0.03), (0.07, 0.03, 0.32, 0.11, 0.05), (-0.07, 0.02, 0.34, -0.12, 0.04),
              (0.02, -0.06, 0.3, 0.04, -0.11), (-0.03, 0.06, 0.26, -0.05, 0.10))
    for bi, (bx, by, h, tx, ty) in enumerate(blades):
        base = [Vector((bx + 0.042 * math.cos(a + bi), by + 0.042 * math.sin(a + bi), 0.0))
                for a in (0.0, 2.094, 4.189)]
        tip = Vector((bx + tx, by + ty, h))
        for k in range(3):
            fi = len(m.faces)
            a, b = base[k], base[(k + 1) % 3]
            cols = [shade(green, 0.12, fi, 0.05), shade(green, 0.12, fi, 0.05), shade(green, 0.98, fi, 0.04)]
            out = ((a + b) * 0.5 - Vector((bx, by, 0.0)))
            m.face([a, b, tip], cols, want_dir=(out.x, out.y, 0.4))
    return m


def build_flower():
    m = Model('flower')
    green = pal('#2f6a2a', '#4c933a', '#77bd55')
    # stem
    m.add(prim_tube((0.0, 0.0, 0.0), (0.015, 0.0, 0.20), 0.02, 0.014, sides=4, caps=False),
          zgrad(green, 0.0, 0.22, 0.04, 71.0))
    # two little leaves
    for s in (-1.0, 1.0):
        ellipsoid(m, green, (s * 0.055, 0.0, 0.085), (0.06, 0.03, 0.02), 5, 3, salt=72.0 + s)
    white = pal('#cfc8b8', '#f1ece0', '#ffffff')
    # petals: five flattened blobs around the centre
    for k in range(5):
        a = 2.0 * math.pi * k / 5 + 0.3
        cx, cy = math.cos(a) * 0.078, math.sin(a) * 0.078
        el_y, el_z = 0.215, 0.215
        pts, faces = prim_ellipsoid(0.062, 0.062, 0.022, seg=6, rings=3)
        verts = xform(pts, loc=(cx, cy, el_z), rot=(0.0, 0.0, math.degrees(a)))
        base = len(m.verts)
        m.verts += verts
        for f in faces:
            fi = len(m.faces)
            m.faces.append(tuple(base + i for i in f))
            m.cols.append([shade(white, 0.55 + 0.35 * clamp01((Vector(verts[i]).z - el_y + 0.022) / 0.044), fi, 0.04)
                           for i in f])
    # yellow centre
    ico_blob(m, pal('#c07c10', '#ffbe36', '#ffe88a'), (0.0, 0.0, 0.232), (0.05, 0.05, 0.042), 0, 0.0, 1.0)
    return m


def build_rock():
    m = Model('rock')
    grey = pal('#45433e', '#7d7a71', '#b9b5a7')
    verts, faces = prim_ico(1, 1.0, 0.14, 4.0)
    verts = xform(verts, loc=(0.0, 0.0, 0.115), scale=(0.255, 0.20, 0.19))
    # flatten the underside
    verts = [(x, y, max(0.0, z) if z < 0.03 else z) for x, y, z in verts]
    base = len(m.verts)
    m.verts += verts
    moss = hexc('#7d9150')
    for f in faces:
        pts = [Vector(verts[i]) for i in f]
        fc = sum(pts, Vector()) / len(pts)
        nrm = face_normal(pts)
        fi = len(m.faces)
        m.faces.append(tuple(base + i for i in f))
        cols = []
        for i in f:
            p = Vector(verts[i])
            c = shade(grey, clamp01((p.z - 0.0) / 0.33), fi, 0.05)
            if nrm.z > 0.55 and hash01(fi, 4.4) > 0.35:
                c = mixc(c, moss, 0.4)
            cols.append(c)
        m.cols.append(cols)
    return m


def build_lily_pad():
    m = Model('lily_pad')
    green = pal('#2c652d', '#4d9442', '#88c968')
    n = 12
    notch = 0.22
    a0, a1 = notch, 2.0 * math.pi - notch
    ctr = Vector((0.0, 0.0, 0.03))
    ring = [Vector((0.30 * math.cos(a0 + (a1 - a0) * i / n), 0.30 * math.sin(a0 + (a1 - a0) * i / n), 0.03)) for i in range(n + 1)]
    for i in range(n):
        fi = len(m.faces)
        # top
        cols = [shade(green, 0.95, fi, 0.05),
                shade(green, 0.55 + 0.2 * (i / n), fi, 0.05),
                shade(green, 0.6 + 0.2 * ((i + 1) / n), fi, 0.05)]
        m.face([ctr, ring[i], ring[i + 1]], cols, want_dir=(0, 0, 1))
        # underside
        ctr2 = Vector((ctr.x, ctr.y, ctr.z - 0.035))
        r2 = [Vector((p.x, p.y, p.z - 0.035)) for p in (ring[i], ring[i + 1])]
        m.face([ctr2, r2[1], r2[0]], [shade(green, 0.1, fi, 0.03)] * 3, want_dir=(0, 0, -1))
        # rim
        mid = (ring[i] + ring[i + 1]) * 0.5
        q = [ring[i], ring[i + 1], r2[1], r2[0]]
        m.face(q, [shade(green, 0.55, fi, 0.04)] * 4, want_dir=(mid.x, mid.y, 0.0))
    # notch walls
    for p in (ring[0], ring[-1]):
        q = [Vector((p.x, p.y, p.z)), Vector((p.x, p.y, p.z - 0.035)), Vector((0, 0, 0.03 - 0.035)), Vector((0, 0, 0.03))]
        side = Vector((-p.y, p.x, 0.0)) * (1.0 if p is ring[0] else -1.0)
        m.face(q, [shade(green, 0.5, len(m.faces), 0.04)] * 4, want_dir=(side.x, side.y, 0.0))
    # tiny blossom
    pink = pal('#d98aa4', '#ffd2de', '#fff2f5')
    for k in range(5):
        a = 2.0 * math.pi * k / 5 + 0.2
        m.add(prim_ellipsoid(0.05, 0.05, 0.018, seg=5, rings=2),
              zgrad(pink, 0.065, 0.12, 0.04, 81.0 + k),
              loc=(0.06 + math.cos(a) * 0.052, 0.03 + math.sin(a) * 0.052, 0.085),
              rot=(0.0, 0.0, math.degrees(a)))
    ico_blob(m, pal('#c07c10', '#ffbe36', '#ffe88a'), (0.06, 0.03, 0.105), (0.035, 0.035, 0.03), 0, 0.0, 2.0)
    return m


def build_ripple_ring():
    m = Model('ripple_ring')
    col = pal('#8fd3ea', '#c9eef9', '#ffffff')
    n = 16
    segs = ((0.74, 0.86, 0.45), (0.86, 1.0, 0.95))
    for ri, (r0, r1, t) in enumerate(segs):
        for j in range(n):
            a0 = 2.0 * math.pi * j / n
            a1 = 2.0 * math.pi * (j + 1) / n
            p00 = Vector((r0 * math.cos(a0), r0 * math.sin(a0), 0.0))
            p10 = Vector((r1 * math.cos(a0), r1 * math.sin(a0), 0.0))
            p11 = Vector((r1 * math.cos(a1), r1 * math.sin(a1), 0.0))
            p01 = Vector((r0 * math.cos(a1), r0 * math.sin(a1), 0.0))
            fi = len(m.faces)
            cols = [shade(col, t, fi, 0.0), shade(col, t, fi, 0.0), shade(col, t, fi, 0.0), shade(col, t, fi, 0.0)]
            m.face([p00, p10, p11, p01], cols, want_dir=(0, 0, 1))
            m.face([Vector((p.x, p.y, -0.005)) for p in (p00, p10, p11, p01)], cols, want_dir=(0, 0, -1))
    return m


# ===========================================================================
# assemble + export
# ===========================================================================
def build_all():
    tail = build_beaver()
    models = [
        tail,
        build_hat_cap(), build_hat_cowboy(), build_hat_tophat(), build_hat_hardhat(), build_hat_chicken(),
        build_grass_tile(), build_river_tile(), build_log(),
        build_grass_tuft(), build_flower(), build_rock(), build_lily_pad(), build_ripple_ring(),
    ]
    return models


def make_blender_object(m, collection):
    mesh = bpy.data.meshes.new(m.name)
    mesh.from_pydata(m.verts, [], m.faces)
    mesh.update(calc_edges=True)
    for poly in mesh.polygons:
        poly.use_smooth = False
    ca = mesh.color_attributes.new(name='Col', type='FLOAT_COLOR', domain='CORNER')
    for poly in mesh.polygons:
        cols = m.cols[poly.index]
        for k, li in enumerate(poly.loop_indices):
            r, g, b = cols[k]
            ca.data[li].color = (r, g, b, 1.0)
    mesh.color_attributes.active_color = ca
    ob = bpy.data.objects.new(m.name, mesh)
    collection.objects.link(ob)
    return ob


def clear_scene():
    for ob in list(bpy.data.objects):
        bpy.data.objects.remove(ob, do_unlink=True)
    for me in list(bpy.data.meshes):
        bpy.data.meshes.remove(me)
    for co in list(bpy.data.collections):
        bpy.data.collections.remove(co)
    for ma in list(bpy.data.materials):
        bpy.data.materials.remove(ma)


def main():
    clear_scene()
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    scene.unit_settings.scale_length = 1.0
    col = bpy.data.collections.new('BeaverBrook_Assets')
    scene.collection.children.link(col)
    models = build_all()
    objects = []
    for m in models:
        ob = make_blender_object(m, col)
        objects.append(ob)
        print('  %-16s verts=%5d faces=%5d' % (m.name, len(m.verts), len(m.faces)))

    # save the source .blend
    blend_path = os.path.join(BLEND_DIR, 'beaver_brook.blend')
    bpy.ops.wm.save_as_mainfile(filepath=blend_path)

    # export all assets as a single GLB (geometry + normals + vertex colours)
    for ob in bpy.context.view_layer.objects:
        ob.select_set(False)
    for ob in objects:
        ob.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    glb_path = os.path.join(MODEL_DIR, 'beaver_brook.glb')
    bpy.ops.export_scene.gltf(
        filepath=glb_path,
        export_format='GLB',
        use_selection=True,
        export_apply=True,
        export_yup=True,
        export_animations=False,
        export_skins=False,
        export_morph=False,
        export_materials='NONE',
        export_vertex_color='ACTIVE',
        export_all_vertex_colors=False,
        export_normals=True,
        export_texcoords=False,
        export_tangents=False,
        export_extras=False,
    )
    print('exported', glb_path, os.path.getsize(glb_path), 'bytes')
    print('saved', blend_path)


main()
