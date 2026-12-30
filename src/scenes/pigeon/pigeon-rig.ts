import { createPRNG, geom, mat4, type MeshData, type TransformInput, type Vec3 } from '@gelatin/engine';

/*
 * Carrier pigeon: geometry and rig.
 *
 * Bird space: +Z forward (bill), +Y up, +X the bird's left. Metres at scale 1.
 * Body, neck and head are one smooth SDF skin that wears a painted plumage sheet, wrapped round
 * the bird's axis, with the palette in its vertex colours; only the thigh tufts are cards. The
 * perched bird's folded wings and closed tail share one sheet painted as the idle lens sees them:
 * the near wing a smooth shell, the far wing and the tail flat cut-outs. The
 * flight wings, tail and feet are rebuilt on the CPU every frame from flat rest shapes, so
 * feathers stay rigid while the wing flexes at elbow and wrist and the toes can close around a
 * cylinder of any radius; the neck is posed the same way.
 */

export type RigTransformEdit = TransformInput & { id: string };

export interface RigVertexEdit {
  id: string;
  positions: Float32Array;
  normals: Float32Array;
}

type RGB = readonly [number, number, number];
type Sdf = (x: number, y: number, z: number) => number;

export const PIGEON_PART_IDS = {
  body: 'pigeon-body',
  plumage: 'pigeon-plumage',
  bill: 'pigeon-bill',
  cere: 'pigeon-cere',
  eyeRingLeft: 'pigeon-eyering-l',
  eyeRingRight: 'pigeon-eyering-r',
  eyeLeft: 'pigeon-eye-l',
  eyeRight: 'pigeon-eye-r',
  foldedWings: 'pigeon-wings-folded',
  wingLeft: 'pigeon-wing-l',
  wingRight: 'pigeon-wing-r',
  wingUnderLeft: 'pigeon-wing-under-l',
  wingUnderRight: 'pigeon-wing-under-r',
  tail: 'pigeon-tail',
  legLeft: 'pigeon-leg-l',
  legRight: 'pigeon-leg-r',
  legBand: 'pigeon-leg-band',
  legBuckle: 'pigeon-leg-buckle',
  footLeft: 'pigeon-foot-l',
  footRight: 'pigeon-foot-r',
} as const;

export const PIGEON_FOLDED_WING_IDS: readonly string[] = [PIGEON_PART_IDS.foldedWings];
export const PIGEON_OPEN_WING_IDS: readonly string[] = [
  PIGEON_PART_IDS.wingLeft,
  PIGEON_PART_IDS.wingRight,
  PIGEON_PART_IDS.wingUnderLeft,
  PIGEON_PART_IDS.wingUnderRight,
];

export interface PigeonPoseParams {
  pos: Vec3;
  /** YXZ Euler, as `mat4.fromTRS`. */
  rot: Vec3;
  scale?: number;
  breath?: number;
  headYaw: number;
  /** Positive looks down. */
  headPitch: number;
  headRoll: number;
  neckStretch: number;
  /** 0 = perched carriage, 1 = flight: neck reached forward over the breast, body drawn out. */
  bodyLean: number;
  /** 0 = folded on the flank, 1 = flight wing fully out. */
  wingSpread: number;
  /** Shoulder roll, positive up. */
  wingFlap: number;
  /** Shoulder yaw, positive back. */
  wingSweep: number;
  /** Positive lifts the leading edge. */
  wingTwist: number;
  /** 0..1 elbow and wrist flex in the wing plane (upstroke). */
  wingFlex: number;
  /** Hand against the forearm, positive up. */
  wingHandRoll: number;
  /** Feather bend under air load, positive curls the tips up. */
  wingLoad: number;
  /** Banked flight: the left wing rides this much higher (radians) and flatter than the right. */
  wingBank: number;
  /** Wings yawed against each other (radians): the left one forward, the right one back. */
  wingSkew: number;
  /** Extra twist of the left wing alone (radians), for turning its face to the lens. */
  wingTwistLeft?: number;
  tailFan: number;
  tailPitch: number;
  /** Twist of the fan about the tail's length, positive lowers the bird's right side. */
  tailRoll: number;
  /** World matrices of the foot pads: +Z along the middle toe, +Y out of the sole. */
  footLeft: Float32Array;
  footRight: Float32Array;
  /** 0 = toes flat, 1 = wrapped round a cylinder of `wrapRadius` lying along the foot's X. */
  toeCurl: number;
  /** Cylinder radius in foot units (world radius / bird scale). */
  wrapRadius: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Piecewise-linear lookup through `(xs, ys)`, clamped at the ends. */
export function pl(x: number, xs: readonly number[], ys: readonly number[]): number {
  const n = xs.length;
  if (x <= xs[0]!) return ys[0]!;
  for (let i = 1; i < n; i++) {
    if (x <= xs[i]!) return lerp(ys[i - 1]!, ys[i]!, (x - xs[i - 1]!) / (xs[i]! - xs[i - 1]!));
  }
  return ys[n - 1]!;
}

function srgb(r: number, g: number, b: number): RGB {
  const f = (c: number): number => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return [f(r), f(g), f(b)];
}

function mix3(a: RGB, b: RGB, t: number): RGB {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

function mul3(a: RGB, k: number): RGB {
  return [a[0] * k, a[1] * k, a[2] * k];
}

// ---------------------------------------------------------------------------
// Palette (sRGB values as they should read in the lit frame)
// ---------------------------------------------------------------------------

const C_HEAD = srgb(120, 122, 128);
const C_CROWN = srgb(148, 150, 155);
const C_LORE = srgb(112, 113, 118);
const C_BACK = srgb(144, 143, 144);
const C_BREAST = srgb(114, 108, 111);
const C_BELLY = srgb(140, 131, 120);
const C_RUMP = srgb(120, 123, 130);
const C_TAIL = srgb(104, 100, 97);
const C_TAIL_BAND = srgb(33, 33, 34);
const C_TAIL_UNDER = srgb(92, 86, 80);
const C_COLLAR_GREEN = srgb(38, 78, 60);
const C_COLLAR_VIOLET = srgb(84, 62, 86);
const C_WHITE: RGB = [1, 1, 1];
const C_TOE_END = srgb(196, 178, 176);
const C_CLAW = srgb(104, 98, 96);
const C_CLAW_TIP = srgb(56, 52, 52);
const C_BILL = srgb(66, 66, 74);
const C_BILL_TIP = srgb(112, 108, 108);

// ---------------------------------------------------------------------------
// Mesh builder
// ---------------------------------------------------------------------------

class MeshBuilder {
  readonly pos: number[] = [];
  readonly nor: number[] = [];
  readonly uv: number[] = [];
  readonly col: number[] = [];
  readonly idx: number[] = [];
  /** Optional per-vertex rig data, `auxSize` floats per vertex, taken from `cur`. */
  readonly aux: number[] = [];
  cur: number[] = [];

  constructor(readonly auxSize = 0) {}

  get count(): number {
    return this.pos.length / 3;
  }

  vert(px: number, py: number, pz: number, nx: number, ny: number, nz: number, u: number, v: number, c: RGB): number {
    const i = this.count;
    const nl = Math.hypot(nx, ny, nz) || 1;
    this.pos.push(px, py, pz);
    this.nor.push(nx / nl, ny / nl, nz / nl);
    this.uv.push(u, v);
    this.col.push(c[0], c[1], c[2]);
    for (let k = 0; k < this.auxSize; k++) this.aux.push(this.cur[k] ?? 0);
    return i;
  }

  /** Adds a triangle wound to face the way its vertex normals point. Drops degenerate ones. */
  tri(a: number, b: number, c: number): void {
    const p = this.pos;
    const n = this.nor;
    const ax = p[a * 3]!, ay = p[a * 3 + 1]!, az = p[a * 3 + 2]!;
    const e1x = p[b * 3]! - ax, e1y = p[b * 3 + 1]! - ay, e1z = p[b * 3 + 2]! - az;
    const e2x = p[c * 3]! - ax, e2y = p[c * 3 + 1]! - ay, e2z = p[c * 3 + 2]! - az;
    const gx = e1y * e2z - e1z * e2y;
    const gy = e1z * e2x - e1x * e2z;
    const gz = e1x * e2y - e1y * e2x;
    if (gx * gx + gy * gy + gz * gz < 1e-22) return;
    const sx = n[a * 3]! + n[b * 3]! + n[c * 3]!;
    const sy = n[a * 3 + 1]! + n[b * 3 + 1]! + n[c * 3 + 1]!;
    const sz = n[a * 3 + 2]! + n[b * 3 + 2]! + n[c * 3 + 2]!;
    if (gx * sx + gy * sy + gz * sz >= 0) this.idx.push(a, b, c);
    else this.idx.push(a, c, b);
  }

  quad(a: number, b: number, c: number, d: number): void {
    this.tri(a, b, c);
    this.tri(a, c, d);
  }

  build(): MeshData {
    return geom.raw({
      positions: new Float32Array(this.pos),
      normals: new Float32Array(this.nor),
      uvs: new Float32Array(this.uv),
      colors: new Float32Array(this.col),
      indices: new Uint32Array(this.idx),
    });
  }
}

/** Copy of `mesh` with per-vertex colours from `colorAt`. */
function tintMesh(mesh: MeshData, colorAt: (x: number, y: number, z: number) => RGB): MeshData {
  const colors = new Float32Array(mesh.vertexCount * 3);
  const p = mesh.positions;
  for (let i = 0; i < mesh.vertexCount; i++) {
    const c = colorAt(p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!);
    colors[i * 3] = c[0];
    colors[i * 3 + 1] = c[1];
    colors[i * 3 + 2] = c[2];
  }
  return { ...mesh, colors };
}

/**
 * Sheet of `rows x cols` vertices from `at(r, c)`. Normals come from the sheet itself and are
 * turned so their Y has the sign of `up`, which lets a top and a bottom face share positions.
 */
function addGrid(
  mb: MeshBuilder,
  rows: number,
  cols: number,
  at: (r: number, c: number, out: { p: [number, number, number]; u: number; v: number; col: RGB }) => void,
  up: 1 | -1,
): void {
  const P = new Float32Array(rows * cols * 3);
  const U = new Float32Array(rows * cols * 2);
  const cols3: RGB[] = [];
  const auxes: number[][] = [];
  const o = { p: [0, 0, 0] as [number, number, number], u: 0, v: 0, col: C_WHITE as RGB };
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      at(r, c, o);
      const i = r * cols + c;
      P[i * 3] = o.p[0];
      P[i * 3 + 1] = o.p[1];
      P[i * 3 + 2] = o.p[2];
      U[i * 2] = o.u;
      U[i * 2 + 1] = o.v;
      cols3.push(o.col);
      auxes.push(mb.cur);
    }
  }
  const base = mb.count;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      // Collapsed rows (feather tips) have no width, so widen the difference to the row before.
      let r0 = Math.max(0, r - 1), r1 = Math.min(rows - 1, r + 1);
      const c0 = Math.max(0, c - 1), c1 = Math.min(cols - 1, c + 1);
      let ia = r * cols + c0, ib = r * cols + c1;
      let dcx = P[ib * 3]! - P[ia * 3]!, dcy = P[ib * 3 + 1]! - P[ia * 3 + 1]!, dcz = P[ib * 3 + 2]! - P[ia * 3 + 2]!;
      if (dcx * dcx + dcy * dcy + dcz * dcz < 1e-14 && r > 0) {
        ia = (r - 1) * cols + c0;
        ib = (r - 1) * cols + c1;
        dcx = P[ib * 3]! - P[ia * 3]!;
        dcy = P[ib * 3 + 1]! - P[ia * 3 + 1]!;
        dcz = P[ib * 3 + 2]! - P[ia * 3 + 2]!;
        r0 = r - 1;
        r1 = r;
      }
      const ja = r0 * cols + c, jb = r1 * cols + c;
      const drx = P[jb * 3]! - P[ja * 3]!, dry = P[jb * 3 + 1]! - P[ja * 3 + 1]!, drz = P[jb * 3 + 2]! - P[ja * 3 + 2]!;
      let nx = dry * dcz - drz * dcy;
      let ny = drz * dcx - drx * dcz;
      let nz = drx * dcy - dry * dcx;
      if (ny * up < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
      if (nx * nx + ny * ny + nz * nz < 1e-20) {
        nx = 0;
        ny = up;
        nz = 0;
      }
      mb.cur = auxes[i]!;
      mb.vert(P[i * 3]!, P[i * 3 + 1]!, P[i * 3 + 2]!, nx, ny, nz, U[i * 2]!, U[i * 2 + 1]!, cols3[i]!);
    }
  }
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = base + r * cols + c;
      mb.quad(a, a + 1, a + cols + 1, a + cols);
    }
  }
}

// ---------------------------------------------------------------------------
// SDF primitives
// ---------------------------------------------------------------------------

function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

function smax(a: number, b: number, k: number): number {
  return -smin(-a, -b, k);
}

function sdSphere(x: number, y: number, z: number, cx: number, cy: number, cz: number, r: number): number {
  return Math.hypot(x - cx, y - cy, z - cz) - r;
}

/** Bound-safe ellipsoid rotated about X by `pitch`. */
function sdEllipsoid(
  x: number, y: number, z: number,
  cx: number, cy: number, cz: number,
  rx: number, ry: number, rz: number,
  pitch = 0,
): number {
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const dx = x - cx;
  const dy = y - cy;
  const dz = z - cz;
  const qy = dy * cp + dz * sp;
  const qz = -dy * sp + dz * cp;
  const px = dx / rx;
  const py = qy / ry;
  const pz = qz / rz;
  const k0 = Math.hypot(px, py, pz);
  if (k0 < 1e-6) return -Math.min(rx, ry, rz);
  const k1 = Math.hypot(px / rx, py / ry, pz / rz);
  return (k0 * (k0 - 1)) / Math.max(k1, 1e-6);
}

function sdCapsule(
  x: number, y: number, z: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  rA: number, rB: number,
): number {
  const pax = x - ax, pay = y - ay, paz = z - az;
  const bax = bx - ax, bay = by - ay, baz = bz - az;
  const h = clamp((pax * bax + pay * bay + paz * baz) / Math.max(bax * bax + bay * bay + baz * baz, 1e-8), 0, 1);
  return Math.hypot(pax - bax * h, pay - bay * h, paz - baz * h) - lerp(rA, rB, h);
}

// ---------------------------------------------------------------------------
// Scatter
// ---------------------------------------------------------------------------

interface Sample {
  x: number; y: number; z: number;
  nx: number; ny: number; nz: number;
  r: number;
}

/**
 * Poisson-disc scatter over a triangle mesh by dart throwing. `radiusAt` gives the spacing
 * wanted at a point (0 or less rejects it), `cell` should be near the smallest spacing.
 */
