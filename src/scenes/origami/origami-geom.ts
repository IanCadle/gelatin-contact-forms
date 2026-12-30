import { grid, raw } from '@gelatin/engine';
import type { MeshData } from '@gelatin/engine';

// The card as it lies on the table: landscape, as the form is laid out on it.
export const CARD_WIDTH = 1.56;
export const CARD_HEIGHT = 1.10;
export const CARD_HALF_W = CARD_WIDTH * 0.5;
export const CARD_HALF_H = CARD_HEIGHT * 0.5;

// The same sheet in the rig's frame. The plane is folded along the card's long axis, nose at the
// middle of the card's right edge, so here the sheet is narrow (X, across the spine) and long
// (Z, nose at -Z). The scene lays the rig on the table turned a quarter turn (`RIG_TO_CARD_YAW`),
// and every texture on it is drawn in this frame (see `cardToSheetCanvas`).
export const PAPER_WIDTH = CARD_HEIGHT;
export const PAPER_HEIGHT = CARD_WIDTH;
export const PAPER_HALF_W = PAPER_WIDTH * 0.5; // 0.55 m
export const PAPER_HALF_H = PAPER_HEIGHT * 0.5; // 0.78 m
export const RIG_TO_CARD_YAW = -Math.PI * 0.5;

// SEND button on the card, bottom right (aligned with paper-texture.ts and dom-overlay.ts).
export const SEND_UV_X = 0.815;
export const SEND_UV_Y = 0.81;
export const SEND_CARD_X = (SEND_UV_X - 0.5) * CARD_WIDTH;
export const SEND_CARD_Z = (SEND_UV_Y - 0.5) * CARD_HEIGHT;
export const SEND_BUTTON_RADIUS = 0.094;
export const SEND_BUTTON_HEIGHT = 0.015;

// The plane is the classic dart. Every crease is a straight ray from the nose, measured from the spine: the nose
// corners fold in on THETA_1 until the sheet's front edge lies along the spine, the slanted edges they leave fold in
// on THETA_2 the same way, then the spine closes into the keel and the wings fold back out on THETA_W.
// - Both folds stop just short of the spine: 2 * THETA_1 - 90 = 0.6 deg and 2 * THETA_2 - THETA_1 = 0.9 deg. That
//   strip is the room the folded layers need when the keel's walls close on each other.
// - THETA_2 is past the sheet's corner (19.4 deg), so the leading edge leaves through the side of the sheet, at 83 %
//   of the plane's length. Behind that point the sheet's own side edge is the short cut wing tip.
// - THETA_W is half of THETA_2: the keel is as deep as the wing is broad.
const DEG2RAD = Math.PI / 180;
export const THETA_W_DEG = 11.5;
export const THETA_2_DEG = 23.1;
export const THETA_1_DEG = 45.3;

/** Where the shut collar crosses the wing hinge: the hinge's mirror angle, and the hair's breadth it needs to go round the layers under it. */
const COLLAR_HINGE_DEG = 2 * THETA_2_DEG - THETA_W_DEG + 0.08;

/**
 * The creases of one side, spine outward. The dart lays the corner flap and the collar right across the wing hinge,
 * and the corner flap across the leading edge, so those layers are folded there too, with a crease of their own at
 * the mirrored angle. `sign` +1 is a valley (the printed front is inside the fold), -1 a mountain. `wraps` counts the
 * layers caught inside the fold: the sheet has to turn round them.
 */
const SIDE_CREASES: readonly { readonly deg: number; readonly sign: 1 | -1; readonly wraps: number }[] = [
  { deg: THETA_W_DEG, sign: -1, wraps: 0 }, // keel | wing
  { deg: THETA_2_DEG, sign: 1, wraps: 1 }, // wing | collar, the leading edge
  { deg: COLLAR_HINGE_DEG, sign: 1, wraps: 1.9 }, // collar over the wing | collar inside the keel
  { deg: THETA_1_DEG, sign: 1, wraps: 0 }, // collar | corner flap
  { deg: 2 * THETA_1_DEG - COLLAR_HINGE_DEG, sign: -1, wraps: 0.9 }, // the flap under the collar, at the hinge
  { deg: 2 * THETA_1_DEG - THETA_2_DEG, sign: -1, wraps: 0 }, // the flap inside the leading edge
  { deg: 2 * THETA_1_DEG - THETA_W_DEG, sign: 1, wraps: 1 }, // the flap on the wing, at the hinge
];
// Facets of one side in the same order; crease i lies between facets i and i + 1.
const KEEL = 0;
const WING = 1;
const COLLAR_IN_KEEL = 3;

const IDLE_SLAB_THICKNESS = 0.0014;
/** Four layers lie on each wing and each keel wall, so a pressed layer is thin: paper in proportion to the sheet. */
const FOLDED_SLAB_THICKNESS = 0.0005;
/** Thickness of one layer at the nose once the dart is closed, so the whole stack there stays near 0.5 mm. */
const NOSE_LAYER_THICKNESS = 0.00006;
/** The layers reach full thickness this far from the nose, all at the same distance, or they would cut each other. */
const NOSE_TAPER_M = 0.5;
/** How far the closed dart fold stays open. The gap is widest at the wing hinge and zero at the leading edge and nose. */
const COLLAR_SPRING_DEG = 2;
/** How far the collar panels lift off the table in the open sheet, before the dart fold proper (storyboard panel 01). */
const COLLAR_LIFT_DEG = 24;
/** Each keel wall from level once the spine is closed. The keel stays an open V, so its shaded inside shows from above. */
const KEEL_WALL_DEG = 73;
/**
 * The wings fold back out past the keel wall to this far below level, so they droop toward the tips. Seen from
 * one side, the far wing then faces up into the key light and the near wing faces the lens, out of it.
 */
