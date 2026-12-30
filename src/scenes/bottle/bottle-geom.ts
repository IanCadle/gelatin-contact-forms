import { geom, mergeMeshes } from '@gelatin/engine';
import type { MeshData, Vec3 } from '@gelatin/engine';

/** Physical dimensions (metres) of the hand-blown glass bottle in local space (Y axis along bottle). */
export const BOTTLE_TOP_Y = 0.60;
/** Lowest point of the heel. */
export const BOTTLE_BASE_Y = -0.342;
const BOTTLE_NECK_INNER_RADIUS = 0.056;
const BOTTLE_BODY_INNER_RADIUS = 0.150;

export const CORK_HEIGHT = 0.165;
// The bore is 0.056, so the cork wedges where its taper passes that radius: at mid-height.
export const CORK_BOTTOM_RADIUS = 0.0505;
export const CORK_TOP_RADIUS = 0.0625;

/** Target radius of the rolled parchment scroll (trims cleanly inside the 0.056m neck bore with visible ocean clearance). */
export const SCROLL_OUTER_RADIUS = 0.044;
export const SCROLL_ROLLED_LENGTH = 0.44;
/** Heavy card stock: thick enough for the cut edge to show as a spiral at the end of the roll. */
export const SCROLL_PAPER_THICKNESS = 0.004;

function seabedHeight(x: number, z: number): number {
  // About 0.78 m deep in the foreground, sloping deeper offshore
  const baseDepth = -0.78 - 0.045 * Math.max(0, -z + 1.0) - 0.008 * Math.max(0, z - 2.5);
  const rippleA = Math.sin(x * 1.45 + z * 0.95) * 0.028;
  const rippleB = Math.sin(x * 3.1 - z * 2.2 + 0.8) * 0.012;
  const swell = Math.cos(x * 0.28 - z * 0.22) * 0.036;
  return baseDepth + rippleA + rippleB + swell;
}

/**
 * The sand under the engine's own water. Only used where the sea passes in `sea.ts` cannot run.
 * Note: `v` runs from `+Z` (near) to `-Z` (far) so `dP/du × dP/dv = (+X) × (-Z) = +Y` (upward-facing CCW!).
 */
export function createSeabedMesh(): MeshData {
  const width = 260;
  const depth = 260;
  const zOffset = -70;
  return geom.grid(
    96,
    96,
    (u, v) => {
      const sx = (u - 0.5) * 2;
      const sz = (0.5 - v) * 2;
      const x = Math.sign(sx) * Math.pow(Math.abs(sx), 1.35) * (width * 0.5);
      const z = zOffset + Math.sign(sz) * Math.pow(Math.abs(sz), 1.35) * (depth * 0.5);
      return [x, seabedHeight(x, z), z];
    },
    { computeDerivatives: true },
  );
}

/** Points on an ellipse arc in the (radius, y) plane, `steps` spans from angle `a0` to `a1`. */
function arc(
  cr: number,
  cy: number,
  rr: number,
  ry: number,
  a0: number,
  a1: number,
  steps: number,
): Array<readonly [number, number]> {
  const out: Array<readonly [number, number]> = [];
  for (let i = 0; i <= steps; i++) {
    const a = mix(a0, a1, i / steps);
    out.push([cr + Math.cos(a) * rr, cy + Math.sin(a) * ry]);
  }
  return out;
}

const HALF_PI = Math.PI * 0.5;
export const BODY_RADIUS = 0.168;
const NECK_RADIUS = 0.0705;
const LIP_RADIUS = 0.0815;

/**
 * Outer wall of the bottle as (radius, y), base to mouth: a slim apothecary bottle with a
 * thin collar under a rounded lip.
 */