function scatterOnMesh(
  mesh: MeshData,
  candidates: number,
  cell: number,
  radiusAt: (x: number, y: number, z: number) => number,
  seed: number,
): Sample[] {
  const rng = createPRNG(seed);
  const pos = mesh.positions;
  const nor = mesh.normals;
  const idx = mesh.indices;
  const triCount = idx.length / 3;
  const cum = new Float32Array(triCount);
  let total = 0;
  for (let t = 0; t < triCount; t++) {
    const a = idx[t * 3]! * 3, b = idx[t * 3 + 1]! * 3, c = idx[t * 3 + 2]! * 3;
    const e1x = pos[b]! - pos[a]!, e1y = pos[b + 1]! - pos[a + 1]!, e1z = pos[b + 2]! - pos[a + 2]!;
    const e2x = pos[c]! - pos[a]!, e2y = pos[c + 1]! - pos[a + 1]!, e2z = pos[c + 2]! - pos[a + 2]!;
    total += 0.5 * Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x);
    cum[t] = total;
  }

  const out: Sample[] = [];
  const grid = new Map<number, number[]>();
  const key = (ix: number, iy: number, iz: number): number => ((ix + 512) << 20) | ((iy + 512) << 10) | (iz + 512);

  for (let n = 0; n < candidates; n++) {
    const target = rng.next() * total;
    let lo = 0, hi = triCount - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid]! < target) lo = mid + 1;
      else hi = mid;
    }
    const a = idx[lo * 3]! * 3, b = idx[lo * 3 + 1]! * 3, c = idx[lo * 3 + 2]! * 3;
    let u = rng.next(), v = rng.next();
    if (u + v > 1) {
      u = 1 - u;
      v = 1 - v;
    }
    const w = 1 - u - v;
    const x = pos[a]! * w + pos[b]! * u + pos[c]! * v;
    const y = pos[a + 1]! * w + pos[b + 1]! * u + pos[c + 1]! * v;
    const z = pos[a + 2]! * w + pos[b + 2]! * u + pos[c + 2]! * v;
    const r = radiusAt(x, y, z);
    if (r <= 0) continue;

    const ix = Math.floor(x / cell), iy = Math.floor(y / cell), iz = Math.floor(z / cell);
    const reach = Math.ceil(r / cell);
    let ok = true;
    for (let dx = -reach; dx <= reach && ok; dx++) {
      for (let dy = -reach; dy <= reach && ok; dy++) {
        for (let dz = -reach; dz <= reach && ok; dz++) {
          const bucket = grid.get(key(ix + dx, iy + dy, iz + dz));
          if (!bucket) continue;
          for (const j of bucket) {
            const s = out[j]!;
            const lim = 0.5 * (r + s.r);
            const ddx = s.x - x, ddy = s.y - y, ddz = s.z - z;
            if (ddx * ddx + ddy * ddy + ddz * ddz < lim * lim) {
              ok = false;
              break;
            }
          }
        }
      }
    }
    if (!ok) continue;

    const k = key(ix, iy, iz);
    const bucket = grid.get(k);
    if (bucket) bucket.push(out.length);
    else grid.set(k, [out.length]);
    out.push({
      x, y, z,
      nx: nor[a]! * w + nor[b]! * u + nor[c]! * v,
      ny: nor[a + 1]! * w + nor[b + 1]! * u + nor[c + 1]! * v,
      nz: nor[a + 2]! * w + nor[b + 2]! * u + nor[c + 2]! * v,
      r,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Body
// ---------------------------------------------------------------------------

const KNEE: Vec3 = [0.027, -0.060, 0.004];
/** The neck is drawn in: the head rides low and ahead of the shoulders, as on a bird at rest. */
const HEAD_PIVOT: Vec3 = [0, 0.074, 0.102];
const SHOULDER: Vec3 = [0.040, 0.030, 0.022];
const TAIL_PIVOT: Vec3 = [0, 0.008, -0.108];
/** The head is modelled a little small for the body; scaled about the neck pivot. */
const HEAD_SCALE = 1.06;

/**
 * The same shapes as `sdEllipsoid` and `sdCapsule` with everything that does not depend on the
 * point worked out once. The skin's SDF is sampled at every node of a fine grid, and this is
 * what keeps that affordable.
 */
function ellipsoid(cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, pitch = 0): Sdf {
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const ix = 1 / rx, iy = 1 / ry, iz = 1 / rz;
  const inner = -Math.min(rx, ry, rz);
  return (x, y, z) => {
    const dy = y - cy, dz = z - cz;
    const px = (x - cx) * ix, py = (dy * cp + dz * sp) * iy, pz = (-dy * sp + dz * cp) * iz;
    const k0 = Math.sqrt(px * px + py * py + pz * pz);
    if (k0 < 1e-6) return inner;
    const qx = px * ix, qy = py * iy, qz = pz * iz;
    return (k0 * (k0 - 1)) / Math.max(Math.sqrt(qx * qx + qy * qy + qz * qz), 1e-6);
  };
}

function capsule(ax: number, ay: number, az: number, bx: number, by: number, bz: number, rA: number, rB: number): Sdf {
  const bax = bx - ax, bay = by - ay, baz = bz - az;
  const inv = 1 / Math.max(bax * bax + bay * bay + baz * baz, 1e-8);
  return (x, y, z) => {
    const pax = x - ax, pay = y - ay, paz = z - az;
    const h = clamp((pax * bax + pay * bay + paz * baz) * inv, 0, 1);
    const qx = pax - bax * h, qy = pay - bay * h, qz = paz - baz * h;
    return Math.sqrt(qx * qx + qy * qy + qz * qz) - (rA + (rB - rA) * h);
  };
}

const bodySdf: Sdf = (() => {
  // Deep round breast and crop: the plump front a resting pigeon carries.
  const breast = ellipsoid(0, 0.004, 0.036, 0.068, 0.062, 0.078, -0.22);
  const crop = ellipsoid(0, 0.040, 0.066, 0.061, 0.054, 0.055, -0.42);
  // Mantle and rump, then a broad flat wedge that carries the tail: the body tapers into the fan
  // instead of ending in a stalk.
  const mantle = ellipsoid(0, 0.030, -0.020, 0.060, 0.058, 0.090, 0.08);
  const rump = ellipsoid(0, 0.014, -0.080, 0.052, 0.046, 0.070, 0.18);
  const tailRoot = ellipsoid(0, 0.008, -0.112, 0.046, 0.027, 0.048, 0.10);
  // Short thick neck swelling out of the head into the shoulders.
  const neck = capsule(0, 0.026, 0.066, 0, HEAD_PIVOT[1] - 0.002, HEAD_PIVOT[2] - 0.008, 0.055, 0.029);
  const shoulder = ellipsoid(0.044, 0.025, 0.022, 0.022, 0.020, 0.036);
  // Feathered thighs: tufts that run out of the belly and hide the knee.
  const thigh = capsule(0.027, -0.030, -0.006, KNEE[0], KNEE[1] - 0.004, KNEE[2], 0.024, 0.0115);
  return (x, y, z) => {
    const ax = Math.abs(x);
    let d = smin(breast(x, y, z), crop(x, y, z), 0.030);
    d = smin(d, mantle(x, y, z), 0.030);
    d = smin(d, rump(x, y, z), 0.026);
    d = smin(d, tailRoot(x, y, z), 0.026);
    d = smin(d, neck(x, y, z), 0.026);
    d = smin(d, shoulder(ax, y, z), 0.018);
    return smin(d, thigh(ax, y, z), 0.022);
  };
})();

function bodyBaseColor(y: number, z: number): RGB {
  const dorsal = smoothstep(-0.018, 0.03, y);
  let c = mix3(C_BELLY, C_BACK, dorsal);
  c = mix3(c, C_BREAST, smoothstep(0.02, 0.07, z) * (1 - smoothstep(0.035, 0.075, y)));
  c = mix3(c, C_RUMP, smoothstep(-0.055, -0.10, z) * dorsal);
  return c;
}

// ---------------------------------------------------------------------------
// Head (head space: origin at the neck pivot)
// ---------------------------------------------------------------------------

const EYE: Vec3 = [0.0222, 0.0196, 0.0175];
const EYE_YAW = Math.PI * 0.5 - 0.34;
/** Radius of the visible eye; the socket and the lid ring are sized from it. */
const EYE_R = 0.0080;

/** The head without its eye sockets, which are cut after it is joined to the body. */
const headSolidSdf: Sdf = (() => {
  const skull = ellipsoid(0, 0.0195, 0.002, 0.0275, 0.0262, 0.0335, 0.14);
  const forehead = ellipsoid(0, 0.0148, 0.0245, 0.0185, 0.0170, 0.0228, 0.35);
  const cheeks = ellipsoid(0, 0.006, 0.014, 0.0245, 0.0185, 0.0245);
  // Throat and nape, running down into the neck.
  const throat = capsule(0, 0.006, -0.002, 0, -0.022, -0.002, 0.0255, 0.0245);
  const brow = ellipsoid(0.019, 0.0236, 0.0180, 0.0085, 0.0055, 0.0125);
  return (x, y, z) => {
    let d = smin(skull(x, y, z), forehead(x, y, z), 0.013);
    d = smin(d, cheeks(x, y, z), 0.015);
    d = smin(d, throat(x, y, z), 0.015);
    return smin(d, brow(Math.abs(x), y, z), 0.0065);
  };
})();

// ---------------------------------------------------------------------------
// Coat: body, neck and head as one skin (bird space, head at rest)
//
// The plumage is carried by the skin's material, which needs to know, at every point, which way
// the feathers run and how far along the bird the point is. Both come from one curved axis from
// bill to tail: `eta` is the distance along it, `phi` the angle round it (0 on the back). Lines
// of constant `phi` are the feather flow. The coordinates are stored per vertex at rest, so the
// pattern stays put when the neck is posed.
// ---------------------------------------------------------------------------

const COAT_BAND = 0.022;

const coatSdf: Sdf = (() => {
  // Loose shapes round the whole bird and inside its trunk. Grid nodes well outside the one or
  // inside the other only need a sign, which spares them the full field. The exact field is
  // kept to COAT_BAND from the surface and eased into the hull, because a jump reads as a wall.
  const hullBody = capsule(0, 0.004, 0.046, 0, -0.002, -0.118, 0.078, 0.050);
  const hullNeck = capsule(0, 0.030, 0.066, 0, HEAD_PIVOT[1] + 0.026, HEAD_PIVOT[2] + 0.012, 0.066, 0.050);
  const core = capsule(0, 0.004, 0.040, 0, 0.006, -0.050, 0.034, 0.030);
  return (x, y, z) => {
    const hull = Math.min(hullBody(x, y, z), hullNeck(x, y, z));
    const ease = (hull - COAT_BAND) / 0.008;
    if (ease >= 1) return hull;
    const inside = core(x, y, z);
    if (inside < -COAT_BAND) return inside;
    let d = bodySdf(x, y, z);
    if (y > HEAD_PIVOT[1] - 0.075) {
      const hx = x / HEAD_SCALE, hy = (y - HEAD_PIVOT[1]) / HEAD_SCALE, hz = (z - HEAD_PIVOT[2]) / HEAD_SCALE;
      d = smin(d, headSolidSdf(hx, hy, hz) * HEAD_SCALE, 0.016);
      d = smax(d, -sdSphere(Math.abs(hx), hy, hz, 0.0240, EYE[1], EYE[2], EYE_R * 1.14) * HEAD_SCALE, 0.0034 * HEAD_SCALE);
    }
    return ease > 0 ? lerp(d, hull, ease) : d;
  };
})();

interface CoatAxis {
  y: Float32Array; z: Float32Array;
  ty: Float32Array; tz: Float32Array;
  eta: Float32Array;
}

/** The axis the feather tracts follow: bill, crown, down the neck, through the body to the tail. */
const COAT_AXIS: CoatAxis = (() => {
  const knots: readonly (readonly [number, number])[] = [
    [HEAD_PIVOT[1] + 0.010, HEAD_PIVOT[2] + 0.085], [HEAD_PIVOT[1] + 0.022, HEAD_PIVOT[2] + 0.004], [0.040, 0.050], [0.010, -0.004], [0.000, -0.078], [-0.006, -0.142],
  ];
  const step = 0.005;
  const ys: number[] = [], zs: number[] = [];
  for (let k = 0; k < knots.length - 1; k++) {
    const a = knots[k]!, b = knots[k + 1]!;
    const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let i = 0; i < n; i++) {
      ys.push(lerp(a[0], b[0], i / n));
      zs.push(lerp(a[1], b[1], i / n));
    }
  }
  ys.push(knots[knots.length - 1]![0]);
  zs.push(knots[knots.length - 1]![1]);
  // Round the corners of the polyline.
  for (let pass = 0; pass < 8; pass++) {
    for (let i = 1; i < ys.length - 1; i++) {
      ys[i] = 0.5 * ys[i]! + 0.25 * (ys[i - 1]! + ys[i + 1]!);
      zs[i] = 0.5 * zs[i]! + 0.25 * (zs[i - 1]! + zs[i + 1]!);
    }
  }
  const n = ys.length;
  const axis: CoatAxis = { y: new Float32Array(ys), z: new Float32Array(zs), ty: new Float32Array(n), tz: new Float32Array(n), eta: new Float32Array(n) };
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    const dy = ys[b]! - ys[a]!, dz = zs[b]! - zs[a]!;
    const l = Math.hypot(dy, dz) || 1;
    axis.ty[i] = dy / l;
    axis.tz[i] = dz / l;
    if (i > 0) axis.eta[i] = axis.eta[i - 1]! + Math.hypot(ys[i]! - ys[i - 1]!, zs[i]! - zs[i - 1]!);
  }
  return axis;
})();

interface CoatCoord {
  /** Metres along the axis from the bill. */
  eta: number;
  cosPhi: number;
  sinPhi: number;
  /** Distance from the axis. */
  rho: number;
}

/**
 * Feather coordinates of a point. The axis point is a soft nearest point (every sample weighted
 * by how little farther it is than the nearest), which keeps the coordinates smooth on the
 * inside of the bends at throat and nape, where a true nearest point would jump.
 */
function coatCoord(x: number, y: number, z: number, out: CoatCoord): CoatCoord {
  const ax = COAT_AXIS;
  const n = ax.y.length;
  const dist = coatCoordDist;
  let dmin = Infinity;
  for (let i = 0; i < n; i++) {
    const dy = y - ax.y[i]!, dz = z - ax.z[i]!;
    const d = Math.sqrt(x * x + dy * dy + dz * dz);
    dist[i] = d;
    if (d < dmin) dmin = d;
  }
  let sw = 0, se = 0, sy = 0, sz = 0, sty = 0, stz = 0;
  for (let i = 0; i < n; i++) {
    const e = (dist[i]! - dmin) * 90;
    if (e > 9) continue;
    const w = Math.exp(-e);
    sw += w;
    se += w * ax.eta[i]!;
    sy += w * ax.y[i]!;
    sz += w * ax.z[i]!;
    sty += w * ax.ty[i]!;
    stz += w * ax.tz[i]!;
  }
  const tl = Math.hypot(sty, stz) || 1;
  const ty = sty / tl, tz = stz / tl;
  const ry = y - sy / sw, rz = z - sz / sw;
  // Radial part toward the bird's back: the axis tangent turned a quarter turn in the YZ plane.
  const u = ry * -tz + rz * ty;
  const rho = Math.hypot(x, u) || 1e-6;
  out.eta = se / sw;
  out.cosPhi = u / rho;
  out.sinPhi = x / rho;
  out.rho = rho;
  return out;
}
const coatCoordDist = new Float32Array(COAT_AXIS.y.length);