const WING_DROOP_DEG = 8.3;
/** The corner flap starts to take the shape of the sheet under it when it is this far from lying flat. */
const FLAP_LANDS_FROM_DEG = 40;
/**
 * While the spine is only a soft valley, each keel facet's shading runs from its own tone at the spine to the
 * mean of itself and the wing panel at the hinge: a fold in an open sheet is a bend, and a flat wedge of one tone
 * between two sharp lines reads as a printed stripe. The blend is gone by this spine angle, where the keel is a real one.
 */
const KEEL_SOFT_UNTIL_DEG = 50;
/** Albedo lost along the bottom of that soft valley, where the two sides face each other. */
const VALLEY_OCCLUSION = 0.1;
/** Lowers the folded plane so the rig's origin sits between keel and wings. */
const KEEL_Y_OFFSET = -0.12;

// The free rear corner of the right wing panel lifts in a soft curl while the sheet is still open.
// It is a cylinder bend about a line that cuts the corner off, so the paper bends without stretching.
const CURL_ALONG_REAR = 0.228;
const CURL_ALONG_SIDE = 0.265;
const CURL_ROWS = 6;
/** Curvature of the curl at its fullest, 1/m. The corner itself is 0.17 m past the bend line. */
const CURL_MAX = 6.2;

// Vertex tints (albedo multipliers, 0..255). The cut edge of the sheet is a shade darker than its
// faces, which is what gives a sub-pixel edge its hint of thickness.
const TINT_EDGE = 198;
/** Deepest occlusion inside the closed keel, at the spine. Light only reaches it through the slot between the wings. */
const KEEL_OCCLUSION = 0.34;
/** Share of a tint's depth taken out of red, green and blue. */
const SHADE_WARMTH: readonly [number, number, number] = [0.92, 1.0, 1.24];
const SHADE_FACE = 0;
const SHADE_EDGE = 1;
const SHADE_KEEL_RIM = 2;
const SHADE_KEEL_NOSE = 3;
const SHADE_KEEL_SPINE = 4;

export interface OrigamiFoldAngles {
  /** Nose corner, valley fold on THETA_1 (0 .. pi): left side, right side. */
  readonly phi1: readonly [number, number];
  /** Dart, valley fold on THETA_2, which becomes the leading edge (0 .. ~pi): left side, right side. */
  readonly phi2: readonly [number, number];
  /** Center spine valley fold, per side from level (0 .. 73 deg). */
  readonly phiSpine: number;
  /** Wing mountain fold on THETA_W, back out from the keel wall to just past level (0 .. ~81 deg). */
  readonly phiWing: number;
  /** Curvature of the curl in the free rear corner, 1/m (0 = flat). */
  readonly curl: number;
  /** Paper thickness away from the nose (1.4 mm flat, 0.5 mm once pressed into the plane). */
  readonly slabThickness: number;
  /** Vertical offset that keeps the folded plane centered around local Y=0. */
  readonly yOffset: number;
}

export interface OrigamiPaperRig {
  /** Printed contact-form side of the sheet (opaque, single sided). */
  readonly frontMesh: MeshData;
  readonly frontPositions: Float32Array;
  readonly frontNormals: Float32Array;
  /** Blank back of the sheet plus the paper thickness along its outline (opaque, single sided). */
  readonly backMesh: MeshData;
  readonly backPositions: Float32Array;
  readonly backNormals: Float32Array;
  /** RGBA vertex tints, updated by `evaluate` (see TINT_EDGE and KEEL_OCCLUSION). */
  readonly frontColors: Uint8Array;
  readonly backColors: Uint8Array;
  /** Fold the sheet to the given angles, in place and without allocating. */
  evaluate(angles: OrigamiFoldAngles): void;
}