const BOTTLE_OUTER_PROFILE: ReadonlyArray<readonly [number, number]> = [
  // Underside with a shallow push-up
  [0.0, -0.318],
  [0.02, -0.3185],
  [0.052, -0.322],
  [0.099, -0.334],
  [0.129, -0.342],
  [0.147, -0.342],
  // Heel
  [0.159, -0.336],
  [0.165, -0.324],
  [BODY_RADIUS, -0.306],

  // Straight cylindrical body
  [BODY_RADIUS, 0.165],

  // Rounded shoulder, then a concave sweep into the neck
  [0.1664, 0.195],
  [0.161, 0.222],
  [0.151, 0.246],
  [0.137, 0.266],
  [0.120, 0.281],
  [0.103, 0.292],
  [0.089, 0.302],
  [0.0797, 0.313],
  [0.0743, 0.328],
  [0.072, 0.348],

  // Slim neck
  [0.071, 0.400],
  [NECK_RADIUS, 0.460],
  [NECK_RADIUS, 0.530],

  // Collar: a thin half-round ring
  ...arc(NECK_RADIUS, 0.541, 0.0040, 0.006, -HALF_PI, HALF_PI, 6).slice(1, -1),
  [NECK_RADIUS, 0.549],
  // Lip: a band with a straight face, through which cork and scroll show unbent, and round edges
  ...arc(LIP_RADIUS - 0.006, 0.558, 0.006, 0.006, -HALF_PI, 0, 5),
  ...arc(LIP_RADIUS - 0.007, BOTTLE_TOP_Y - 0.007, 0.007, 0.007, 0, HALF_PI, 6),
];

/** Inner wall, mouth down to the cavity floor. The floor sits 5 cm above the underside. */
const BOTTLE_INNER_PROFILE: ReadonlyArray<readonly [number, number]> = [
  [0.0625, BOTTLE_TOP_Y],
  ...arc(0.0625, 0.5935, 0.0065, 0.0065, HALF_PI, Math.PI, 4).slice(1),
  [BOTTLE_NECK_INNER_RADIUS, 0.580],
  [BOTTLE_NECK_INNER_RADIUS, 0.440],
  [0.0565, 0.345],

  // Inner shoulder
  [0.0609, 0.318],
  [0.072, 0.300],
  [0.0895, 0.286],
  [0.1086, 0.272],
  [0.1261, 0.253],
  [0.1389, 0.230],
  [0.1468, 0.203],
  [BOTTLE_BODY_INNER_RADIUS, 0.172],

  // Inner body and floor
  [BOTTLE_BODY_INNER_RADIUS, -0.262],
  [0.145, -0.280],
  [0.129, -0.290],
  [0.094, -0.286],
  [0.051, -0.270],
  // Level at the axis: a floor that comes to a point there shows as a bead with a dark pupil.
  [0.02, -0.263],
  [0.0, -0.262],
];

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Rounds a profile as a flame softens glass: the cubic B-spline its points control. The curvature of
 * that runs on without a break, and so do the reflections that slide along it. Its ends stay put.
 */
function soften(points: ReadonlyArray<readonly [number, number]>): Array<readonly [number, number]> {
  const STEPS = 5;
  const at = (i: number): readonly [number, number] => points[Math.max(0, Math.min(points.length - 1, i))]!;
  const out: Array<readonly [number, number]> = [points[0]!];
  for (let i = -1; i < points.length; i++) {
    const near = [at(i - 1), at(i), at(i + 1), at(i + 2)] as const;
    for (let k = 1; k <= STEPS; k++) {
      const t = k / STEPS;
      const w = [(1 - t) ** 3, 3 * t ** 3 - 6 * t ** 2 + 4, 1 + 3 * t + 3 * t ** 2 - 3 * t ** 3, t ** 3] as const;
      const blend = (axis: 0 | 1): number => near.reduce((sum, p, j) => sum + (p[axis] * w[j]!) / 6, 0);
      out.push([blend(0), blend(1)]);
    }
  }
  return out;
}