/** Length of the coat axis, bill to tail: the plumage sheet spans it top to bottom. */
export const COAT_LENGTH = COAT_AXIS.eta[COAT_AXIS.eta.length - 1]!;

/**
 * sRGB grey the plumage sheet of the skin is painted around (materials.ts). The skin's vertex
 * colours are divided by it, so sheet times vertex colour gives the palette.
 */
export const PLUMAGE_SHEET_GREY = 232;
const SHEET_TONE = srgb(PLUMAGE_SHEET_GREY, PLUMAGE_SHEET_GREY, PLUMAGE_SHEET_GREY)[0];

/** Where the collar's bands set in and give out: along the axis in metres, and round it as `cosPhi`. */
const COLLAR = { green: [0.080, 0.096, 0.116, 0.146], violet: [0.110, 0.136, 0.150, 0.186], napeFrom: 0.0, napeTo: 0.75, violetSide: [0.3, 0.9], nape: 0.7, throat: 0.45 } as const;

/**
 * The iridescent collar, `eta` metres along the coat axis and at `cosPhi` round it (1 on the
 * spine, -1 on the throat), as two soft masks with no edge anywhere. `green` is a band right
 * under the cheek that runs round the throat and both sides of the neck and gives out toward
 * the nape; `violet` takes over below it across the crop and breast, and on the nape.
 */
export function collarAt(eta: number, cosPhi: number): { green: number; violet: number } {
  const front = 1 - smoothstep(COLLAR.napeFrom, COLLAR.napeTo, cosPhi);
  const green = smoothstep(COLLAR.green[0], COLLAR.green[1], eta) * (1 - smoothstep(COLLAR.green[2], COLLAR.green[3], eta)) * front * lerp(COLLAR.throat, 1, smoothstep(-1, -0.5, cosPhi));
  const below = smoothstep(COLLAR.violet[0], COLLAR.violet[1], eta) * (1 - smoothstep(COLLAR.violet[2], COLLAR.violet[3], eta)) * (1 - smoothstep(COLLAR.violetSide[0], COLLAR.violetSide[1], cosPhi));
  const nape = smoothstep(COLLAR.green[1], COLLAR.green[2], eta) * (1 - smoothstep(COLLAR.green[2], COLLAR.violet[2], eta)) * (1 - front) * COLLAR.nape;
  return { green, violet: Math.max(below, nape) };
}
/** How far a rest point follows the head (1) rather than the body (0): measured up and forward along the drawn-in neck. */
function headWeight(y: number, z: number): number {
  return smoothstep(-0.020, 0.012, (y - HEAD_PIVOT[1]) * 0.9 + (z - HEAD_PIVOT[2]) * 0.44);
}

function coatColor(x: number, y: number, z: number, c: CoatCoord): RGB {
  // Face, in head space: a faint dark line from the gape to the eye, and a soft shade under the brow.
  const hx = Math.abs(x) / HEAD_SCALE, hy = (y - HEAD_PIVOT[1]) / HEAD_SCALE, hz = (z - HEAD_PIVOT[2]) / HEAD_SCALE;
  const loreT = clamp(((hz - 0.036) * -0.011 + (hy - 0.0100) * 0.0075) / (0.011 * 0.011 + 0.0075 * 0.0075), 0, 1);
  const lore = Math.exp(-((Math.hypot(hz - 0.036 + 0.011 * loreT, hy - 0.0100 - 0.0075 * loreT) / 0.0027) ** 2)) * smoothstep(0.004, 0.012, hx);
  const brow = Math.exp(-(((hy - 0.0245) / 0.004) ** 2) - ((hz - 0.019) / 0.011) ** 2) * smoothstep(0.012, 0.019, hx);
  const crown = mix3(C_HEAD, C_CROWN, smoothstep(0.2, 0.9, c.cosPhi) * smoothstep(0.03, 0.06, c.eta));
  const head = mul3(mix3(crown, C_LORE, 0.85 * lore), 1 - 0.26 * brow);
  const base = mix3(head, bodyBaseColor(y, z), smoothstep(0.095, 0.130, c.eta));
  const collar = collarAt(c.eta, c.cosPhi);
  return mix3(mix3(base, C_COLLAR_VIOLET, 0.75 * collar.violet), C_COLLAR_GREEN, 0.92 * collar.green);
}
interface CoatFrame {
  /** Unit feather direction: along the line of constant `phi` in the tangent plane, heading down the axis. */
  flow: [number, number, number];
}

/** Feather direction at a surface point, as the material's strokes run. Leaves the point's coordinates in `c`. */
function coatFrame(x: number, y: number, z: number, n: readonly number[], c: CoatCoord): CoatFrame {
  const h = 0.0015;
  coatCoord(x, y, z, c);
  const e0 = c.eta, c0 = c.cosPhi, s0 = c.sinPhi, r0 = c.rho;
  const g: [number, number, number] = [0, 0, 0], ge: [number, number, number] = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    coatCoord(x + (k === 0 ? h : 0), y + (k === 1 ? h : 0), z + (k === 2 ? h : 0), c);
    g[k] = (c0 * (c.sinPhi - s0) - s0 * (c.cosPhi - c0)) / h;
    ge[k] = (c.eta - e0) / h;
  }
  c.eta = e0;
  c.cosPhi = c0;
  c.sinPhi = s0;
  c.rho = r0;
  const fx = n[1]! * g[2] - n[2]! * g[1], fy = n[2]! * g[0] - n[0]! * g[2], fz = n[0]! * g[1] - n[1]! * g[0];
  const l = (Math.hypot(fx, fy, fz) || 1) * (fx * ge[0] + fy * ge[1] + fz * ge[2] < 0 ? -1 : 1);
  return { flow: [fx / l, fy / l, fz / l] };
}

/** A coat layer the rig poses each frame: rest shape, how far each vertex follows the head, output. */
interface CoatLayer {
  id: string;
  mesh: MeshData;
  rest: { positions: Float32Array; normals: Float32Array };
  weight: Float32Array;
  /** Vertices with any head weight; the others never move. */
  moving: Uint32Array;
  out: { positions: Float32Array; normals: Float32Array };
}

function finishCoatLayer(id: string, mesh: MeshData, weight: Float32Array): CoatLayer {
  const moving: number[] = [];
  for (let i = 0; i < weight.length; i++) if (weight[i]! > 0) moving.push(i);
  return {
    id,
    mesh,
    rest: { positions: mesh.positions.slice(), normals: mesh.normals.slice() },
    weight,
    moving: new Uint32Array(moving),
    out: { positions: mesh.positions.slice(), normals: mesh.normals.slice() },
  };
}

const NECK_STEPS = 8;

/**
 * Turns the head on the neck. The head's rotation is spread down the neck by weight; rotating
 * by a share of the angles (rather than blending end positions) keeps the neck's girth.
 */
function poseCoat(
  layers: readonly CoatLayer[],
  pose: Pick<PigeonPoseParams, 'headYaw' | 'headPitch' | 'headRoll' | 'neckStretch' | 'bodyLean'>,
): RigVertexEdit[] {
  // The mesh is drawn through the leaning body's shear, which the head must not take: each step
  // blends the shear out and is then expressed in the sheared space.
  const lean = leanMatrix(pose.bodyLean);
  const unlean = mat4.invert(lean);
  const steps: Float32Array[] = [];
  const normalSteps: Float32Array[] = [];
  for (let k = 0; k <= NECK_STEPS; k++) {
    const f = k / NECK_STEPS;
    const shift = mat4.fromTRS([0, 0.007 * pose.neckStretch * f, (0.004 * pose.neckStretch + 0.004 * pose.bodyLean) * f]);
    const turn = mat4.fromTRS(null, [pose.headPitch * f, pose.headYaw * f, pose.headRoll * f]);
    const step = mat4.multiply(unlean, mat4.multiply(shift, mat4.multiply(leanMatrix(pose.bodyLean * (1 - f)), turn)));
    steps.push(step);
    normalSteps.push(mat4.invert(step));
  }
  const px = HEAD_PIVOT[0], py = HEAD_PIVOT[1], pz = HEAD_PIVOT[2];
  for (const layer of layers) {
    const rp = layer.rest.positions, rn = layer.rest.normals;
    const op = layer.out.positions, on = layer.out.normals;
    for (const i of layer.moving) {
      const a = layer.weight[i]! * NECK_STEPS;
      const k = Math.min(NECK_STEPS - 1, Math.floor(a));
      const t = a - k;
      const m0 = steps[k]!, m1 = steps[k + 1]!;
      const n0 = normalSteps[k]!, n1 = normalSteps[k + 1]!;
      const o = i * 3;
      const x = rp[o]! - px, y = rp[o + 1]! - py, z = rp[o + 2]! - pz;
      const nx = rn[o]!, ny = rn[o + 1]!, nz = rn[o + 2]!;
      for (let c = 0; c < 3; c++) {
        const mx = lerp(m0[c]!, m1[c]!, t), my = lerp(m0[4 + c]!, m1[4 + c]!, t), mz = lerp(m0[8 + c]!, m1[8 + c]!, t);
        op[o + c] = mx * x + my * y + mz * z + lerp(m0[12 + c]!, m1[12 + c]!, t) + HEAD_PIVOT[c]!;
        // Row c of the inverse is column c of the inverse transpose.
        on[o + c] = lerp(n0[c * 4]!, n1[c * 4]!, t) * nx + lerp(n0[c * 4 + 1]!, n1[c * 4 + 1]!, t) * ny + lerp(n0[c * 4 + 2]!, n1[c * 4 + 2]!, t) * nz;
      }
    }
  }
  return layers.map((layer) => ({ id: layer.id, ...layer.out }));
}

const COAT_RES = [72, 84, 118] as const;

/**
 * The skin: one surface from crown to tail root. Its plumage is a painted sheet (materials.ts)
 * wrapped round the coat axis: `u` is the angle round it, `v` the way along it, and the vertex
 * colour carries the palette. Where the angle wraps under the belly the vertices are doubled,
 * one copy a whole turn on, so no triangle runs backwards across the sheet.
 */
function buildCoatSkin(): { raw: MeshData; layer: CoatLayer } {
  const raw = geom.sdfMesh(coatSdf, {
    bounds: [-0.098, -0.090, -0.165, 0.098, 0.136, 0.166],
    resolution: COAT_RES,
    projectToSurface: true,
    aoRadius: null,
  });
  const P = raw.positions, N = raw.normals;
  const pos = Array.from(P), nor = Array.from(N);
  const uv: number[] = [], col: number[] = [], weight: number[] = [];
  const c: CoatCoord = { eta: 0, cosPhi: 1, sinPhi: 0, rho: 1 };
  // Occlusion is probed no farther out than the exact field reaches.
  const probe = COAT_BAND * 0.5;
  for (let i = 0; i < raw.vertexCount; i++) {
    const x = P[i * 3]!, y = P[i * 3 + 1]!, z = P[i * 3 + 2]!;
    coatCoord(x, y, z, c);
    uv.push(Math.atan2(c.sinPhi, c.cosPhi) / (2 * Math.PI) + 0.5, c.eta / COAT_LENGTH);
    // Soft shade in the folds (under the chin, round the thighs), which the sheet knows nothing about.
    const open = smoothstep(0.2, 1, coatSdf(x + N[i * 3]! * probe, y + N[i * 3 + 1]! * probe, z + N[i * 3 + 2]! * probe) / probe);
    const rgb = mul3(coatColor(x, y, z, c), lerp(0.7, 1, open) / SHEET_TONE);
    col.push(rgb[0], rgb[1], rgb[2]);
    weight.push(headWeight(y, z));
  }
  const indices = raw.indices.slice();
  const twin = new Map<number, number>();
  for (let t = 0; t < indices.length; t += 3) {
    const u0 = uv[indices[t]! * 2]!, u1 = uv[indices[t + 1]! * 2]!, u2 = uv[indices[t + 2]! * 2]!;
    if (Math.max(u0, u1, u2) - Math.min(u0, u1, u2) < 0.5) continue;
    for (let k = 0; k < 3; k++) {
      const i = indices[t + k]!;
      if (uv[i * 2]! >= 0.5) continue;
      let j = twin.get(i);
      if (j === undefined) {
        j = pos.length / 3;
        twin.set(i, j);
        pos.push(pos[i * 3]!, pos[i * 3 + 1]!, pos[i * 3 + 2]!);
        nor.push(nor[i * 3]!, nor[i * 3 + 1]!, nor[i * 3 + 2]!);
        uv.push(uv[i * 2]! + 1, uv[i * 2 + 1]!);
        col.push(col[i * 3]!, col[i * 3 + 1]!, col[i * 3 + 2]!);
        weight.push(weight[i]!);
      }
      indices[t + k] = j;
    }
  }
  const mesh = geom.raw({
    positions: new Float32Array(pos),
    normals: new Float32Array(nor),
    uvs: new Float32Array(uv),
    colors: new Float32Array(col),
    indices,
  });
  return { raw, layer: finishCoatLayer(PIGEON_PART_IDS.body, mesh, new Float32Array(weight)) };
}
/** 0..1 on the feathered thighs. */
function thighMask(x: number, y: number, z: number): number {
  return 1 - smoothstep(0.018, 0.030, sdCapsule(Math.abs(x), y, z, 0.027, -0.030, -0.006, KNEE[0], KNEE[1] - 0.004, KNEE[2], 0, 0));
}

/**
 * Thigh feathering: small soft-edged cards of separate hair-like strands that hang from the thigh
 * tufts down over the leg joint, tips lifted off the skin. They are shaded with the skin's own
 * normal and colour, so they read as the ragged edge of the coat, not as a layer on it.
 */
function buildThighDown(raw: MeshData): CoatLayer {
  const c: CoatCoord = { eta: 0, cosPhi: 1, sinPhi: 0, rho: 1 };
  const samples = scatterOnMesh(raw, 40000, 0.003, (x, y, z) => (thighMask(x, y, z) > 0.05 ? 0.0030 : 0), 5303);
  const rng = createPRNG(5311);
  const mb = new MeshBuilder();
  for (const s of samples) {
    const n = [s.nx, s.ny, s.nz];
    const thigh = thighMask(s.x, s.y, s.z);
    // From the feather flow toward straight down, the further onto the thigh the more.
    const flow = coatFrame(s.x, s.y, s.z, n, c).flow;
    const d = -n[1]!;
    const g = [lerp(flow[0], -n[0]! * d, thigh), lerp(flow[1], -1 - n[1]! * d, thigh), lerp(flow[2], -0.25 - n[2]! * d, thigh)];
    const gl = Math.hypot(g[0]!, g[1]!, g[2]!) || 1;
    const f = [g[0]! / gl, g[1]! / gl, g[2]! / gl];
    const swing = rng.range(-0.22, 0.22);
    const bx = n[1]! * f[2]! - n[2]! * f[1]!, by = n[2]! * f[0]! - n[0]! * f[2]!, bz = n[0]! * f[1]! - n[1]! * f[0]!;
    const dx = f[0]! + bx * swing, dy = f[1]! + by * swing, dz = f[2]! + bz * swing;
    const len = s.r * lerp(2.4, 6.0, thigh) * rng.range(0.85, 1.2);
    const hw = s.r * lerp(1.05, 1.25, thigh);
    const lift = lerp(0.14, 0.42, thigh);
    const col = mul3(mix3(coatColor(s.x, s.y, s.z, c), C_BELLY, thigh * 0.5), rng.range(0.95, 1.05));
    const base = mb.count;
    const mirror = rng.next() < 0.5 ? 1 : 0;
    for (let k = 0; k < 3; k++) {
      const t = k * 0.5;
      const rise = 0.0004 + len * lift * t * t;
      const cx = s.x + dx * len * t + n[0]! * rise, cy = s.y + dy * len * t + n[1]! * rise, cz = s.z + dz * len * t + n[2]! * rise;
      for (let j = -1; j <= 1; j += 2) {
        mb.vert(cx + bx * hw * j, cy + by * hw * j, cz + bz * hw * j, n[0]!, n[1]!, n[2]!, mirror ? (1 - j) * 0.5 : (j + 1) * 0.5, t, col);
      }
    }
    mb.quad(base, base + 1, base + 3, base + 2);
    mb.quad(base + 2, base + 3, base + 5, base + 4);
  }
  // Below the neck throughout: no vertex follows the head.
  return finishCoatLayer(PIGEON_PART_IDS.plumage, mb.build(), new Float32Array(mb.count));
}