function clamp01(x: number): number {
  return x <= 0 ? 0 : x >= 1 ? 1 : x;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function smootherstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Writes 3x3 Rodrigues rotation matrix around unit axis (ux, uy, uz) by angle rad into out[0..8] (row-major). */
function setRodrigues3(ux: number, uy: number, uz: number, angle: number, out: Float32Array): void {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const omc = 1 - c;
  const xy = ux * uy * omc;
  const xz = ux * uz * omc;
  const yz = uy * uz * omc;
  const xs = ux * s;
  const ys = uy * s;
  const zs = uz * s;

  out[0] = c + ux * ux * omc;
  out[1] = xy - zs;
  out[2] = xz + ys;
  out[3] = xy + zs;
  out[4] = c + uy * uy * omc;
  out[5] = yz - xs;
  out[6] = xz - ys;
  out[7] = yz + xs;
  out[8] = c + uz * uz * omc;
}

/** Row-major 3x3 matrix multiply: out = a * b (aliasing-safe when out != a && out != b). */
function mulMat3(a: Float32Array, b: Float32Array, out: Float32Array): void {
  const a00 = a[0]!, a01 = a[1]!, a02 = a[2]!;
  const a10 = a[3]!, a11 = a[4]!, a12 = a[5]!;
  const a20 = a[6]!, a21 = a[7]!, a22 = a[8]!;

  const b00 = b[0]!, b01 = b[1]!, b02 = b[2]!;
  const b10 = b[3]!, b11 = b[4]!, b12 = b[5]!;
  const b20 = b[6]!, b21 = b[7]!, b22 = b[8]!;

  out[0] = a00 * b00 + a01 * b10 + a02 * b20;
  out[1] = a00 * b01 + a01 * b11 + a02 * b21;
  out[2] = a00 * b02 + a01 * b12 + a02 * b22;

  out[3] = a10 * b00 + a11 * b10 + a12 * b20;
  out[4] = a10 * b01 + a11 * b11 + a12 * b21;
  out[5] = a10 * b02 + a11 * b12 + a12 * b22;

  out[6] = a20 * b00 + a21 * b10 + a22 * b20;
  out[7] = a20 * b01 + a21 * b11 + a22 * b21;
  out[8] = a20 * b02 + a21 * b12 + a22 * b22;
}

/**
 * Fold angles for progress01 in [0, 1]:
 * - 0.02 .. 0.36: both nose corners fold in to the spine, one ahead of the other, while the collar panels behind
 *   them lift off the table and the spine sinks. At p = 0.26 every facet lies at its own angle:
 *   the corners most of the way over, showing their backs, the collars and wing panels tipped a few
 *   degrees either way, the free rear corner curled up.
 * - 0.28 .. 0.40: the curl is pressed flat again.
 * - 0.32 .. 0.46: the dart folds, one side ahead of the other, while the sheet is pressed flat under them: two
 *   collars that both reach the spine can only close over a flat one.
 * - 0.45 .. 0.57: the spine closes into the keel while the wings fold back out to just below level.
 * - after 0.57: the finished plane, rigid.
 */
export function evaluateFoldAngles(progress01: number): OrigamiFoldAngles {
  const p = clamp01(progress01);

  const phi1 = [smootherstep(0.02, 0.355, p) * Math.PI, smootherstep(0.07, 0.38, p) * Math.PI] as const;

  // Every crease relaxes a few degrees first, the way a pre-creased sheet buckles once it is lifted.
  const relax = smoothstep(0.03, 0.3, p) * (1 - smootherstep(0.32, 0.44, p));

  // Folded paper springs back a little, so the collar stands off the wing and its step casts a real shadow.
  const collarUp = COLLAR_LIFT_DEG * smoothstep(0.05, 0.27, p);
  const dart = (from: number, to: number): number =>
    (collarUp + (180 - COLLAR_SPRING_DEG - COLLAR_LIFT_DEG) * smootherstep(from, to, p)) * DEG2RAD;
  const phi2 = [dart(0.345, 0.46), dart(0.325, 0.445)] as const;

  // A soft center crease first, then the keel.
  const phiSpine = (18 * relax + KEEL_WALL_DEG * smootherstep(0.448, 0.56, p)) * DEG2RAD;
  const phiWing = (13 * relax + (KEEL_WALL_DEG + WING_DROOP_DEG) * smootherstep(0.452, 0.568, p)) * DEG2RAD;

  const curl = CURL_MAX * smoothstep(0.04, 0.24, p) * (1 - smootherstep(0.28, 0.4, p));

  const slabThickness = lerp(IDLE_SLAB_THICKNESS, FOLDED_SLAB_THICKNESS, smootherstep(0.18, 0.4, p));
  const yOffset = KEEL_Y_OFFSET * smootherstep(0.44, 0.565, p);

  return { phi1, phi2, phiSpine, phiWing, curl, slabThickness, yOffset };
}

/** The whole sheet as a fan of facets around the nose, left to right. Crease c lies between facets c and c + 1. */
const CREASES = [
  ...[...SIDE_CREASES].reverse().map((c) => ({ ...c, deg: -c.deg })),
  { deg: 0, sign: 1, wraps: 0 },
  ...SIDE_CREASES,
];
const RAY_ANGLES = [-90, ...CREASES.map((c) => c.deg), 90].map((deg) => deg * DEG2RAD);
const CREASE_COUNT = CREASES.length;
const FACET_COUNT = CREASE_COUNT + 1;
const SPINE_CREASE = SIDE_CREASES.length;
/** Facet `part` (KEEL, WING ...) of the left (0) or right (1) side. */
const facetAt = (side: number, part: number): number => (side === 0 ? SPINE_CREASE - part : SPINE_CREASE + 1 + part);
const SHEET_CORNER_ANGLE = Math.atan2(PAPER_HALF_W, PAPER_HEIGHT);
const CURL_FACET = facetAt(1, WING);

// Surface ids. Each vertex sits on one of these: a facet's front, a facet's back, or the round of a crease.
const FRONT = 0;
const BACK = FACET_COUNT;
const ROUND = FACET_COUNT * 2;
const SURFACE_COUNT = ROUND + CREASE_COUNT;
// Normal slots past the surfaces: the two keel facets' outer edges (see KEEL_SOFT_UNTIL_DEG), then the sheet's edge walls.
const KEEL_SOFT_NORMAL = SURFACE_COUNT;
const WALL_NORMAL = SURFACE_COUNT + 2;

/** Where the ray at a signed angle from the spine leaves the sheet, as nose-relative (x, z). */
function rayExit(angle: number): readonly [number, number] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const dist = Math.min(c > 1e-8 ? PAPER_HEIGHT / c : Infinity, PAPER_HALF_W / Math.max(Math.abs(s), 1e-8));
  return [dist * s, dist * c];
}

// The curl's bend line runs from CURL_A on the rear edge to CURL_B on the side edge.
const CURL_A: readonly [number, number] = [PAPER_HALF_W - CURL_ALONG_REAR, PAPER_HEIGHT];
const CURL_B: readonly [number, number] = [PAPER_HALF_W, PAPER_HEIGHT - CURL_ALONG_SIDE];
const CURL_CORNER: readonly [number, number] = [PAPER_HALF_W, PAPER_HEIGHT];
const CURL_SPAN = Math.hypot(CURL_ALONG_REAR, CURL_ALONG_SIDE);
/** Unit vector in the sheet, square to the bend line, pointing at the corner. */
const CURL_OUT: readonly [number, number] = [CURL_ALONG_SIDE / CURL_SPAN, CURL_ALONG_REAR / CURL_SPAN];