/** The glass cut through its axis: up the outer wall from the middle of the base, over the lip and down inside. */
export interface GlassSection {
  readonly points: ReadonlyArray<readonly [radius: number, y: number]>;
  /** How many of the points, from the first, lie on the outer wall. */
  readonly outerCount: number;
}

export function createGlassSection(): GlassSection {
  const outer = soften(BOTTLE_OUTER_PROFILE);
  return { points: [...outer, ...soften(BOTTLE_INNER_PROFILE)], outerCount: outer.length };
}

/**
 * The same section as a mesh. The sea reads the hull's radius from it, and it is what is drawn
 * where the glass pass in `glass.ts` cannot run.
 */
export function createGlassBottleMesh(): MeshData {
  return geom.lathe(createGlassSection().points, 128, {
    capBottom: false,
    capTop: false,
    creaseAngleDeg: 52,
    computeDerivatives: true,
  });
}

/**
 * Natural cork stopper, centred at `y = 0`: a slight taper so it wedges in the neck at
 * mid-height, with crisp, barely eased edges.
 */
export function createCorkMesh(): MeshData {
  const halfH = CORK_HEIGHT * 0.5;
  const rBot = CORK_BOTTOM_RADIUS;
  const rTop = CORK_TOP_RADIUS;
  const wear = 0.0035;

  const profile: Array<[number, number]> = [[0.0, -halfH]];
  const ARC = 4;
  for (let i = 0; i <= ARC; i++) {
    const a = (i / ARC) * Math.PI * 0.5;
    profile.push([rBot - wear + Math.sin(a) * wear, -halfH + wear - Math.cos(a) * wear]);
  }
  profile.push([rBot + (rTop - rBot) * 0.5, 0]);
  for (let i = 0; i <= ARC; i++) {
    const a = (i / ARC) * Math.PI * 0.5;
    profile.push([rTop - wear + Math.cos(a) * wear, halfH - wear + Math.sin(a) * wear]);
  }
  profile.push([0.0, halfH]);

  const mesh = geom.lathe(profile, 48, {
    capBottom: false,
    capTop: false,
    creaseAngleDeg: 60,
    computeDerivatives: true,
  });

  // The lathe's UVs pinch to a point on the flat ends. Map those planar instead, at the
  // same texel density as the side.
  // The cut ends are paler than the side, which has taken colour from handling.
  const sideScale = 1 / (2 * Math.PI * rTop);
  const colors = new Float32Array(mesh.vertexCount * 3);
  for (let i = 0; i < mesh.vertexCount; i++) {
    const end = Math.abs(mesh.normals[i * 3 + 1] ?? 0) >= 0.7;
    colors.set(end ? [1, 1, 1] : [0.95, 0.95, 0.93], i * 3);
    if (!end) continue;
    mesh.uvs[i * 2] = (mesh.positions[i * 3] ?? 0) * sideScale + 0.5;
    mesh.uvs[i * 2 + 1] = (mesh.positions[i * 3 + 2] ?? 0) * sideScale + 0.5;
  }
  mesh.colors = colors;
  return mesh;
}

/** Catmull-Rom resampling of a control polyline, `per` points per span. */
function resamplePath(pts: readonly Vec3[], closed: boolean, per: number): Vec3[] {
  const n = pts.length;
  const at = (i: number): Vec3 => (closed ? pts[((i % n) + n) % n]! : pts[Math.max(0, Math.min(n - 1, i))]!);
  const out: Vec3[] = [];
  const spans = closed ? n : n - 1;
  for (let s = 0; s < spans; s++) {
    const p0 = at(s - 1);
    const p1 = at(s);
    const p2 = at(s + 1);
    const p3 = at(s + 2);
    for (let k = 0; k < per; k++) {
      const t = k / per;
      const t2 = t * t;
      const t3 = t2 * t;
      const c = (a: number, b: number, d: number, e: number): number =>
        0.5 * (2 * b + (d - a) * t + (2 * a - 5 * b + 4 * d - e) * t2 + (3 * b - a - 3 * d + e) * t3);
      out.push([c(p0[0], p1[0], p2[0], p3[0]), c(p0[1], p1[1], p2[1], p3[1]), c(p0[2], p1[2], p2[2], p3[2])]);
    }
  }
  if (!closed) out.push(pts[n - 1]!);
  return out;
}