/** The body plumage: the skin and the thigh tufts, posed together by `poseCoat`. */
function buildBodyPlumage(): CoatLayer[] {
  const skin = buildCoatSkin();
  return [skin.layer, buildThighDown(skin.raw)];
}

/**
 * Slim bill: the upper mandible follows a gently down-curved culmen to a small hooked tip that
 * closes over the shorter lower mandible.
 */
function buildBill(): MeshData {
  const sdf: Sdf = (x, y, z) => {
    let upper = sdCapsule(x, y, z, 0, 0.0116, 0.034, 0, 0.0104, 0.054, 0.0068, 0.0052);
    upper = smin(upper, sdCapsule(x, y, z, 0, 0.0104, 0.054, 0, 0.0076, 0.069, 0.0052, 0.0032), 0.002);
    upper = smin(upper, sdCapsule(x, y, z, 0, 0.0076, 0.069, 0, 0.0034, 0.0765, 0.0032, 0.0013), 0.0015);
    const lower = sdCapsule(x, y, z, 0, 0.0058, 0.034, 0, 0.0030, 0.0705, 0.0050, 0.0015);
    return Math.min(upper, lower);
  };
  const mesh = geom.sdfMesh(sdf, {
    bounds: [-0.010, -0.002, 0.026, 0.010, 0.020, 0.082],
    resolution: [18, 20, 50],
    projectToSurface: true,
    aoSteps: 2,
  });
  // Dark horn, a shade paler toward the tip and along the cutting edge where the mandibles meet.
  return geom.transformMesh(tintMesh(mesh, (_x, y, z) => {
    const edge = 1 - smoothstep(0.0006, 0.0022, Math.abs(y - lerp(0.0088, 0.0046, smoothstep(0.034, 0.072, z))));
    return mix3(mix3(C_BILL, C_BILL_TIP, smoothstep(0.058, 0.077, z) * 0.8), C_BILL_TIP, edge * 0.25);
  }), BILL_DROOP);
}
/** The bill is modelled level and then set pointing down from the face, turned about its root; the cere goes with it. */
const BILL_DROOP = mat4.multiply(mat4.fromTRS([0, 0.010, 0.030], [0.30, 0, 0]), mat4.fromTRS([0, -0.010, -0.030]));

/** Chalk-white cere: two round swellings side by side on the base of the upper mandible, with a cleft between them, joined low down in front. */
function buildCere(): MeshData {
  const sdf: Sdf = (x, y, z) => {
    const lobe = sdEllipsoid(Math.abs(x), y, z, 0.0044, 0.0172, 0.0440, 0.0049, 0.0050, 0.0084, 0.22);
    const front = sdEllipsoid(x, y, z, 0, 0.0140, 0.0510, 0.0048, 0.0032, 0.0052, 0.22);
    return smin(lobe, front, 0.0016);
  };
  const mesh = geom.sdfMesh(sdf, {
    bounds: [-0.014, 0.007, 0.031, 0.014, 0.027, 0.062],
    resolution: [36, 26, 36],
    projectToSurface: true,
    aoSteps: 2,
  });
  // A shade greyer where it meets the bill.
  return geom.transformMesh(tintMesh(mesh, (_x, y) => mul3(C_WHITE, lerp(0.8, 1, smoothstep(0.0128, 0.0160, y)))), BILL_DROOP);
}
function eyePlacement(side: 1 | -1, inset: number): Float32Array {
  return mat4.fromTRS([side * (EYE[0] - inset), EYE[1], EYE[2]], [0, side * EYE_YAW, 0]);
}

/** Bare lid ring: one thin pale line round the eye. */
function buildEyeRing(side: 1 | -1): MeshData {
  const mb = new MeshBuilder();
  const around = 48, tube = 6, r = 0.00075;
  for (let i = 0; i <= around; i++) {
    const a = (i / around) * Math.PI * 2;
    for (let j = 0; j <= tube; j++) {
      const b = (j / tube) * Math.PI * 2;
      const rad = EYE_R * 1.02 + Math.cos(b) * r;
      mb.vert(Math.cos(a) * rad, Math.sin(a) * rad, Math.sin(b) * r, Math.cos(a) * Math.cos(b), Math.sin(a) * Math.cos(b), Math.sin(b), i / around, j / tube, C_WHITE);
    }
  }
  for (let i = 0; i < around; i++) {
    for (let j = 0; j < tube; j++) {
      const v = i * (tube + 1) + j;
      mb.quad(v, v + 1, v + tube + 2, v + tube + 1);
    }
  }
  return geom.transformMesh(mb.build(), eyePlacement(side, 0.0004));
}
/** Eye: a spherical cap whose pole carries the iris texture. */
function buildEye(side: 1 | -1): MeshData {
  const r = EYE_R;
  const mb = new MeshBuilder();
  const lat = 14, lon = 24;
  for (let i = 0; i <= lat; i++) {
    const th = (i / lat) * Math.PI * 0.6;
    for (let j = 0; j <= lon; j++) {
      const ph = (j / lon) * Math.PI * 2;
      const lx = Math.sin(th) * Math.cos(ph), ly = Math.sin(th) * Math.sin(ph), lz = Math.cos(th);
      mb.vert(lx * r, ly * r, lz * r * 0.8, lx, ly, lz, 0.5 + lx * 0.5 * side, 0.5 - ly * 0.5, C_WHITE);
    }
  }
  for (let i = 0; i < lat; i++) {
    for (let j = 0; j < lon; j++) {
      const a = i * (lon + 1) + j;
      mb.quad(a, a + 1, a + lon + 2, a + lon + 1);
    }
  }
  return geom.transformMesh(mb.build(), eyePlacement(side, 0.0016));
}

// ---------------------------------------------------------------------------
// Folded wings (both sides in one mesh, bird space)
// ---------------------------------------------------------------------------

/**
 * The idle perch: where index.ts stands the bird beside the scroll, and how it is turned. The lens
 * looks straight down there, so the bird is rolled over until its flank faces up.
 */
export const PIGEON_PERCH = { pos: [0.842, 0.150, -0.313], rot: [-0.30, -1.53, 1.0], scale: 1.40 } as const;
/** Eye of the idle camera (the first of CAMERA_KEYS in index.ts). */
const IDLE_EYE: Vec3 = [0, 3.74, -0.066];
/** The square of the idle view the folded-wing sheet is painted in, in view slopes: centre and half side. */
const IDLE_SHEET = { cx: 0.255, cy: -0.060, half: 0.09 } as const;
const PERCH_MATRIX = mat4.fromTRS(PIGEON_PERCH.pos, PIGEON_PERCH.rot, PIGEON_PERCH.scale);

/**
 * Where a point of the perched bird (bird space) is seen in the idle view, as coordinates of the
 * idle sheet: `u` to the right of the frame, `v` down it. The folded wings and the closed tail
 * are seen only from there, so their plumage is painted as that view shows it.
 */
function idleSheetUV(x: number, y: number, z: number): [number, number] {
  const w = mat4.transformPoint(PERCH_MATRIX, [x, y, z]);
  const d = IDLE_EYE[1] - w[1]!;
  return [
    ((w[0]! - IDLE_EYE[0]) / d - IDLE_SHEET.cx) / (2 * IDLE_SHEET.half) + 0.5,
    ((w[2]! - IDLE_EYE[2]) / d - IDLE_SHEET.cy) / (2 * IDLE_SHEET.half) + 0.5,
  ];
}

/** Direction to the idle lens in bird space. */
const PERCH_LENS: Vec3 = [PERCH_MATRIX[1]! / PIGEON_PERCH.scale, PERCH_MATRIX[5]! / PIGEON_PERCH.scale, PERCH_MATRIX[9]! / PIGEON_PERCH.scale];
/** Metres of bird to one unit of the idle sheet. */
const IDLE_SHEET_METRES = (2 * IDLE_SHEET.half * (IDLE_EYE[1] - PIGEON_PERCH.pos[1])) / PIGEON_PERCH.scale;

export type Curve = readonly (readonly [number, number])[];

/** A smooth curve through `knots` (Catmull-Rom) as a fine polyline; `closed` runs it on round to the first knot. */
export function smoothCurve(knots: Curve, closed = false, steps = 8): Curve {
  const n = knots.length;
  const at = (i: number): readonly [number, number] => knots[closed ? ((i % n) + n) % n : clamp(i, 0, n - 1)]!;
  const out: [number, number][] = [];
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      const f = (a: number, b: number, c: number, d: number): number => 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  if (!closed) out.push([at(n - 1)[0], at(n - 1)[1]]);
  return out;
}

/** Signed distance to a closed polygon in the plane, negative inside. */
function sdPolygon(px: number, py: number, pts: Curve): number {
  let d = Infinity;
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const ax = pts[i]![0], ay = pts[i]![1];
    const ex = pts[j]![0] - ax, ey = pts[j]![1] - ay;
    const wx = px - ax, wy = py - ay;
    const h = clamp((wx * ex + wy * ey) / (ex * ex + ey * ey), 0, 1);
    d = Math.min(d, (wx - ex * h) ** 2 + (wy - ey * h) ** 2);
    if (ay > py !== pts[j]![1] > py && wx < (ex * wy) / ey) inside = !inside;
  }
  return (inside ? -1 : 1) * Math.sqrt(d);
}

/**
 * Outlines as the idle view shows them, in idle-sheet coordinates, read off the mockup: the near
 * wing (shield, bars and primaries, tip to the right), what shows of the far wing over the back
 * (coverts to the left, a slim blade of primaries to the right), and the closed tail with the
 * strip of rump it grows out of, its end three round feather tips.
 */
const NEAR_WING_OUTLINE = smoothCurve([
  [0.354, 0.530], [0.364, 0.475], [0.398, 0.428], [0.440, 0.380], [0.490, 0.350], [0.547, 0.352], [0.596, 0.368], [0.650, 0.380],
  [0.694, 0.392], [0.716, 0.404], [0.760, 0.392], [0.800, 0.378], [0.826, 0.376], [0.814, 0.408], [0.778, 0.448], [0.737, 0.482],
  [0.692, 0.522], [0.650, 0.556], [0.608, 0.590], [0.560, 0.606], [0.508, 0.609], [0.454, 0.614], [0.404, 0.604], [0.372, 0.580],
], true);
const FAR_WING_OUTLINE = smoothCurve([
  [0.436, 0.292], [0.470, 0.280], [0.500, 0.277], [0.550, 0.290], [0.600, 0.303], [0.660, 0.317], [0.730, 0.323], [0.792, 0.327],
  [0.760, 0.340], [0.700, 0.348], [0.640, 0.342], [0.590, 0.330], [0.535, 0.322], [0.480, 0.322], [0.440, 0.318],
], true, 4);
const TAIL_OUTLINE = smoothCurve([
  [0.560, 0.330], [0.640, 0.338], [0.720, 0.345], [0.790, 0.347], [0.832, 0.355], [0.860, 0.371], [0.879, 0.390], [0.884, 0.407],
  [0.879, 0.418], [0.890, 0.426], [0.893, 0.437], [0.884, 0.449], [0.887, 0.459], [0.882, 0.470], [0.868, 0.479], [0.820, 0.482],
  [0.740, 0.484], [0.690, 0.470], [0.620, 0.420], [0.560, 0.380],
], true, 6);
/** The outlines are drawn this far inside the shapes they stand for. */
const OUTLINE_ROUND = 0.004;

/** Distance of an idle-sheet point from the near wing's outline, in sheet units, negative inside. */
export function nearWingEdge(u: number, v: number): number {
  return sdPolygon(u, v, NEAR_WING_OUTLINE) - OUTLINE_ROUND;
}
/** The same for the far wing, which is cut out exactly. */
export const farWingEdge = (u: number, v: number): number => sdPolygon(u, v, FAR_WING_OUTLINE);

/**
 * The fold between the two lobes of the near wing's shield (scapulars above, coverts below), as
 * `v` of the idle sheet at `u`. The shell is grooved along it and the sheet shaded under it.
 */
export const shieldFold = (u: number): number => pl(u, [0.36, 0.385, 0.42, 0.46, 0.50, 0.535, 0.57, 0.60], [0.490, 0.458, 0.444, 0.446, 0.452, 0.446, 0.436, 0.430]);

/**
 * The near wing: a shell lying on the body that runs out behind into a flat blade of primaries
 * over the tail. It is cut to its outline along the idle line of sight, so the view shows exactly
 * the drawn shape. Where it lies on the body the shell comes up out of the skin over a few
 * millimetres instead of ending in a step, which the grid would draw as a saw edge.
 */
const foldedWingSdf: Sdf = (x, y, z) => {
  const [u, v] = idleSheetUV(x, y, z);
  const depth = x * PERCH_LENS[0] + y * PERCH_LENS[1] + z * PERCH_LENS[2];
  // The blade is a flat sheet at the depth of the body's outline: buried in the body forward, it
  // carries the wing wherever the outline runs past the belly and out over the tail.
  const blade = Math.max(Math.abs(depth - 0.014) - 0.003, z - 0.03);
  const edge = nearWingEdge(u, v) * IDLE_SHEET_METRES;
  // Thickest in the middle of each lobe, drawn in along the fold between them.
  const fold = Math.exp(-(((v - shieldFold(u) - 0.004) / 0.012) ** 2)) * smoothstep(0.006, 0.022, -edge) * (1 - smoothstep(0.54, 0.60, u));
  const lift = lerp(-0.0015, 0.0062, smoothstep(-0.008, 0.024, -edge)) - 0.0034 * fold;
  // The shell's own cut stands outside the outline, where it is already under the skin; the
  // rounding where shell and blade join is held under the skin out there too.
  const body = bodySdf(x, y, z);
  const shell = smax(body - lift, edge - 0.007, 0.002);
  const wing = smin(shell, smax(blade, edge, 0.002), 0.012);
  const held = edge > 0 ? Math.max(wing, Math.min(body + 0.0015 * smoothstep(0, 0.004, edge), edge)) : wing;
  return smax(held, -0.01 - depth, 0.004);
};