function curlDistance(pt: readonly [number, number]): number {
  const d = (pt[0] - CURL_A[0]) * CURL_OUT[0] + (pt[1] - CURL_A[1]) * CURL_OUT[1];
  return d < 1e-9 ? 0 : d;
}

/** The point of a ray where the layers reach full thickness. */
function rayTaper(angle: number): readonly [number, number] {
  return [NOSE_TAPER_M * Math.sin(angle), NOSE_TAPER_M * Math.cos(angle)];
}

function mix2(a: readonly [number, number], b: readonly [number, number], t: number): readonly [number, number] {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
}

/** One render mesh under construction. Vertices are stored flat on the sheet, relative to the nose. */
class SheetSurface {
  readonly rest: number[] = [];
  readonly facet: number[] = [];
  readonly surface: number[] = [];
  readonly normal: number[] = [];
  readonly uvs: number[] = [];
  readonly indices: number[] = [];
  /** Distance past the curl's bend line, metres (0 for almost every vertex). */
  readonly curl: number[] = [];
  /** One of the SHADE_ classes. */
  readonly shade: number[] = [];

  add(
    pt: readonly [number, number],
    facet: number,
    surface: number,
    normal = surface,
    uv?: readonly [number, number],
    shade = SHADE_FACE,
  ): number {
    this.rest.push(pt[0], pt[1]);
    this.facet.push(facet);
    this.surface.push(surface);
    this.normal.push(normal);
    this.uvs.push(...(uv ?? [(pt[0] + PAPER_HALF_W) / PAPER_WIDTH, pt[1] / PAPER_HEIGHT]));
    this.curl.push(facet === CURL_FACET ? Math.max(0, curlDistance(pt)) : 0);
    this.shade.push(shade);
    return this.facet.length - 1;
  }

  build(): { mesh: MeshData; positions: Float32Array; normals: Float32Array; colors: Uint8Array } {
    const positions = new Float32Array(this.facet.length * 3);
    const normals = new Float32Array(this.facet.length * 3);
    const colors = new Uint8Array(this.facet.length * 4).fill(255);
    const mesh = raw({
      positions,
      normals,
      uvs: new Float32Array(this.uvs),
      colors,
      indices: new Uint32Array(this.indices),
      computeDerivatives: false,
    });
    return { mesh, positions, normals, colors };
  }
}

/**
 * Builds the foldable sheet as one closed skin.
 *
 * Paper has thickness, so a fold turns about its inner face: valley folds about the front, mountain folds
 * about the back. A fold that wraps another layer turns about that layer's inner face instead, so both turn
 * about one axis and stay in contact. That alone stacks the layers one thickness apart, with no added gaps.
 * The outer face opens at the fold and a narrow rounded strip closes it. Upright walls exist only along the
 * sheet's real outline, so inner layers show no edges of their own.
 */