/**
 * Jute cord along `path`: three plies wound round each other, so the twist is real geometry
 * and catches light ply by ply. `taper` thins an open cord toward its far end.
 */
function twistedCord(path: readonly Vec3[], closed: boolean, cordR: number, phase: number, taper = 0): MeshData[] {
  const PLIES = 3;
  const dense = resamplePath(path, closed, 10);
  const n = dense.length;
  const plyOffset = cordR * 0.52;
  const plyR = cordR * 0.58;
  // One full turn of the plies every 6.5 cord radii of length.
  const twistPerMetre = (Math.PI * 2) / (cordR * 6.5);
  const plies: Vec3[][] = Array.from({ length: PLIES }, () => []);
  const step = (i: number): number => {
    const p = dense[i]!;
    const q = dense[(i + 1) % n]!;
    return Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
  };
  let length = 0;
  for (let i = 0; i < (closed ? n : n - 1); i++) length += step(i);
  // A closed cord has to come back to its starting twist, so it gets whole turns.
  const turns = closed
    ? Math.max(1, Math.round((twistPerMetre * length) / (Math.PI * 2)))
    : (twistPerMetre * length) / (Math.PI * 2);
  let travelled = 0;
  for (let i = 0; i < n; i++) {
    const p = dense[i]!;
    const prev = dense[closed ? (i - 1 + n) % n : Math.max(0, i - 1)]!;
    const next = dense[closed ? (i + 1) % n : Math.min(n - 1, i + 1)]!;
    const tx = next[0] - prev[0];
    const ty = next[1] - prev[1];
    const tz = next[2] - prev[2];
    // The cord hugs the scroll, so the radial direction is never parallel to its tangent.
    const rl = Math.hypot(p[0], p[2]) || 1;
    const rx = p[0] / rl;
    const rz = p[2] / rl;
    let bx = ty * rz;
    let by = tz * rx - tx * rz;
    let bz = -ty * rx;
    const bl = Math.hypot(bx, by, bz) || 1;
    bx /= bl; by /= bl; bz /= bl;
    const along = travelled / length;
    const off = plyOffset * (1 - taper * along);
    const twist = Math.PI * 2 * turns * along;
    travelled += step(Math.min(i, n - (closed ? 1 : 2)));
    for (let k = 0; k < PLIES; k++) {
      const a = phase + twist + (k / PLIES) * Math.PI * 2;
      const ca = Math.cos(a) * off;
      const sa = Math.sin(a) * off;
      plies[k]!.push([p[0] + rx * ca + bx * sa, p[1] + by * sa, p[2] + rz * ca + bz * sa]);
    }
  }
  return plies.map((ply) =>
    geom.tubeSpline(ply, plyR, {
      radialSegs: 6,
      closed,
      smooth: false,
      capEnds: !closed,
      radiusFn: (t) => plyR * (1 - taper * t),
    }),
  );
}

/**
 * Jute twine tied round the scroll's waist: four wraps, a knot, two bow loops and two
 * tails, with loose fibres standing off the cord. The bow lies on the roll, a few
 * millimetres proud, so it passes through the neck with it.
 */