/** Point of bird space seen at (`u`, `v`) of the idle sheet, `depth` metres toward the lens from the bird's origin. */
function idleSheetPoint(u: number, v: number, depth: number): Vec3 {
  const t = IDLE_EYE[1] - PIGEON_PERCH.pos[1] - depth * PIGEON_PERCH.scale;
  const sx = (u - 0.5) * 2 * IDLE_SHEET.half + IDLE_SHEET.cx, sz = (v - 0.5) * 2 * IDLE_SHEET.half + IDLE_SHEET.cy;
  return mat4.transformPoint(PERCH_INVERSE, [IDLE_EYE[0] + t * sx, IDLE_EYE[1] - t, IDLE_EYE[2] + t * sz]) as Vec3;
}
const PERCH_INVERSE = mat4.invert(PERCH_MATRIX);

/** Triangles of a simple polygon, by clipping ears. */
function triangulate(pts: Curve): number[] {
  const area = pts.reduce((sum, p, i) => sum + p[0] * pts[(i + 1) % pts.length]![1] - pts[(i + 1) % pts.length]![0] * p[1], 0);
  const left = pts.map((_, i) => i);
  const cross = (a: number, b: number, c: number): number =>
    ((pts[b]![0] - pts[a]![0]) * (pts[c]![1] - pts[a]![1]) - (pts[b]![1] - pts[a]![1]) * (pts[c]![0] - pts[a]![0])) * Math.sign(area);
  const out: number[] = [];
  while (left.length > 3) {
    let cut = -1;
    for (let i = 0; i < left.length && cut < 0; i++) {
      const a = left[(i + left.length - 1) % left.length]!, b = left[i]!, c = left[(i + 1) % left.length]!;
      if (cross(a, b, c) <= 0) continue;
      if (left.every((p) => p === a || p === b || p === c || cross(a, b, p) < 0 || cross(b, c, p) < 0 || cross(c, a, p) < 0)) cut = i;
    }
    // A degenerate outline has no ear left: close it with whatever corner comes first.
    if (cut < 0) cut = 0;
    out.push(left[(cut + left.length - 1) % left.length]!, left[cut]!, left[(cut + 1) % left.length]!);
    left.splice(cut, 1);
  }
  out.push(left[0]!, left[1]!, left[2]!);
  return out;
}

/**
 * A flat cut-out square to the idle lens at `depth`: the outline is the geometry's own edge, so
 * it is as smooth as it is drawn. It takes the light as a surface that faces `facing` would.
 */
function buildCutOut(outline: Curve, depth: number, facing: Vec3): MeshData {
  const mb = new MeshBuilder();
  for (const [u, v] of outline) {
    const p = idleSheetPoint(u, v, depth);
    mb.vert(p[0], p[1], p[2], facing[0], facing[1], facing[2], u, v, C_WHITE);
  }
  const tris = triangulate(outline);
  for (let t = 0; t < tris.length; t += 3) mb.tri(tris[t]!, tris[t + 1]!, tris[t + 2]!);
  return mb.build();
}

/**
 * The folded plumage as one mesh, wearing a painted sheet (materials.ts) laid on through the idle
 * view: the near wing's shell, and as flat cut-outs the far wing, lying over the back, and the
 * closed tail, which runs in under the near wing's primaries. The rig keeps the feathered tail
 * drawn in under the rump while these are shown (see `evaluatePigeonRig`).
 */
function buildFoldedWings(): MeshData {
  const raw = geom.sdfMesh(foldedWingSdf, {
    bounds: [-0.100, -0.090, -0.300, 0.100, 0.120, 0.100],
    resolution: [64, 66, 128],
    projectToSurface: true,
    aoSteps: 2,
  });
  const uvs = new Float32Array(raw.vertexCount * 2);
  const P = raw.positions;
  for (let i = 0; i < raw.vertexCount; i++) uvs.set(idleSheetUV(P[i * 3]!, P[i * 3 + 1]!, P[i * 3 + 2]!), i * 2);
  const near = geom.raw({ positions: raw.positions, normals: raw.normals, uvs, colors: raw.colors ?? new Float32Array(raw.vertexCount * 3).fill(1), indices: raw.indices });
  // The tail and rump are lit as the back is, which they carry on from.
  return geom.mergeMeshes([near, buildCutOut(FAR_WING_OUTLINE, FAR_WING_DEPTH, PERCH_LENS), buildCutOut(TAIL_OUTLINE, CLOSED_TAIL_DEPTH, [0, 1, 0])]);
}
/** Depths of the cut-outs toward the idle lens: the far wing clear of the back it lies on, the tail under the near wing's blade. */
const FAR_WING_DEPTH = 0.040;
const CLOSED_TAIL_DEPTH = 0.006;

// ---------------------------------------------------------------------------
// Flight wing: flat rest shape in wing space (origin at the shoulder, +X out along the span,
// +Z toward the leading edge, +Y up), posed per frame by `poseWing`.
// ---------------------------------------------------------------------------

const X_ELBOW = 0.07;
const X_WRIST = 0.15;
const X_HAND_TIP = 0.215;
/** The rest wing is drawn a little small for the body; `poseWing` scales span and thickness, and the chord a little more. */
const WING_SIZE = 1.16;
const WING_CHORD = 1.12;
/** Rise of each tail feather's outer edge: stacks the vanes like louvres. */
const LOUVRE = 0.11;

/** Smooth curve through the knots (Catmull-Rom tangents), flat beyond the ends. */
function curveThrough(x: number, xs: readonly number[], ys: readonly number[]): number {
  const n = xs.length - 1;
  if (x <= xs[0]!) return ys[0]!;
  if (x >= xs[n]!) return ys[n]!;
  let i = 0;
  while (x > xs[i + 1]!) i++;
  const slope = (k: number): number => (ys[Math.min(n, k + 1)]! - ys[Math.max(0, k - 1)]!) / (xs[Math.min(n, k + 1)]! - xs[Math.max(0, k - 1)]!);
  const h = xs[i + 1]! - xs[i]!, t = (x - xs[i]!) / h;
  const t2 = t * t, t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * ys[i]! + (t3 - 2 * t2 + t) * h * slope(i) + (-2 * t3 + 3 * t2) * ys[i + 1]! + (t3 - t2) * h * slope(i + 1);
}

// One unbroken curve from the shoulder to the hand tip, where the leading edge of the outermost
// primary takes it over: the arm thins to that feather's root, so the outline has no step there.
const leadingEdgeZ = (x: number): number =>
  curveThrough(x, [-0.035, 0.03, 0.10, 0.15, 0.19, 0.215, 0.26], [0.012, 0.022, 0.030, 0.033, 0.0305, 0.0275, 0.019]);
const armRadius = (x: number): number =>
  pl(x, [-0.03, 0, 0.07, 0.15, 0.215, 0.232], [0.016, 0.015, 0.0125, 0.0085, 0.002, 0]);
const boneZ = (x: number): number => leadingEdgeZ(x) - 1.5 * armRadius(x);

/** Height of the arm fairing above the feather plane, `c` metres behind the leading edge. */
function armFairing(x: number, c: number): number {
  const r = armRadius(x);
  if (r <= 0 || c < 0) return 0;
  const a = 1.5 * r;
  if (c < a) return r * Math.sqrt(Math.max(0, 1 - ((c - a) / a) ** 2));
  return r * (1 - smoothstep(a, a + 0.055, c));
}

/** Forearm and hand weights of a point at span `x`; the upper arm takes the rest. */
function wingWeights(x: number): [number, number] {
  const fore = smoothstep(X_ELBOW - 0.022, X_ELBOW + 0.022, x);
  const hand = smoothstep(X_WRIST - 0.014, X_WRIST + 0.014, x);
  return [fore - hand, hand];
}

/**
 * One feather of the flight wing, flat in the wing plane: root at (x, z), shaft `ang` radians from
 * straight back toward the wing tip. The rig cuts the wing's outline from these and the materials
 * paint them, so both read the shape from `wingFeatherPoint`.
 */
export interface WingFeather {
  x: number;
  z: number;
  ang: number;
  len: number;
  wid: number;
  /** Share of the width on the leading (outer) vane. */
  lead: number;
  /** Where along the shaft the rounded tip starts. */
  tipStart: number;
  /** 0..1: how far the vane narrows toward the tip (the slotted outer primaries). */
  taper: number;
  /** Rest curve of the shaft in plan, as a fraction of the length (negative trails). */
  curve: number;
  kind: 'tertial' | 'secondary' | 'primary' | 'covert';
  /** Position within its group, 0..1. */
  f: number;
  /** Flight feathers: where along the shaft the tip leaves the wing sheet and is its own blade. */
  slot: number;
}

/** Signed distance of a feather's edge from its shaft at `t`; `sc` -1 is the trailing edge, 1 the leading one. */
function wingFeatherHalfWidth(f: WingFeather, t: number, sc: number): number {
  const tipT = clamp((t - f.tipStart) / (1 - f.tipStart), 0, 1);
  const profile = (0.3 + 0.7 * smoothstep(0, 0.16, t)) * (1 - f.taper * smoothstep(0.48, 0.82, t)) * Math.sqrt(Math.max(0, 1 - tipT * tipT));
  return sc * f.wid * (sc < 0 ? 1 - f.lead : f.lead) * profile;
}

/** Point of a wing feather in the wing plane, as [x, z]. */
export function wingFeatherPoint(f: WingFeather, t: number, sc: number): [number, number] {
  const lat = wingFeatherHalfWidth(f, t, sc) + f.curve * f.len * t * t;
  const along = f.len * t;
  const s = Math.sin(f.ang), c = Math.cos(f.ang);
  return [f.x + s * along + c * lat, f.z - c * along + s * lat];
}

/** Distance of a point of the wing plane behind the leading edge. */
export const wingChordAt = (x: number, z: number): number => leadingEdgeZ(x) - z;

/** The part of the wing plane the painted sheets cover; u runs along x and v from z1 down to z0. */
export const WING_SHEET_RECT = { x0: -0.05, x1: 0.49, z0: -0.22, z1: 0.05 } as const;

export interface WingPlan {
  /** Tertials, secondaries and primaries from the body outward. */
  flight: WingFeather[];
  /** Covert rows from the flight feathers forward to the leading edge, each from the body outward. */
  upperCoverts: WingFeather[][];
  underCoverts: WingFeather[][];
}

const flightRootZ = (x: number): number => boneZ(x) - 0.4 * armRadius(x);
/** Coverts shrink along the hand with the arm they grow on. */
const handScale = (x: number): number => lerp(1, 0.56, smoothstep(X_WRIST - 0.02, X_HAND_TIP, x));

function buildWingPlan(): WingPlan {
  const flight: WingFeather[] = [];
  const quill = (kind: WingFeather['kind'], f: number, x: number, q: Pick<WingFeather, 'ang' | 'len' | 'wid' | 'lead' | 'tipStart' | 'taper' | 'curve' | 'slot'>): void => {
    flight.push({ kind, f, x, z: flightRootZ(x), ...q });
  };
  // The first tertials root inside the flank, so the sheet is feathered right up to the body.
  for (let i = 0; i < 6; i++) {
    const f = i / 5;
    quill('tertial', f, lerp(-0.012, X_ELBOW - 0.006, f), { ang: lerp(-0.30, 0.0, f), len: lerp(0.094, 0.130, f), wid: 0.042, lead: 0.46, tipStart: 0.8, taper: 0, curve: -0.012, slot: 0.8 });
  }
  for (let i = 0; i < 10; i++) {
    const f = i / 9;
    quill('secondary', f, lerp(X_ELBOW + 0.003, X_WRIST - 0.004, f), { ang: lerp(0.03, 0.34, f ** 1.5), len: lerp(0.136, 0.160, f), wid: 0.040, lead: 0.44, tipStart: 0.8, taper: 0, curve: -0.012, slot: 0.8 });
  }
  // The outer primaries are the fingers of the wing tip: the longest feathers, fanned widest,
  // narrowed over their outer half so that the wall shows between them.
  const primaryLen = [0.190, 0.205, 0.220, 0.234, 0.247, 0.257, 0.263, 0.262, 0.250, 0.226];
  const primaryAng = [0.43, 0.52, 0.61, 0.705, 0.805, 0.91, 1.02, 1.135, 1.25, 1.36];
  for (let i = 0; i < 10; i++) {
    const f = i / 9;
    const finger = smoothstep(0.1, 0.55, f);
    quill('primary', f, lerp(X_WRIST + 0.005, X_HAND_TIP, f), {
      ang: primaryAng[i]!,
      len: primaryLen[i]!,
      wid: lerp(0.044, 0.035, f),
      lead: lerp(0.42, 0.34, f),
      tipStart: lerp(0.82, 0.9, finger),
      taper: 0.62 * finger,
      curve: -0.035,
      slot: lerp(0.76, 0.56, finger),
    });
  }

  const rng = createPRNG(4409);
  const row = (index: number, chord: number, len: number, wid: number, pitch: number, hand: number): WingFeather[] => {
    const out: WingFeather[] = [];
    let x = -0.03 + (index % 2) * 0.5 * wid * pitch;
    while (x < X_HAND_TIP - 0.002) {
      const k = handScale(x);
      const lenK = lerp(1, hand, smoothstep(X_WRIST - 0.02, X_WRIST + 0.03, x));
      out.push({
        kind: 'covert',
        f: clamp((x + 0.03) / (X_HAND_TIP + 0.03), 0, 1),
        x,
        z: leadingEdgeZ(x) - chord * k,
        ang: flightAt(flight, x, 'ang') * 0.9 + rng.range(-0.03, 0.03),
        len: len * lenK * rng.range(0.9, 1.1),
        wid: wid * k,
        lead: 0.5,
        tipStart: 0.5,
        taper: 0,
        curve: -0.02,
        slot: 1,
      });
      x += wid * k * pitch * rng.range(0.94, 1.06);
    }
    return out;
  };
  // Upper side: greater, median and lesser coverts and a row of small marginal ones. They are
  // broad and few: at the size the wing is seen, many small ones read as fish scales.
  const upperCoverts = [
    row(0, 0.042, 0.064, 0.036, 0.52, 1.05),
    row(1, 0.027, 0.046, 0.032, 0.52, 0.8),
    row(2, 0.013, 0.034, 0.026, 0.55, 0.7),
    row(3, 0.003, 0.020, 0.018, 0.6, 0.8),
  ];
  // Under side: the lining, in rows that reach about halfway back over the flight feathers.
  const underCoverts = [
    row(0, 0.042, 0.054, 0.040, 0.55, 0.75),
    row(1, 0.027, 0.044, 0.036, 0.55, 0.75),
    row(2, 0.013, 0.034, 0.030, 0.55, 0.75),
    row(3, 0.002, 0.022, 0.020, 0.6, 0.8),
  ];
  return { flight, upperCoverts, underCoverts };
}

/** A property of the flight feathers as a smooth function of span, between their roots. */
function flightAt(flight: readonly WingFeather[], x: number, key: 'ang' | 'len' | 'slot'): number {
  let a = flight[0]!, b = flight[0]!;
  for (const q of flight) {
    if (q.x <= x) a = q;
    b = q;
    if (q.x >= x) break;
  }
  return b.x > a.x ? lerp(a[key], b[key], clamp((x - a.x) / (b.x - a.x), 0, 1)) : a[key];
}