export function createOrigamiPaperRig(): OrigamiPaperRig {
  const nose: readonly [number, number] = [0, 0];
  const front = new SheetSurface();
  const back = new SheetSurface();
  const outlineWalls: { facet: number; nx: number; nz: number }[] = [];

  // The inside of the keel is shaded by how far the spine has closed (see `evaluate`). It is the front of the keel
  // facets and, further forward, the back of the collar layer that covers them.
  const insideKeel = (surface: number, pt: readonly [number, number]): number => {
    for (let side = 0; side < 2; side++) {
      const onKeel = surface === FRONT + facetAt(side, KEEL);
      if (!onKeel && surface !== BACK + facetAt(side, COLLAR_IN_KEEL)) continue;
      if (Math.hypot(pt[0], pt[1]) < 1e-9) return SHADE_KEEL_NOSE;
      const hinge = SIDE_CREASES[onKeel ? KEEL : COLLAR_IN_KEEL - 1]!.deg * DEG2RAD;
      return Math.abs(Math.atan2(Math.abs(pt[0]), pt[1]) - hinge) < 1e-6 ? SHADE_KEEL_RIM : SHADE_KEEL_SPINE;
    }
    return SHADE_FACE;
  };

  for (let f = 0; f < FACET_COUNT; f++) {
    const a0 = RAY_ANGLES[f]!;
    const a1 = RAY_ANGLES[f + 1]!;
    const taper0 = rayTaper(a0);
    const taper1 = rayTaper(a1);
    // `fan` is the facet beyond the taper. `outline` is the whole facet's boundary with every point of the
    // sheet's edge on it, the curl's own rows included.
    const fan: (readonly [number, number])[] = [taper0, rayExit(a0)];
    const outline: (readonly [number, number])[] = [nose, taper0, rayExit(a0)];
    const rows: (readonly [number, number])[][] = [];
    for (const corner of [-SHEET_CORNER_ANGLE, SHEET_CORNER_ANGLE]) {
      if (corner <= a0 || corner >= a1) continue;
      if (f !== CURL_FACET) {
        fan.push(rayExit(corner));
        outline.push(rayExit(corner));
        continue;
      }
      rows.push([CURL_A, CURL_B]);
      for (let r = 1; r < CURL_ROWS; r++) {
        const t = r / CURL_ROWS;
        rows.push([mix2(CURL_A, CURL_CORNER, t), mix2(CURL_B, CURL_CORNER, t)]);
      }
      rows.push([CURL_CORNER]);
      fan.push(CURL_A, CURL_B);
      outline.push(...rows.map((row) => row[0]!), ...rows.slice(0, -1).reverse().map((row) => row[1]!));
    }
    fan.push(rayExit(a1), taper1);
    outline.push(rayExit(a1), taper1);

    const ids = new Map<readonly [number, number], readonly [number, number]>();
    const idOf = (pt: readonly [number, number]): readonly [number, number] => {
      let id = ids.get(pt);
      if (!id) {
        const shade = insideKeel(FRONT + f, pt);
        const normal = shade === SHADE_KEEL_RIM ? KEEL_SOFT_NORMAL + (f - SPINE_CREASE) : FRONT + f;
        id = [
          front.add(pt, f, FRONT + f, normal, undefined, shade),
          back.add(pt, f, BACK + f, BACK + f, undefined, insideKeel(BACK + f, pt)),
        ];
        ids.set(pt, id);
      }
      return id;
    };
    const tri = (a: readonly [number, number], b: readonly [number, number], c: readonly [number, number]): void => {
      front.indices.push(idOf(a)[0], idOf(b)[0], idOf(c)[0]);
      back.indices.push(idOf(a)[1], idOf(c)[1], idOf(b)[1]);
    };
    tri(nose, taper0, taper1);
    for (let i = 1; i + 1 < fan.length; i++) tri(fan[0]!, fan[i]!, fan[i + 1]!);
    for (let r = 0; r + 1 < rows.length; r++) {
      const [a, b] = rows[r]!;
      const [an, bn] = rows[r + 1]!;
      if (bn) {
        tri(a!, an!, bn);
        tri(a!, bn, b!);
      } else {
        tri(a!, an!, b!);
      }
    }

    // Paper edge, only where the facet's side is an edge of the sheet and not a crease.
    for (let i = 0; i < outline.length; i++) {
      if ((i < 2 && f > 0) || (i >= outline.length - 2 && f < FACET_COUNT - 1)) continue;
      const a = outline[i]!;
      const b = outline[(i + 1) % outline.length]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const normal = WALL_NORMAL + outlineWalls.length;
      outlineWalls.push({ facet: f, nx: (a[1] - b[1]) / len, nz: (b[0] - a[0]) / len });
      const v = [a, b].flatMap((pt) => [FRONT, BACK].map((s) => back.add(pt, f, s + f, normal, [0.03, 0.5], SHADE_EDGE)));
      back.indices.push(v[0]!, v[1]!, v[2]!, v[2]!, v[1]!, v[3]!);
    }
  }

  // Rounded outside of each crease: left face, round, right face. A fold that wraps another layer stands open on
  // the inside too, and a flat strip closes it there.
  for (let c = 0; c < CREASE_COUNT; c++) {
    const line = [nose, rayTaper(RAY_ANGLES[c + 1]!), rayExit(RAY_ANGLES[c + 1]!)];
    const strip = (onBack: boolean, rows: readonly (readonly [facet: number, surface: number])[]): void => {
      const skin = onBack ? back : front;
      const ids = rows.map(([facet, surface]) =>
        // Where the strip borders the inside of the keel it takes the keel's rim shade, or a seam would show.
        line.map((pt) => skin.add(pt, facet, surface, surface, undefined, insideKeel(surface, pt))),
      );
      for (let r = 0; r + 1 < ids.length; r++) {
        for (let k = 0; k + 1 < line.length; k++) {
          const [ln, le] = [ids[r]![k]!, ids[r]![k + 1]!];
          const [rn, re] = [ids[r + 1]![k]!, ids[r + 1]![k + 1]!];
          if (onBack) skin.indices.push(le, rn, re, le, ln, rn);
          else skin.indices.push(le, re, rn, le, rn, ln);
        }
      }
    };
    const outerIsBack = CREASES[c]!.sign > 0;
    const [outer, inner] = outerIsBack ? [BACK, FRONT] : [FRONT, BACK];
    strip(outerIsBack, [[c, outer + c], [c, ROUND + c], [c + 1, outer + c + 1]]);
    if (CREASES[c]!.wraps > 0) strip(!outerIsBack, [[c, inner + c], [c + 1, inner + c + 1]]);
  }

  const frontOut = front.build();
  const backOut = back.build();

  const creaseX = RAY_ANGLES.map((a) => Math.sin(a));
  const creaseZ = RAY_ANGLES.map((a) => Math.cos(a));
  const facetRot = Array.from({ length: FACET_COUNT }, () => new Float32Array(9));
  const facetShift = new Float32Array(FACET_COUNT * 3); // in units of half the paper thickness
  const surfaceShift = new Float32Array(SURFACE_COUNT * 3); // same unit
  const normalDirs = new Float32Array((WALL_NORMAL + outlineWalls.length) * 3);
  const fold = new Float32Array(CREASE_COUNT);
  const rotTmp = new Float32Array(9);

  const turn = (from: number, to: number, crease: number, angle: number): void => {
    setRodrigues3(creaseX[crease + 1]!, 0, creaseZ[crease + 1]!, angle, rotTmp);
    mulMat3(facetRot[from]!, rotTmp, facetRot[to]!);
    // The axis lies on the inner face of the sheet, or of the layer it wraps.
    const { sign, wraps } = CREASES[crease]!;
    const reach = sign * (1 + 2 * wraps);
    for (let k = 0; k < 3; k++) {
      facetShift[to * 3 + k] =
        facetShift[from * 3 + k]! + reach * (facetRot[from]![k * 3 + 1]! - facetRot[to]![k * 3 + 1]!);
    }
  };

  /** Fold angles of one side's creases, in the order of SIDE_CREASES. */
  const foldSide = (side: number, phi1: number, phi2: number, phiWing: number): void => {
    // Once the dart is shut the collar lies across the hinge and is folded there with the wing, by as much more as
    // it springs open, so that its inner half still lies flat on the keel wall.
    const collar = (phiWing + Math.PI - phi2) * smoothstep(2.1, 3.1, phi2);
    // The corner flap comes over flat and takes the shape of the sheet below as it lands.
    const lands = smoothstep(Math.PI - FLAP_LANDS_FROM_DEG * DEG2RAD, Math.PI, phi1);
    const at = (i: number, angle: number): void => {
      fold[side === 0 ? SPINE_CREASE - 1 - i : SPINE_CREASE + 1 + i] = angle;
    };
    at(0, -phiWing);
    at(1, phi2);
    at(2, collar);
    at(3, phi1);
    at(4, -collar * lands);
    at(5, -phi2 * lands);
    at(6, phiWing * lands);
  };

  const curlOut = new Float32Array(3);
  const curlUp = new Float32Array(3);
  let curlK = 0;
  const shadeTint = new Uint8Array(5).fill(255);
  shadeTint[SHADE_EDGE] = TINT_EDGE;

  const write = (
    skin: SheetSurface,
    positions: Float32Array,
    normals: Float32Array,
    colors: Uint8Array,
    halfT: number,
    halfTNose: number,
    y: number,
  ): void => {
    for (let v = 0; v < skin.facet.length; v++) {
      const m = facetRot[skin.facet[v]!]!;
      const x = skin.rest[v * 2]!;
      const z = skin.rest[v * 2 + 1]!;
      const h = z === 0 && x === 0 ? halfTNose : halfT;
      const s = skin.surface[v]! * 3;
      const n = skin.normal[v]! * 3;
      const o = v * 3;
      positions[o] = m[0]! * x + m[2]! * z + h * surfaceShift[s]!;
      positions[o + 1] = m[3]! * x + m[5]! * z + h * surfaceShift[s + 1]! + y;
      positions[o + 2] = m[6]! * x + m[8]! * z + h * surfaceShift[s + 2]! - PAPER_HALF_H;
      normals[o] = normalDirs[n]!;
      normals[o + 1] = normalDirs[n + 1]!;
      normals[o + 2] = normalDirs[n + 2]!;

      // Paper in shade is lit by the warm set around it, so a tint loses most in the blue.
      const shadeDepth = 255 - shadeTint[skin.shade[v]!]!;
      colors[v * 4] = 255 - Math.round(shadeDepth * SHADE_WARMTH[0]);
      colors[v * 4 + 1] = 255 - Math.round(shadeDepth * SHADE_WARMTH[1]);
      colors[v * 4 + 2] = 255 - Math.round(shadeDepth * SHADE_WARMTH[2]);

      // Curl: roll the point round a cylinder that touches the sheet along the bend line.
      const d = skin.curl[v]!;
      if (d > 0 && curlK > 1e-6) {
        const sin = Math.sin(curlK * d);
        const versin = 1 - Math.cos(curlK * d);
        const along = sin / curlK - d;
        const up = versin / curlK;
        let nOut = 0;
        let nUp = 0;
        for (let k = 0; k < 3; k++) {
          nOut += normals[o + k]! * curlOut[k]!;
          nUp += normals[o + k]! * curlUp[k]!;
        }
        for (let k = 0; k < 3; k++) {
          positions[o + k] = positions[o + k]! + curlOut[k]! * along + curlUp[k]! * up;
          normals[o + k] = normals[o + k]! - curlOut[k]! * (nOut * versin + nUp * sin) + curlUp[k]! * (nOut * sin - nUp * versin);
        }
      }
    }
  };

  const evaluate = (angles: OrigamiFoldAngles): void => {
    fold[SPINE_CREASE] = 2 * angles.phiSpine;
    for (let side = 0; side < 2; side++) foldSide(side, angles.phi1[side]!, angles.phi2[side]!, angles.phiWing);

    // The two keel facets turn about the spine from level, then each side chains outward.
    for (let f = SPINE_CREASE; f <= SPINE_CREASE + 1; f++) {
      setRodrigues3(0, 0, 1, f === SPINE_CREASE ? -angles.phiSpine : angles.phiSpine, facetRot[f]!);
      for (let k = 0; k < 3; k++) facetShift[f * 3 + k] = (k === 1 ? 1 : 0) - facetRot[f]![k * 3 + 1]!;
    }
    for (let c = SPINE_CREASE + 1; c < CREASE_COUNT; c++) turn(c, c + 1, c, fold[c]!);
    for (let c = SPINE_CREASE - 1; c >= 0; c--) turn(c + 1, c, c, -fold[c]!);

    for (let f = 0; f < FACET_COUNT; f++) {
      for (let k = 0; k < 3; k++) {
        const n = facetRot[f]![k * 3 + 1]!;
        surfaceShift[(FRONT + f) * 3 + k] = facetShift[f * 3 + k]! + n;
        surfaceShift[(BACK + f) * 3 + k] = facetShift[f * 3 + k]! - n;
        normalDirs[(FRONT + f) * 3 + k] = n;
        normalDirs[(BACK + f) * 3 + k] = -n;
      }
    }
    for (let c = 0; c < CREASE_COUNT; c++) {
      // Facet normal turned half the fold: the outward middle of the rounded edge.
      const m = facetRot[c]!;
      const { sign, wraps } = CREASES[c]!;
      const lx = sign * creaseZ[c + 1]! * Math.sin(fold[c]! / 2);
      const ly = -sign * Math.cos(fold[c]! / 2);
      const lz = -sign * creaseX[c + 1]! * Math.sin(fold[c]! / 2);
      // Shading leans skyward where the round faces sideways: near the nose it is thinner than a pixel.
      const outY = m[3]! * lx + m[4]! * ly + m[5]! * lz;
      const lean = 2 * (1 - outY * outY);
      const len = Math.sqrt(1 + 2 * lean * outY + lean * lean);
      for (let k = 0; k < 3; k++) {
        const out = m[k * 3]! * lx + m[k * 3 + 1]! * ly + m[k * 3 + 2]! * lz;
        const axis = facetShift[c * 3 + k]! + sign * (1 + 2 * wraps) * m[k * 3 + 1]!;
        surfaceShift[(ROUND + c) * 3 + k] = axis + 2 * (1 + wraps) * out;
        normalDirs[(ROUND + c) * 3 + k] = (k === 1 ? out + lean : out) / len;
      }
    }
    for (let w = 0; w < outlineWalls.length; w++) {
      const { facet, nx, nz } = outlineWalls[w]!;
      const m = facetRot[facet]!;
      // The edge is thinner than a pixel, so its normal leans toward whichever face is up. A normal
      // straight out of the edge sits in the sheet's own shadow and breaks up into dark dashes.
      const lean = 3 * m[4]!;
      const len = Math.hypot(1, lean);
      for (let k = 0; k < 3; k++) {
        const out = m[k * 3]! * nx + m[k * 3 + 2]! * nz;
        normalDirs[(WALL_NORMAL + w) * 3 + k] = (out + lean * m[k * 3 + 1]!) / len;
      }
    }
    const soft = 1 - smoothstep(18 * DEG2RAD, KEEL_SOFT_UNTIL_DEG * DEG2RAD, angles.phiSpine);
    for (let side = 0; side < 2; side++) {
      const keel = facetRot[facetAt(side, KEEL)]!;
      const wing = facetRot[facetAt(side, WING)]!;
      let len = 0;
      for (let k = 0; k < 3; k++) {
        const n = keel[k * 3 + 1]! + soft * wing[k * 3 + 1]!;
        normalDirs[(KEEL_SOFT_NORMAL + side) * 3 + k] = n;
        len += n * n;
      }
      len = Math.sqrt(len) || 1;
      for (let k = 0; k < 3; k++) normalDirs[(KEEL_SOFT_NORMAL + side) * 3 + k] = normalDirs[(KEEL_SOFT_NORMAL + side) * 3 + k]! / len;
    }

    // Layers thin toward the nose as the dart closes, so the stack ends in a point.
    const halfT = angles.slabThickness * 0.5;
    const halfTNose = lerp(halfT, NOSE_LAYER_THICKNESS * 0.5, clamp01((angles.phi2[0] + angles.phi2[1]) / (2 * Math.PI)));
    const curlRot = facetRot[CURL_FACET]!;
    curlK = angles.curl;
    for (let k = 0; k < 3; k++) {
      curlOut[k] = curlRot[k * 3]! * CURL_OUT[0] + curlRot[k * 3 + 2]! * CURL_OUT[1];
      curlUp[k] = curlRot[k * 3 + 1]!;
    }
    // The keel's inner faces lose their light as the spine closes over them, most at the bottom.
    const closed = smoothstep(0.35, 1.0, Math.sin(angles.phiSpine)) * KEEL_OCCLUSION;
    shadeTint[SHADE_KEEL_RIM] = Math.round(255 * (1 - 0.45 * closed));
    shadeTint[SHADE_KEEL_NOSE] = Math.round(255 * (1 - 0.75 * closed));
    const valley = VALLEY_OCCLUSION * smoothstep(0, 0.3, Math.sin(angles.phiSpine));
    shadeTint[SHADE_KEEL_SPINE] = Math.round(255 * (1 - Math.max(closed, valley)));
    write(front, frontOut.positions, frontOut.normals, frontOut.colors, halfT, halfTNose, angles.yOffset);
    write(back, backOut.positions, backOut.normals, backOut.colors, halfT, halfTNose, angles.yOffset);
  };

  evaluate(evaluateFoldAngles(0));

  return {
    frontMesh: frontOut.mesh,
    frontPositions: frontOut.positions,
    frontNormals: frontOut.normals,
    backMesh: backOut.mesh,
    backPositions: backOut.positions,
    backNormals: backOut.normals,
    frontColors: frontOut.colors,
    backColors: backOut.colors,
    evaluate,
  };
}