export function createHempTwineMesh(): MeshData {
  const parts: MeshData[] = [];
  const cordR = 0.0028;
  const wrapR = SCROLL_OUTER_RADIUS + SCROLL_PAPER_THICKNESS + cordR;

  // Four wraps lying side by side, each a little uneven
  const WRAPS = 4;
  for (let turn = 0; turn < WRAPS; turn++) {
    const pts: Vec3[] = [];
    const yBase = (turn - (WRAPS - 1) / 2) * cordR * 2.05;
    const segs = 14;
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const r = wrapR + Math.sin(a * 3 + turn * 1.4) * 0.0003;
      const y = yBase + Math.sin(a + turn * 1.7) * 0.0012;
      pts.push([Math.sin(a) * r, y, Math.cos(a) * r]);
    }
    parts.push(...twistedCord(pts, true, cordR, turn * 0.9));
  }

  const cylPt = (angle: number, y: number, dr: number): Vec3 => {
    const r = wrapR + dr;
    return [Math.sin(angle) * r, y, Math.cos(angle) * r];
  };

  // Knot: a short coil sitting on the wraps
  const knot: Vec3[] = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    knot.push(cylPt(Math.cos(a) * 0.11, Math.sin(a) * 0.0055, cordR * 1.2 + Math.cos(a * 2) * 0.0004));
  }
  parts.push(...twistedCord(knot, true, cordR, 0.4));

  // Two open teardrop loops, one long and one shorter, splayed to either side of the knot.
  const leftBow: Vec3[] = [
    cylPt(-0.04, 0.003, cordR * 1.3),
    cylPt(-0.2, 0.03, cordR * 1.4),
    cylPt(-0.48, 0.064, cordR),
    cylPt(-0.76, 0.07, cordR),
    cylPt(-0.86, 0.044, cordR),
    cylPt(-0.56, 0.014, cordR),
  ];
  parts.push(...twistedCord(leftBow, true, cordR * 0.95, 1.1));

  const rightBow: Vec3[] = [
    cylPt(0.04, 0.003, cordR * 1.3),
    cylPt(0.24, 0.024, cordR * 1.4),
    cylPt(0.54, 0.046, cordR),
    cylPt(0.8, 0.04, cordR),
    cylPt(0.8, 0.016, cordR),
    cylPt(0.46, -0.002, cordR),
  ];
  parts.push(...twistedCord(rightBow, true, cordR * 0.95, 2.3));

  const tailLeft: Vec3[] = [
    cylPt(-0.04, -0.004, cordR * 1.3),
    cylPt(-0.2, -0.04, cordR),
    cylPt(-0.3, -0.086, cordR),
    cylPt(-0.2, -0.128, cordR),
  ];
  parts.push(...twistedCord(tailLeft, false, cordR * 0.95, 0.2, 0.25));

  const tailRight: Vec3[] = [
    cylPt(0.05, -0.004, cordR * 1.3),
    cylPt(0.28, -0.034, cordR),
    cylPt(0.5, -0.072, cordR),
    cylPt(0.6, -0.116, cordR),
  ];
  parts.push(...twistedCord(tailRight, false, cordR * 0.95, 1.7, 0.25));

  // Loose fibres standing off the wraps. Each is about a pixel wide in the close shot;
  // together they roughen the silhouette so the twine reads as jute and not as wire.
  let seed = 9173;
  const rand = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 70; i++) {
    const a = rand() * Math.PI * 2;
    const y = (rand() - 0.5) * cordR * 7;
    const lean = (rand() - 0.5) * 0.4;
    const len = 0.003 + rand() * 0.006;
    const rise = (rand() - 0.5) * len * 1.8;
    const root = cylPt(a, y, cordR * 0.4);
    const mid = cylPt(a + lean * 0.5, y + rise * 0.4, cordR + len * 0.4);
    const tip = cylPt(a + lean, y + rise, cordR + len * 0.62);
    parts.push(
      geom.tubeSpline([root, mid, tip], 0.0004, {
        radialSegs: 3,
        smooth: true,
        subdivisions: 2,
        radiusFn: (t) => 0.0004 * (1 - 0.7 * t),
      }),
    );
  }

  return mergeMeshes(parts);
}

/** Unit quad in the XZ plane, facing +Y, for the mist sprites. */
export function createUnitQuadMesh(): MeshData {
  return geom.plane(1.0, 1.0, 1, 1, { computeDerivatives: false });
}