export const WING_PLAN: WingPlan = buildWingPlan();

const FLIGHT_ROWS = 14;
const FLIGHT_COLS = [-1, -0.5, 0, 0.5, 1] as const;

interface FlightFeatherShape {
  rootX: number;
  rootY: number;
  rootZ: number;
  ang: number;
  len: number;
  wid: number;
  lead: number;
  /** Where along the shaft the rounded tip starts. */
  tipStart: number;
  /** 0..1: how far the outer half of the vane narrows toward the tip (the slotted outer primaries). */
  taper: number;
  /** Louvre tilt, signed toward the side that should ride high. */
  tilt: number;
  /** Rest curve of the shaft in plan, as a fraction of the length (negative trails). */
  curve: number;
  /** How far the tip bends per unit of load, as a fraction of the length. */
  flex: number;
  /** Drop of the bottom face below the top one, so each face wins the depth test from its own side. */
  underGap: number;
}

/**
 * One tail feather: a top face in `mb` and a bottom face in `mbUnder` over the same
 * outline, so each side takes its own colours. Aux per vertex: first the
 * feather's place in the fan, -1 to 1; the tail does not use the rest.
 */
function emitFlightFeather(
  mb: MeshBuilder,
  mbUnder: MeshBuilder,
  s: FlightFeatherShape,
  aux0: number,
  aux1: number,
  top: (t: number, u: number) => RGB,
  bottom: (t: number, u: number) => RGB,
): void {
  const ax = Math.sin(s.ang), az = -Math.cos(s.ang);
  const lx = Math.cos(s.ang), lz = Math.sin(s.ang);
  for (const up of [1, -1] as const) {
    const target = up > 0 ? mb : mbUnder;
    addGrid(target, FLIGHT_ROWS, FLIGHT_COLS.length, (r, c, o) => {
      const t = 1 - (1 - r / (FLIGHT_ROWS - 1)) ** 1.35;
      const sc = FLIGHT_COLS[c]!;
      const tipT = clamp((t - s.tipStart) / (1 - s.tipStart), 0, 1);
      const profile = (0.3 + 0.7 * smoothstep(0, 0.16, t)) * (1 - s.taper * smoothstep(0.42, 0.9, t)) * Math.sqrt(Math.max(0, 1 - tipT * tipT));
      const sideW = s.wid * (sc < 0 ? 1 - s.lead : s.lead) * profile;
      const lat = sc * sideW + s.curve * s.len * t * t;
      const along = s.len * t;
      // Shallow camber, a fine raised shaft and a slight rest droop toward the tip.
      const camber = -0.05 * sideW * sc * sc;
      const shaft = Math.exp(-sc * sc * 14) * 0.0007 * (1 - t);
      o.p[0] = s.rootX + ax * along + lx * lat;
      o.p[1] = s.rootY + sc * sideW * s.tilt + camber + shaft - 0.015 * s.len * t * t - (up < 0 ? s.underGap : 0);
      o.p[2] = s.rootZ + az * along + lz * lat;
      o.u = 0.04 + 0.92 * (0.5 + 0.5 * sc);
      o.v = t;
      o.col = up > 0 ? top(t, 0.5 + 0.5 * sc) : bottom(t, 0.5 + 0.5 * sc);
      target.cur = [aux0, aux1, s.flex * s.len * t * t, ax * 2 * s.flex * t, az * 2 * s.flex * t];
    }, up);
  }
}

/** Charcoal band along a feather, soft at both ends. */
function band(t: number, from: number, to: number, soft = 0.07): number {
  return smoothstep(from - soft, from + soft, t) * (1 - smoothstep(to - soft, to + soft, t));
}

interface WingSheet {
  positions: Float32Array;
  normals: Float32Array;
  aux: Float32Array;
  left: MeshData;
  right: MeshData;
  outLeft: { positions: Float32Array; normals: Float32Array };
  outRight: { positions: Float32Array; normals: Float32Array };
}

/**
 * The upper wing and the underwing are separate meshes. The underwing neither casts nor takes
 * shadows and is shaded with the upper side's normals, so it shows the light that falls on the
 * wing from above coming through the vanes.
 */
interface WingRest {
  top: WingSheet;
  under: WingSheet;
}

function finishWingSheet(mb: MeshBuilder): WingSheet {
  const positions = new Float32Array(mb.pos);
  const normals = new Float32Array(mb.nor);
  const uvs = new Float32Array(mb.uv);
  const colors = new Float32Array(mb.col);
  const left = geom.raw({ positions: positions.slice(), normals: normals.slice(), uvs, colors, indices: new Uint32Array(mb.idx) });
  // The right wing is the mirror image, so its triangles wind the other way.
  const flipped = new Uint32Array(mb.idx.length);
  for (let i = 0; i < flipped.length; i += 3) {
    flipped[i] = mb.idx[i]!;
    flipped[i + 1] = mb.idx[i + 2]!;
    flipped[i + 2] = mb.idx[i + 1]!;
  }
  const right = geom.raw({ positions: positions.slice(), normals: normals.slice(), uvs, colors, indices: flipped });
  const out = (): { positions: Float32Array; normals: Float32Array } => ({
    positions: new Float32Array(positions.length),
    normals: new Float32Array(normals.length),
  });
  return { positions, normals, aux: new Float32Array(mb.aux), left, right, outLeft: out(), outRight: out() };
}

/** Rise of a free tip's leading edge over its trailing one: parted fingers stack like louvres. */
const TIP_LOUVRE = 0.10;
/** The hand lies this far under the arm, so its feathers slide under the secondaries when the wrist folds. */
const HAND_DROP = 0.0014;
const TIP_ROWS = 13;

/**
 * The wing is two smooth sheets, an upper and an under one, with every feather painted on them
 * (see `createWingSheetTextures`); feathers as separate cards each took their own light and read
 * as an illustration. The sheets are laid out along the feathers: one row of vertices per shaft
 * line, so a row keeps the bone weights of the feather it follows and the fan closes and opens
 * smoothly when elbow and wrist fold. Past its `slot` each flight feather is a blade of its own,
 * so the tips part and bend separately. Sheets and blades read the same painting through one
 * flat projection of the rest wing, which is why they match where they meet.
 * Aux per vertex: forearm weight, hand weight, flex, and the flex slope (x, z).
 */
function buildWing(): WingRest {
  const mb = new MeshBuilder(5);
  const mbUnder = new MeshBuilder(5);
  const { flight } = WING_PLAN;
  const R = WING_SHEET_RECT;
  const flexOf = (x: number): number => lerp(0.14, 0.34, smoothstep(X_WRIST - 0.02, X_WRIST + 0.04, x));
  // Height of the two skins over the feather plane: the arm is a rounded fairing above, flatter below.
  const skinY = (up: 1 | -1, x: number, z: number): number => {
    const fairing = armFairing(x, leadingEdgeZ(x) - z);
    return up > 0 ? fairing : -0.8 * fairing - 0.0006;
  };

  const last = flight[flight.length - 1]!;
  const xs: number[] = [];
  const SPAN = 84;
  for (let i = 0; i <= SPAN; i++) xs.push(lerp(-0.035, X_HAND_TIP, i / SPAN));
  const ARM = 9, BLADE = 17;
  for (const up of [1, -1] as const) {
    const target = up > 0 ? mb : mbUnder;
    // One more row than there are shaft lines: the leading edge of the outermost primary closes the sheet.
    addGrid(target, xs.length + 1, ARM + BLADE + 1, (r, c, o) => {
      const edge = r === xs.length;
      const x = edge ? last.x : xs[r]!;
      const ang = flightAt(flight, x, 'ang');
      const len = flightAt(flight, x, 'len');
      const t = c <= ARM ? 0 : (flightAt(flight, x, 'slot') * (c - ARM)) / BLADE;
      let px: number, pz: number;
      if (edge && c <= ARM) {
        // Closes the hand tip from the leading edge down to the root of that feather's edge.
        const [ex, ez] = wingFeatherPoint(last, 0, 1);
        px = ex;
        pz = lerp(leadingEdgeZ(ex), ez, (c / ARM) ** 1.5);
      } else if (edge) {
        [px, pz] = wingFeatherPoint(last, t, 1);
      } else if (c <= ARM) {
        px = x;
        pz = lerp(leadingEdgeZ(x), flightRootZ(x), (c / ARM) ** 1.5);
      } else {
        px = x + Math.sin(ang) * len * t;
        pz = flightRootZ(x) - Math.cos(ang) * len * t;
      }
      const [w1, w2] = wingWeights(x);
      const k = flexOf(x);
      o.p[0] = px;
      o.p[1] = skinY(up, px, pz) - 0.015 * len * t * t - HAND_DROP * w2;
      o.p[2] = pz;
      o.u = (px - R.x0) / (R.x1 - R.x0);
      o.v = (R.z1 - pz) / (R.z1 - R.z0);
      o.col = C_WHITE;
      target.cur = [w1, w2, k * len * t * t, Math.sin(ang) * 2 * k * t, -Math.cos(ang) * 2 * k * t];
    }, up);
  }

  // Free tips. Each starts a little way under the sheet and level with it, and takes its louvre
  // tilt as it leaves, so there is no step where the painting passes from sheet to blade.
  const rng = createPRNG(4421);
  for (const q of flight) {
    const [w1, w2] = wingWeights(q.x);
    const k = flexOf(q.x) * rng.range(0.9, 1.1);
    const ax = Math.sin(q.ang), az = -Math.cos(q.ang);
    const t0 = q.slot - 0.1;
    for (const up of [1, -1] as const) {
      const target = up > 0 ? mb : mbUnder;
      addGrid(target, TIP_ROWS, FLIGHT_COLS.length, (r, c, o) => {
        const t = lerp(t0, 1, 1 - (1 - r / (TIP_ROWS - 1)) ** 1.6);
        const sc = FLIGHT_COLS[c]!;
        const [px, pz] = wingFeatherPoint(q, t, sc);
        const free = smoothstep(q.slot - 0.04, q.slot + 0.22, t);
        o.p[0] = px;
        o.p[1] = skinY(up, px, pz) - 0.015 * q.len * t * t - HAND_DROP * w2 - 0.0004 + wingFeatherHalfWidth(q, t, sc) * TIP_LOUVRE * free;
        o.p[2] = pz;
        o.u = (px - R.x0) / (R.x1 - R.x0);
        o.v = (R.z1 - pz) / (R.z1 - R.z0);
        o.col = C_WHITE;
        target.cur = [w1, w2, k * q.len * t * t, ax * 2 * k * t, az * 2 * k * t];
      }, up);
    }
  }

  // The underwing is lit as the upper side is (see `WingRest`), and softly: it keeps only a little
  // of its own relief in its normal.
  const un = mbUnder.nor;
  for (let i = 0; i < un.length; i += 3) {
    const nx = un[i]! * 0.3, ny = un[i + 1]! * 0.3 - 0.7, nz = un[i + 2]! * 0.3;
    const l = Math.hypot(nx, ny, nz);
    un[i] = nx / l;
    un[i + 1] = ny / l;
    un[i + 2] = nz / l;
  }

  return { top: finishWingSheet(mb), under: finishWingSheet(mbUnder) };
}

/** Share of the stroke the wing root follows, and the span (rest metres) over which it hands over to the arm. */
const ROOT_FOLLOW = 0.4;
const ROOT_X0 = -0.01;
const ROOT_X1 = 0.06;

interface WingPose {
  flap: number;
  sweep: number;
  twist: number;
  /** 0 flight .. 1 folded against the body. */
  fold: number;
  handRoll: number;
  load: number;
}

/** Poses the rest wing into bird space. `side` 1 is the left wing, -1 its mirror. */
function poseWing(rest: WingSheet, side: 1 | -1, pose: WingPose, out: { positions: Float32Array; normals: Float32Array }, normalSign: 1 | -1): void {
  const about = (pivot: Vec3, rot: Vec3): Float32Array =>
    mat4.multiply(mat4.fromTRS(pivot, rot), mat4.fromTRS([-pivot[0], -pivot[1], -pivot[2]]));
  // The fold is the wing's Z: upper arm back, forearm forward, hand back again.
  const m0 = mat4.multiply(
    mat4.fromTRS(SHOULDER, [0, 0, pose.flap]),
    mat4.multiply(mat4.fromTRS(null, [0, pose.sweep + 1.15 * pose.fold, 0]), mat4.fromTRS(null, [-pose.twist, 0, 0])),
  );
  const elbow: Vec3 = [X_ELBOW * WING_SIZE, 0, boneZ(X_ELBOW) * WING_CHORD];
  const wrist: Vec3 = [X_WRIST * WING_SIZE, 0, boneZ(X_WRIST) * WING_CHORD];
  const m1 = mat4.multiply(m0, about(elbow, [0, -2.1 * pose.fold, 0]));
  const m2 = mat4.multiply(m1, mat4.multiply(about(wrist, [0, 2.5 * pose.fold, 0]), about(wrist, [0, 0, pose.handRoll])));
  // The innermost feathers belong to the body as much as to the arm: they follow only part of
  // the stroke, so the wing leaves the shoulder in a curve and not at a hinge.
  const mRoot = mat4.multiply(
    mat4.fromTRS(SHOULDER, [0, 0, pose.flap * ROOT_FOLLOW]),
    mat4.multiply(mat4.fromTRS(null, [0, pose.sweep + 1.15 * pose.fold, 0]), mat4.fromTRS(null, [-pose.twist * ROOT_FOLLOW, 0, 0])),
  );

  const P = rest.positions, N = rest.normals, A = rest.aux;
  const oP = out.positions, oN = out.normals;
  const count = P.length / 3;
  const m = new Float32Array(16);
  // All vertices of a feather share their bone weights, so the blended matrix is reused in runs.
  let lastW1 = NaN, lastW2 = NaN, lastRoot = NaN;
  for (let i = 0; i < count; i++) {
    const w1 = A[i * 5]!, w2 = A[i * 5 + 1]!;
    const wRoot = 1 - smoothstep(ROOT_X0, ROOT_X1, P[i * 3]!);
    if (w1 !== lastW1 || w2 !== lastW2 || wRoot !== lastRoot) {
      const w0 = 1 - w1 - w2;
      for (let k = 0; k < 15; k++) m[k] = (m0[k]! * w0 + m1[k]! * w1 + m2[k]! * w2) * (1 - wRoot) + mRoot[k]! * wRoot;
      lastW1 = w1;
      lastW2 = w2;
      lastRoot = wRoot;
    }
    const x = P[i * 3]! * WING_SIZE, y = (P[i * 3 + 1]! + pose.load * A[i * 5 + 2]!) * WING_SIZE, z = P[i * 3 + 2]! * WING_CHORD;
    let nx = N[i * 3]!, ny = N[i * 3 + 1]!, nz = N[i * 3 + 2]!;
    // A bent feather turns its normal against the bend.
    const lean = pose.load * (ny >= 0 ? 1 : -1);
    nx -= lean * A[i * 5 + 3]!;
    nz -= lean * A[i * 5 + 4]!;
    const px = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
    const py = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
    const pz = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
    const rx = m[0]! * nx + m[4]! * ny + m[8]! * nz;
    const ry = m[1]! * nx + m[5]! * ny + m[9]! * nz;
    const rz = m[2]! * nx + m[6]! * ny + m[10]! * nz;
    const rl = (Math.sqrt(rx * rx + ry * ry + rz * rz) || 1) * normalSign;
    oP[i * 3] = side * px;
    oP[i * 3 + 1] = py;
    oP[i * 3 + 2] = pz;
    oN[i * 3] = (side * rx) / rl;
    oN[i * 3 + 1] = ry / rl;
    oN[i * 3 + 2] = rz / rl;
  }
}