// Height of the backdrop's shading veil above the backdrop itself, metres: a millimetre on the
// table, where the paper's shadow lies just above it, and more on the far cove and wall, where a
// millimetre is below the depth buffer's resolution and the two surfaces would fight.
const BACKDROP_VEIL_LIFT = 0.001;
const BACKDROP_VEIL_LIFT_FAR = 0.04;
// The veil is a warm grey whose opacity is the fall-off of the light: none at the upper left of
// the set, most at the right and toward the camera (247 down to about 232 on screen).
const BACKDROP_VEIL_RGB: readonly [number, number, number] = [0.1, 0.08, 0.03];
const BACKDROP_VEIL_MAX_ALPHA = 0.46;

/**
 * Studio cyclorama: a flat tabletop that curves up through a large-radius cove into an upright wall,
 * so no horizon line shows from any camera in the sequence.
 *
 * With `veil` it is the same sweep a millimetre nearer the camera, carrying the backdrop's shading as
 * vertex colour and opacity. The shading depends only on x and on the distance along the sweep,
 * never on height, so the cove has no tone of its own.
 */
export function createStudioCycloramaMesh(veil = false): MeshData {
  const width = 38;
  const wallHeight = 16;
  const coveR = 5.0;
  const flatDepth = 12.5;
  const zCoveStart = -2.6;
  const farLift = veil ? BACKDROP_VEIL_LIFT_FAR : 0;

  const arcLen = Math.PI * 0.5 * coveR;
  const totalLen = wallHeight + arcLen + flatDepth;

  const mesh = grid(
    veil ? 96 : 28,
    veil ? 120 : 44,
    (u: number, v: number) => {
      const x = (u - 0.5) * width;
      const s = (1 - v) * totalLen;
      if (s <= wallHeight) {
        const y = coveR + (wallHeight - s);
        const z = zCoveStart - coveR + farLift;
        return [x, y, z];
      }
      if (s <= wallHeight + arcLen) {
        const a = ((s - wallHeight) / arcLen) * (Math.PI * 0.5);
        const y = coveR - (coveR - farLift) * Math.sin(a);
        const z = zCoveStart - (coveR - farLift) * Math.cos(a);
        return [x, y, z];
      }
      const d = s - (wallHeight + arcLen);
      // The table's last metre before the cove ramps from one lift to the other.
      return [x, veil ? lerp(farLift, BACKDROP_VEIL_LIFT, smoothstep(0, 1, d)) : 0, zCoveStart + d];
    },
    { uvMode: 'unit', computeDerivatives: false },
  );
  if (!veil) return mesh;

  const uvs = mesh.uvs!;
  const count = mesh.positions.length / 3;
  const colors = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const x = mesh.positions[i * 3]!;
    // Distance along the sweep from the front of the cove, positive toward the camera.
    const along = (1 - uvs[i * 2 + 1]!) * totalLen - (wallHeight + arcLen) + zCoveStart;
    const fall = clamp01(0.63 * smoothstep(-2.6, 1.4, x) + 0.28 * smoothstep(-1.6, 1.9, along));
    colors[i * 4] = BACKDROP_VEIL_RGB[0];
    colors[i * 4 + 1] = BACKDROP_VEIL_RGB[1];
    colors[i * 4 + 2] = BACKDROP_VEIL_RGB[2];
    colors[i * 4 + 3] = fall * BACKDROP_VEIL_MAX_ALPHA;
  }
  return raw({ positions: mesh.positions, normals: mesh.normals, uvs, indices: mesh.indices, colors });
}

// Idle daylight: the table under the level card, darkened everywhere except where a window throws
// two soft diagonal bands of light across it. The card then stands out by being lighter than the
// table, with no outline. Bands are measured in metres along IDLE_LIGHT_ACROSS from the upper
// left corner of the idle frame.
const IDLE_LIGHT_SPAN_X = 9;
const IDLE_LIGHT_SPAN_Z = 7;
const IDLE_LIGHT_CELL = 0.07;
const IDLE_LIGHT_ACROSS: readonly [number, number] = [0.36, 0.93];
const IDLE_LIGHT_ORIGIN: readonly [number, number] = [-1.54, -0.91];
const IDLE_LIGHT_MAX_ALPHA = 0.38;

/** Shade of the idle table at world (x, z), 0 in full window light .. 1 in the room's own tone. */
function idleShade(x: number, z: number): number {
  const t = (x - IDLE_LIGHT_ORIGIN[0]) * IDLE_LIGHT_ACROSS[0] + (z - IDLE_LIGHT_ORIGIN[1]) * IDLE_LIGHT_ACROSS[1];
  const streak = smoothstep(0.02, 0.16, t) * (1 - smoothstep(0.38, 0.56, t));
  const pane = smoothstep(0.62, 0.86, t) * (1 - smoothstep(1.35, 2.0, t));
  // The main veil already takes the right of the set down; this layer does less there.
  const right = smoothstep(-1.8, 1.4, x);
  // Faded out before the layer's own rim and before the cove, where the table ends.
  const rim =
    (1 - smoothstep(3.2, 4.4, Math.abs(x))) * smoothstep(-2.5, -1.5, z) * (1 - smoothstep(2.4, 3.4, z));
  return (1 - 0.92 * streak - 0.3 * pane) * (1 - 0.8 * right) * rim;
}