// ---------------------------------------------------------------------------
// Tail: twelve feathers about one pivot, fanned per frame
// ---------------------------------------------------------------------------

interface TailRest {
  positions: Float32Array;
  normals: Float32Array;
  /** Per vertex: signed fan position of its feather, -1..1. */
  fan: Float32Array;
  mesh: MeshData;
  out: { positions: Float32Array; normals: Float32Array };
}

const TAIL_FEATHERS = 12;

function buildTail(): TailRest {
  const mb = new MeshBuilder(5);
  const rng = createPRNG(4513);
  // Outer feathers first so the central pair ends up on top of the stack.
  for (let n = 0; n < TAIL_FEATHERS; n++) {
    const i = n % 2 === 0 ? n / 2 : TAIL_FEATHERS - 1 - (n - 1) / 2;
    const f = (i - (TAIL_FEATHERS - 1) / 2) / ((TAIL_FEATHERS - 1) / 2);
    const k = rng.range(0.9, 1.1);
    const top = (t: number, u: number): RGB => {
      // Grey with a dark band near the end; the rim of the vane stays a shade paler, which is
      // what separates the stacked feathers of the closed tail.
      const c = mix3(C_TAIL, C_TAIL_BAND, band(t, 0.76, 0.96, 0.05));
      return mul3(c, k * (1 + 0.5 * Math.max(smoothstep(0.80, 1, Math.abs(2 * u - 1)), smoothstep(0.975, 1, t))));
    };
    const bottom = (t: number): RGB => mix3(C_TAIL_UNDER, C_TAIL_BAND, band(t, 0.72, 0.96, 0.09));
    emitFlightFeather(mb, mb, {
      underGap: 0.0009,
      rootX: 0,
      rootY: -Math.abs(f) * 0.008,
      rootZ: 0,
      ang: 0,
      len: lerp(0.134, 0.118, Math.abs(f)),
      wid: 0.042,
      lead: 0.5,
      tipStart: 0.86,
      taper: 0,
      tilt: f >= 0 ? LOUVRE * 0.6 : -LOUVRE * 0.6,
      curve: 0,
      flex: 0,
    }, f, 0, top, bottom);
  }
  // Tail coverts: the long rump feathers that lie over the quills where they meet, above and
  // below, so the fan grows out of the body. They open with the fan, a little less far.
  for (const up of [1, -1] as const) {
    const count = up > 0 ? 7 : 5;
    for (let n = 0; n < count; n++) {
      const i = n % 2 === 0 ? n / 2 : count - 1 - (n - 1) / 2;
      const f = (i - (count - 1) / 2) / ((count - 1) / 2);
      const base = up > 0 ? C_RUMP : C_BELLY;
      const end = up > 0 ? C_TAIL : C_TAIL_UNDER;
      const col = (t: number): RGB => mix3(base, end, smoothstep(0.25, 0.95, t));
      emitFlightFeather(mb, mb, {
        underGap: 0.0009,
        rootX: 0,
        rootY: up * (0.0050 - Math.abs(f) * 0.0025),
        rootZ: 0.014,
        ang: 0,
        len: lerp(0.086, 0.070, Math.abs(f)) * (up > 0 ? 1 : 1.1),
        wid: 0.044,
        lead: 0.5,
        tipStart: 0.66,
        taper: 0,
        tilt: (f >= 0 ? 1 : -1) * up * LOUVRE * 0.6,
        curve: 0,
        flex: 0,
      }, f * 0.6, 0, col, col);
    }
  }
  const positions = new Float32Array(mb.pos);
  const normals = new Float32Array(mb.nor);
  const fan = new Float32Array(positions.length / 3);
  for (let i = 0; i < fan.length; i++) fan[i] = mb.aux[i * 5]!;
  return {
    positions,
    normals,
    fan,
    mesh: mb.build(),
    out: { positions: new Float32Array(positions.length), normals: new Float32Array(normals.length) },
  };
}

function poseTail(rest: TailRest, fanAmount: number, pitch: number, roll: number): void {
  const half = lerp(0.05, 0.84, fanAmount);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const cr = Math.cos(roll), sr = Math.sin(roll);
  const P = rest.positions, N = rest.normals;
  const oP = rest.out.positions, oN = rest.out.normals;
  const turn = (x: number, y: number, z: number, cy: number, sy: number, o: Float32Array, i: number, tx: number, ty: number, tz: number): void => {
    const xf = x * cy + z * sy;
    const z1 = -x * sy + z * cy;
    const x1 = xf * cr - y * sr;
    const y1 = xf * sr + y * cr;
    o[i] = x1 + tx;
    o[i + 1] = y1 * cp - z1 * sp + ty;
    o[i + 2] = y1 * sp + z1 * cp + tz;
  };
  let lastFan = NaN, cy = 1, sy = 0;
  for (let i = 0; i < rest.fan.length; i++) {
    // +X feathers swing toward +X: a negative yaw for a shaft that points down -Z.
    if (rest.fan[i] !== lastFan) {
      lastFan = rest.fan[i]!;
      cy = Math.cos(-lastFan * half);
      sy = Math.sin(-lastFan * half);
    }
    turn(P[i * 3]!, P[i * 3 + 1]!, P[i * 3 + 2]!, cy, sy, oP, i * 3, TAIL_PIVOT[0], TAIL_PIVOT[1], TAIL_PIVOT[2]);
    turn(N[i * 3]!, N[i * 3 + 1]!, N[i * 3 + 2]!, cy, sy, oN, i * 3, 0, 0, 0);
  }
}

// ---------------------------------------------------------------------------
// Legs and feet
// ---------------------------------------------------------------------------

const TARSUS_LENGTH = 0.052;

/** Shank from the knee (origin) down -Y to the ankle at y = -1; the rig stretches it to fit. */
function buildTarsus(): MeshData {
  const mb = new MeshBuilder();
  const rings = 12, seg = 12;
  for (let i = 0; i <= rings; i++) {
    const t = i / rings;
    const r = lerp(0.0068, 0.0052, smoothstep(0, 0.5, t)) + 0.0010 * smoothstep(0.82, 1, t);
    for (let j = 0; j <= seg; j++) {
      const a = (j / seg) * Math.PI * 2;
      mb.vert(Math.cos(a) * r, -t, Math.sin(a) * r, Math.cos(a), 0, Math.sin(a), j / seg + 0.25, t * 1.6, C_WHITE);
    }
  }
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < seg; j++) {
      const a = i * (seg + 1) + j;
      mb.quad(a, a + 1, a + seg + 2, a + seg + 1);
    }
  }
  return mb.build();
}

/** Leather message band: a cuff with the strap end lapped over it. Shank frame, +X faces out. */
function buildLegBand(): MeshData {
  const cuff = geom.cylinder(0.0100, 0.0096, 0.024, 28, 0.0020);
  const strap = geom.transformMesh(geom.bevelBox(0.0016, 0.0120, 0.0110, 0.0006, 2), mat4.fromTRS([0.0102, 0, 0.0012], [0, 0.14, 0]));
  return geom.mergeMeshes([cuff, strap]);
}

/** Small brass buckle on the band: a frame and its prong, in the same frame as the band. */
function buildLegBuckle(): MeshData {
  const bar = 0.0010;
  const at = (w: number, h: number, d: number, y: number, z: number): MeshData =>
    geom.transformMesh(geom.bevelBox(w, h, d, 0.0003, 1), mat4.fromTRS([0.0114, y, z]));
  return geom.mergeMeshes([
    at(bar, bar, 0.0066, 0.0034, 0.0012),
    at(bar, bar, 0.0066, -0.0034, 0.0012),
    at(bar, 0.0068 + bar, bar, 0, 0.0012 + 0.0033),
    at(bar, 0.0068 + bar, bar, 0, 0.0012 - 0.0033),
    at(bar * 0.8, bar * 0.8, 0.0070, 0, 0.0014),
  ]);
}

interface ToeSpec {
  yaw: number;
  len: number;
  r: number;
}

/** Three front toes and the hallux. Yaws are for the left foot and mirror for the right. */
const TOES: readonly ToeSpec[] = [
  { yaw: 0.04, len: 0.037, r: 0.0040 },
  { yaw: 0.70, len: 0.030, r: 0.0037 },
  { yaw: -0.62, len: 0.028, r: 0.0037 },
  { yaw: Math.PI - 0.1, len: 0.018, r: 0.0036 },
];
const TOE_RINGS = 9;
const CLAW_RINGS = 6;
const TOE_SEG = 8;
/** Depth of a toe as a share of its round radius. */
const TOE_FLAT = 0.84;
const CLAW_LENGTH = 0.0098;

interface FootRest {
  mesh: MeshData;
  side: 1 | -1;
  /** First vertex of the toes; the pad before it never moves. */
  toeStart: number;
  out: { positions: Float32Array; normals: Float32Array };
}

function buildFoot(side: 1 | -1): FootRest {
  const mb = new MeshBuilder();
  // Pad and ankle: a soft ball the toes grow out of.
  const lat = 8, lon = 12;
  for (let i = 0; i <= lat; i++) {
    const th = (i / lat) * Math.PI;
    for (let j = 0; j <= lon; j++) {
      const ph = (j / lon) * Math.PI * 2;
      const nx = Math.sin(th) * Math.cos(ph), ny = Math.cos(th), nz = Math.sin(th) * Math.sin(ph);
      mb.vert(nx * 0.0056, 0.0048 + ny * 0.0048, nz * 0.0062, nx, ny, nz, j / lon, i / lat, C_WHITE);
    }
  }
  for (let i = 0; i < lat; i++) {
    for (let j = 0; j < lon; j++) {
      const a = i * (lon + 1) + j;
      mb.quad(a, a + 1, a + lon + 2, a + lon + 1);
    }
  }
  const toeStart = mb.count;
  const ringsPerToe = TOE_RINGS + CLAW_RINGS;
  for (let ti = 0; ti < TOES.length; ti++) {
    const first = mb.count;
    for (let k = 0; k < ringsPerToe; k++) {
      const claw = k >= TOE_RINGS;
      for (let j = 0; j < TOE_SEG; j++) {
        // Darker in the creases between the pads and toward the claw.
        const t = k / (TOE_RINGS - 1);
        const skin = mul3(mix3(C_WHITE, C_TOE_END, smoothstep(0.7, 1, t)), lerp(0.84, 1, smoothstep(-0.95, 0.1, Math.sin(t * Math.PI * 3 + 0.4))));
        mb.vert(0, k * 0.001, j * 0.001 + ti, 0, 1, 0, j / TOE_SEG, k / 6, claw ? mix3(C_CLAW, C_CLAW_TIP, (k - TOE_RINGS) / (CLAW_RINGS - 1)) : skin);
      }
    }
    // Wound against the posed shape later; the placeholder positions above only space the verts.
    for (let k = 0; k < ringsPerToe - 1; k++) {
      for (let j = 0; j < TOE_SEG; j++) {
        const a = first + k * TOE_SEG + j;
        const b = first + k * TOE_SEG + ((j + 1) % TOE_SEG);
        mb.idx.push(a, a + TOE_SEG, b, b, a + TOE_SEG, b + TOE_SEG);
      }
    }
  }
  const out = { positions: new Float32Array(mb.pos), normals: new Float32Array(mb.nor) };
  const rest: FootRest = { mesh: null as unknown as MeshData, side, toeStart, out };
  poseFoot(rest, 0, 0.03);
  rest.mesh = geom.raw({
    positions: out.positions.slice(),
    normals: out.normals.slice(),
    uvs: new Float32Array(mb.uv),
    colors: new Float32Array(mb.col),
    indices: new Uint32Array(mb.idx),
  });
  return rest;
}

/**
 * Curls the toes. At `curl` 1 each toe's centre line lies exactly on a cylinder of radius
 * `wrapRadius + toe radius` whose top touches the sole, so the toes neither cut into the scroll
 * nor stand off it; lower values open the same arc out until the foot is flat.
 */