export interface IdleDaylight {
  readonly mesh: MeshData;
  readonly colors: Float32Array;
  /** Writes the layer's opacity at `strength` (1 at idle, 0 once the sheet is off the table). */
  setStrength(strength: number): void;
}

export function createIdleDaylight(): IdleDaylight {
  const mesh = grid(
    Math.round(IDLE_LIGHT_SPAN_X / IDLE_LIGHT_CELL),
    Math.round(IDLE_LIGHT_SPAN_Z / IDLE_LIGHT_CELL),
    (u: number, v: number) => [(u - 0.5) * IDLE_LIGHT_SPAN_X, 0, (0.5 - v) * IDLE_LIGHT_SPAN_Z],
    { uvMode: 'unit', computeDerivatives: false },
  );
  const count = mesh.positions.length / 3;
  const shade = new Float32Array(count);
  const colors = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    shade[i] = idleShade(mesh.positions[i * 3]!, mesh.positions[i * 3 + 2]!) * IDLE_LIGHT_MAX_ALPHA;
    colors[i * 4] = BACKDROP_VEIL_RGB[0];
    colors[i * 4 + 1] = BACKDROP_VEIL_RGB[1];
    colors[i * 4 + 2] = BACKDROP_VEIL_RGB[2];
  }
  const setStrength = (strength: number): void => {
    for (let i = 0; i < count; i++) colors[i * 4 + 3] = shade[i]! * strength;
  };
  setStrength(1);
  return {
    mesh: raw({ positions: mesh.positions, normals: mesh.normals, uvs: mesh.uvs!, indices: mesh.indices, colors }),
    colors,
    setStrength,
  };
}