function poseFoot(rest: FootRest, curl: number, wrapRadius: number): void {
  const oP = rest.out.positions, oN = rest.out.normals;
  const ringsPerToe = TOE_RINGS + CLAW_RINGS;
  const c = clamp(curl, 0, 1);
  const centre = new Float32Array(ringsPerToe * 3);
  const radius = new Float32Array(ringsPerToe);
  let v = rest.toeStart;
  for (const toe of TOES) {
    // Toes draw together a little as they close.
    const yaw = rest.side * (Math.abs(toe.yaw) > 2 ? toe.yaw : toe.yaw * lerp(1, 0.72, c));
    const dx = Math.sin(yaw), dz = Math.cos(yaw);
    const rho = (wrapRadius + toe.r) / Math.max(c, 1e-3);
    const along = Math.max(Math.abs(dz), 0.5);
    for (let k = 0; k < ringsPerToe; k++) {
      const claw = k >= TOE_RINGS;
      const ct = claw ? (k - TOE_RINGS + 1) / CLAW_RINGS : 0;
      const s = claw ? toe.len + CLAW_LENGTH * ct : toe.len * (k / (TOE_RINGS - 1));
      const th = (s * along) / rho;
      const d = (rho * Math.sin(th)) / along;
      const t = Math.min(s / toe.len, 1);
      // Pads swell under each joint; the claw is a curved cone.
      radius[k] = claw
        ? lerp(0.0023, 0.0006, ct ** 0.8)
        : toe.r * lerp(1.08, 0.8, t) * (1 + 0.14 * Math.sin(t * Math.PI * 3 + 0.4));
      // Flat foot: every pad rests on the ground, and the claw arches up out of the toe tip and
      // hooks back down until its point touches.
      const rest = radius[k]! * TOE_FLAT;
      const hook = claw ? 0.0019 * Math.sin(Math.PI * ct ** 0.8) - (toe.r * 0.8 * TOE_FLAT - 0.0005) * ct * ct + (toe.r * 0.8 * TOE_FLAT - rest) : 0;
      centre[k * 3] = dx * d;
      centre[k * 3 + 1] = rho * (Math.cos(th) - 1) + lerp(rest, toe.r, c) + (1 - c) * hook;
      centre[k * 3 + 2] = dz * d;
    }
    for (let k = 0; k < ringsPerToe; k++) {
      const k0 = Math.max(0, k - 1), k1 = Math.min(ringsPerToe - 1, k + 1);
      let tx = centre[k1 * 3]! - centre[k0 * 3]!;
      let ty = centre[k1 * 3 + 1]! - centre[k0 * 3 + 1]!;
      let tz = centre[k1 * 3 + 2]! - centre[k0 * 3 + 2]!;
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl;
      ty /= tl;
      tz /= tl;
      // Sideways is level and square to the toe; "up" completes the frame.
      const sx = dz, sz = -dx;
      const ux = -ty * sz, uy = tx * sz - tz * sx, uz = ty * sx;
      const r = radius[k]!;
      for (let j = 0; j < TOE_SEG; j++) {
        const a = (j / TOE_SEG) * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        const nx = sx * ca + ux * sa, ny = uy * sa, nz = sz * ca + uz * sa;
        // Toes are wider than they are deep, as flesh pressed on a surface is.
        const w = k < TOE_RINGS ? r * (ca * ca * (2 - TOE_FLAT) + sa * sa * TOE_FLAT) : r;
        oP[v * 3] = centre[k * 3]! + nx * w;
        oP[v * 3 + 1] = centre[k * 3 + 1]! + ny * w;
        oP[v * 3 + 2] = centre[k * 3 + 2]! + nz * w;
        oN[v * 3] = nx;
        oN[v * 3 + 1] = ny;
        oN[v * 3 + 2] = nz;
        v++;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Drifting down feathers
// ---------------------------------------------------------------------------

/**
 * A shed body feather: one sheet in its own XZ plane with the hollow side up. The shaft is curled
 * through `curl` radians, so the feather rests on its belly with both ends in the air and always
 * shows some of its face; it bows sideways by `bow` and is cupped across. Shaft, vane and down are
 * painted in the texture; `variant` picks one of its two halves. `turn` is the direction of the
 * shaft in the plane.
 */
function buildDownFeather(length: number, curl: number, bow: number, turn: number, variant: 0 | 1): MeshData {
  const mb = new MeshBuilder();
  const width = length * 0.5;
  const radius = length / curl;
  const rows = 26, cols = 9;
  addGrid(mb, rows, cols, (r, c, o) => {
    const t = r / (rows - 1);
    const sc = (c / (cols - 1)) * 2 - 1;
    const a = (t - 0.5) * curl;
    const lift = 0.24 * width * sc * sc;
    o.p[0] = Math.sin(t * Math.PI) * bow * length + sc * width * 0.5;
    o.p[1] = radius * (1 - Math.cos(a)) + Math.cos(a) * lift;
    o.p[2] = radius * Math.sin(a) - Math.sin(a) * lift;
    o.u = (variant + c / (cols - 1)) * 0.5;
    o.v = 1 - t;
    o.col = C_WHITE;
  }, 1);
  return geom.transformMesh(mb.build(), mat4.fromTRS(null, [0, turn, 0]));
}

/** Level unit square for the shade under the landed feather. */
function buildFeatherShadow(): MeshData {
  const mb = new MeshBuilder();
  addGrid(mb, 2, 2, (r, c, o) => {
    o.p[0] = c - 0.5;
    o.p[1] = 0;
    o.p[2] = r - 0.5;
    o.u = c;
    o.v = r;
    o.col = C_WHITE;
  }, 1);
  return mb.build();
}

// ---------------------------------------------------------------------------
// Mesh set and rig
// ---------------------------------------------------------------------------

export interface PigeonMeshSet {
  body: MeshData;
  plumage: MeshData;
  bill: MeshData;
  cere: MeshData;
  eyeRingLeft: MeshData;
  eyeRingRight: MeshData;
  eyeLeft: MeshData;
  eyeRight: MeshData;
  foldedWings: MeshData;
  wingLeft: MeshData;
  wingRight: MeshData;
  wingUnderLeft: MeshData;
  wingUnderRight: MeshData;
  tail: MeshData;
  tarsus: MeshData;
  legBand: MeshData;
  legBuckle: MeshData;
  footLeft: MeshData;
  footRight: MeshData;
  downyFeathers: [MeshData, MeshData, MeshData, MeshData];
  featherShadow: MeshData;
  /** Rest shapes and output buffers of the parts the rig rebuilds each frame. */
  rig: { coat: CoatLayer[]; wing: WingRest; tail: TailRest; footLeft: FootRest; footRight: FootRest };
}

export function createPigeonMeshes(): PigeonMeshSet {
  const coat = buildBodyPlumage();
  const folded = buildFoldedWings();
  const wing = buildWing();
  const tail = buildTail();
  const footLeft = buildFoot(1);
  const footRight = buildFoot(-1);
  return {
    body: coat[0]!.mesh,
    plumage: coat[1]!.mesh,
    bill: buildBill(),
    cere: buildCere(),
    eyeRingLeft: buildEyeRing(1),
    eyeRingRight: buildEyeRing(-1),
    eyeLeft: buildEye(1),
    eyeRight: buildEye(-1),
    foldedWings: folded,
    wingLeft: wing.top.left,
    wingRight: wing.top.right,
    wingUnderLeft: wing.under.left,
    wingUnderRight: wing.under.right,
    tail: tail.mesh,
    tarsus: buildTarsus(),
    legBand: buildLegBand(),
    legBuckle: buildLegBuckle(),
    footLeft: footLeft.mesh,
    footRight: footRight.mesh,
    downyFeathers: [
      buildDownFeather(0.090, 1.5, 0.10, 0.7, 0),
      buildDownFeather(0.078, 1.9, -0.12, -1.9, 1),
      buildDownFeather(0.084, 1.7, 0.10, 2.3, 1),
      // The one that lands: nearly flat, its shaft bowed like a J.
      buildDownFeather(0.100, 0.7, -0.2, 0, 0),
    ],
    featherShadow: buildFeatherShadow(),
    rig: { coat, wing, tail, footLeft, footRight },
  };
}

/** Bird root matrix; breathing swells the body a touch without moving the feet. */
export function pigeonRootMatrix(pose: Pick<PigeonPoseParams, 'pos' | 'rot' | 'scale' | 'breath'>): Float32Array {
  const s = pose.scale ?? 1;
  const breath = pose.breath ?? 0;
  return mat4.fromTRS(pose.pos, pose.rot, [s * (1 + breath * 0.014), s * (1 + breath * 0.016), s]);
}

/**
 * Flight carriage as a shear of the body: every point moves forward in proportion to its height,
 * so the neck reaches over the breast and the thighs trail. The breast keeps its depth.
 * Points at y = 0 (tail root) stay put.
 */
function leanPoint(v: Vec3, lean: number): Vec3 {
  return [v[0], v[1] * (1 - 0.03 * lean), v[2] * (1 + 0.04 * lean) + 0.38 * lean * v[1]];
}

/** `leanPoint` as a matrix. */
function leanMatrix(lean: number): Float32Array {
  const y = leanPoint([0, 1, 0], lean);
  const z = leanPoint([0, 0, 1], lean);
  return new Float32Array([1, 0, 0, 0, 0, y[1], y[2], 0, 0, 0, z[2], 0, 0, 0, 0, 1]);
}

/** Matrix of the body skin and coat: the root with the flight lean applied. */
export function pigeonBodyMatrix(pose: Pick<PigeonPoseParams, 'pos' | 'rot' | 'scale' | 'breath' | 'bodyLean'>): Float32Array {
  return mat4.multiply(pigeonRootMatrix(pose), leanMatrix(pose.bodyLean));
}

/** Matrix of a shank running from `knee` to `ankle` (world), `thick` scaling its girth. */
function shankMatrix(knee: Vec3, ankle: Vec3, thick: number, ref: Vec3): Float32Array {
  const yx = knee[0] - ankle[0], yy = knee[1] - ankle[1], yz = knee[2] - ankle[2];
  const yl = Math.hypot(yx, yy, yz) || 1;
  // X: square to the shank and to the reference (the bird's forward), so the band's tab faces out.
  let xx = (yy * ref[2] - yz * ref[1]) / yl, xy = (yz * ref[0] - yx * ref[2]) / yl, xz = (yx * ref[1] - yy * ref[0]) / yl;
  const xl = Math.hypot(xx, xy, xz) || 1;
  xx /= xl;
  xy /= xl;
  xz /= xl;
  const zx = (xy * yz - xz * yy) / yl, zy = (xz * yx - xx * yz) / yl, zz = (xx * yy - xy * yx) / yl;
  return new Float32Array([
    xx * thick, xy * thick, xz * thick, 0,
    yx, yy, yz, 0,
    zx * thick, zy * thick, zz * thick, 0,
    knee[0], knee[1], knee[2], 1,
  ]);
}

export function evaluatePigeonRig(meshes: PigeonMeshSet, pose: PigeonPoseParams): {
  edits: RigTransformEdit[];
  vertexEdits: RigVertexEdit[];
  showFoldedWings: boolean;
  showOpenWings: boolean;
} {
  const s = pose.scale ?? 1;
  const spread = clamp(pose.wingSpread, 0, 1);
  const root = pigeonRootMatrix(pose);
  const bodyMat = pigeonBodyMatrix(pose);
  // Rigid parts ride the leaning body at their attachment points without taking its shear.
  const riding = (pivot: Vec3): Float32Array => {
    const q = leanPoint(pivot, pose.bodyLean);
    return mat4.multiply(root, mat4.fromTRS([q[0] - pivot[0], q[1] - pivot[1], q[2] - pivot[2]]));
  };

  const neck = pose.neckStretch;
  const headPivot = leanPoint(HEAD_PIVOT, pose.bodyLean);
  const headMat = mat4.multiply(
    root,
    mat4.fromTRS(
      [headPivot[0], headPivot[1] + 0.007 * neck, headPivot[2] + 0.004 * neck + 0.004 * pose.bodyLean],
      [pose.headPitch, pose.headYaw, pose.headRoll],
      HEAD_SCALE,
    ),
  );

  // The painted folded plumage (both wings and the closed tail) and the flight wings are never
  // drawn together: overlapped, they read as a crumpled heap and doubled the shadow.
  const showOpenWings = spread >= 0.14;
  const showFoldedWings = !showOpenWings;
  // The closed tail is part of the folded plumage. The feathered one waits drawn in under the
  // rump and runs out to its length as the wings open.
  const tailOut = lerp(0.3, 1, smoothstep(0.10, 0.34, spread));
  const { coat, wing, tail, footLeft, footRight } = meshes.rig;
  const vertexEdits: RigVertexEdit[] = poseCoat(coat, pose);
  if (showOpenWings) {
    const open = smoothstep(0.14, 1, spread);
    const wingPose: WingPose = {
      flap: lerp(-0.25, pose.wingFlap, open),
      sweep: pose.wingSweep * open,
      twist: pose.wingTwist * open,
      fold: Math.max(0.72 * (1 - open), pose.wingFlex * 0.3),
      handRoll: pose.wingHandRoll * open,
      load: pose.wingLoad * open,
    };
    const bank = pose.wingBank * open;
    const skew = pose.wingSkew * open;
    const leftPose: WingPose = { ...wingPose, flap: wingPose.flap + bank, twist: wingPose.twist - bank * 0.9 + (pose.wingTwistLeft ?? 0) * open, sweep: wingPose.sweep - skew };
    const rightPose: WingPose = { ...wingPose, sweep: wingPose.sweep + skew };
    poseWing(wing.top, 1, leftPose, wing.top.outLeft, 1);
    poseWing(wing.top, -1, rightPose, wing.top.outRight, 1);
    poseWing(wing.under, 1, leftPose, wing.under.outLeft, -1);
    poseWing(wing.under, -1, rightPose, wing.under.outRight, -1);
    vertexEdits.push(
      { id: PIGEON_PART_IDS.wingLeft, ...wing.top.outLeft },
      { id: PIGEON_PART_IDS.wingRight, ...wing.top.outRight },
      { id: PIGEON_PART_IDS.wingUnderLeft, ...wing.under.outLeft },
      { id: PIGEON_PART_IDS.wingUnderRight, ...wing.under.outRight },
    );
  }

  poseTail(tail, pose.tailFan, pose.tailPitch, pose.tailRoll);
  vertexEdits.push({ id: PIGEON_PART_IDS.tail, ...tail.out });

  poseFoot(footLeft, pose.toeCurl, pose.wrapRadius);
  poseFoot(footRight, pose.toeCurl, pose.wrapRadius);
  vertexEdits.push(
    { id: PIGEON_PART_IDS.footLeft, ...footLeft.out },
    { id: PIGEON_PART_IDS.footRight, ...footRight.out },
  );

  const forward: Vec3 = [root[8]!, root[9]!, root[10]!];
  const leg = (side: 1 | -1, foot: Float32Array): Float32Array => {
    const knee = mat4.transformPoint(bodyMat, [side * KNEE[0], KNEE[1], KNEE[2]]) as Vec3;
    const ankle = mat4.transformPoint(foot, [0, 0.006, 0]) as Vec3;
    return shankMatrix(knee, ankle, s, forward);
  };
  const legLeft = leg(1, pose.footLeft);
  const legRight = leg(-1, pose.footRight);
  // The band keeps its own proportions however far the shank is stretched.
  const bandMat = legLeft.slice();
  const shankLen = Math.hypot(legLeft[4]!, legLeft[5]!, legLeft[6]!) || 1;
  for (let k = 0; k < 3; k++) {
    bandMat[12 + k] = legLeft[12 + k]! - legLeft[4 + k]! * 0.74;
    bandMat[4 + k] = (legLeft[4 + k]! / shankLen) * s;
  }

  const wingMat = riding(SHOULDER);
  const edits: RigTransformEdit[] = [
    { id: PIGEON_PART_IDS.body, matrix: bodyMat },
    { id: PIGEON_PART_IDS.plumage, matrix: bodyMat },
    { id: PIGEON_PART_IDS.bill, matrix: headMat },
    { id: PIGEON_PART_IDS.cere, matrix: headMat },
    { id: PIGEON_PART_IDS.eyeRingLeft, matrix: headMat },
    { id: PIGEON_PART_IDS.eyeRingRight, matrix: headMat },
    { id: PIGEON_PART_IDS.eyeLeft, matrix: headMat },
    { id: PIGEON_PART_IDS.eyeRight, matrix: headMat },
    { id: PIGEON_PART_IDS.foldedWings, matrix: bodyMat },
    { id: PIGEON_PART_IDS.wingLeft, matrix: wingMat },
    { id: PIGEON_PART_IDS.wingRight, matrix: wingMat },
    { id: PIGEON_PART_IDS.wingUnderLeft, matrix: wingMat },
    { id: PIGEON_PART_IDS.wingUnderRight, matrix: wingMat },
    { id: PIGEON_PART_IDS.tail, matrix: mat4.multiply(riding(TAIL_PIVOT), mat4.fromTRS([0, 0, TAIL_PIVOT[2] * (1 - tailOut)], null, [1, 1, tailOut])) },
    { id: PIGEON_PART_IDS.legLeft, matrix: legLeft },
    { id: PIGEON_PART_IDS.legRight, matrix: legRight },
    { id: PIGEON_PART_IDS.legBand, matrix: bandMat },
    { id: PIGEON_PART_IDS.legBuckle, matrix: bandMat },
    { id: PIGEON_PART_IDS.footLeft, matrix: pose.footLeft },
    { id: PIGEON_PART_IDS.footRight, matrix: pose.footRight },
  ];

  return { edits, vertexEdits, showFoldedWings, showOpenWings };
}

/** Rest length of the shank, for placing feet a natural distance below the knees. */
export const PIGEON_TARSUS_LENGTH = TARSUS_LENGTH;
/** Knee of the left leg in bird space; mirror X for the right. */
export const PIGEON_KNEE: Vec3 = KNEE;
