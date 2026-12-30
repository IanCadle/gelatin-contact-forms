import {
  createScene,
  geom,
  mat4,
  vec3,
  type CameraPose,
  type TransformInput,
  type Vec3,
  type ViewerHandle,
} from '@gelatin/engine';
import { createRibbonTrail, type RibbonTrailHandle } from '@gelatin/engine/fx/trail';
import type {
  ContactSceneController,
  FormPhase,
  PaperQuadCorners,
  ShowcaseSceneMeta,
} from '../../core/types';
import { fitFov, uploadCanvas } from '../../core/viewer-util';
import { runHeavy } from './heavy';
import { blankSheets, createPigeonMaterials, createWindowCookies, DESK_SHADOW_GROUPS, IDLE_BEAM_TRAVEL, paintLightSheets, type PigeonMaterials, type WindowCookies } from './materials';
import {
  evaluatePigeonRig,
  PIGEON_FOLDED_WING_IDS,
  PIGEON_KNEE,
  PIGEON_OPEN_WING_IDS,
  PIGEON_PART_IDS,
  PIGEON_PERCH,
  PIGEON_TARSUS_LENGTH,
  pigeonBodyMatrix,
  pigeonRootMatrix,
  type PigeonMeshSet,
  type PigeonPoseParams,
} from './pigeon-rig';
import {
  createScrollGeometry,
  bendSealPart,
  BOLSTER_WANDER,
  deskMatrix,
  evaluateParchmentRoll,
  SCROLL_BOLSTER_RADIUS,
  SCROLL_HARDWARE_X,
  SCROLL_PAPER_Y,
  SCROLL_ROLLED_LENGTH,
  SCROLL_ROLLED_RADIUS,
  SCROLL_SEAL_ANGLE,
  SCROLL_SHEET_HEIGHT,
  SCROLL_SHEET_WIDTH,
  SCROLL_WAX_RADIUS,
  SCROLL_WAX_Z_IDLE,
  sunTravel,
  type ScrollGeometrySet,
} from './scroll-geom';

const META: ShowcaseSceneMeta = {
  id: 'scroll',
  sendLabel: 'SEND',
  dispatchedTitle: 'Message Dispatched',
  resetLabel: 'Send another',
  theme: 'parchment',
  durationSec: 4.6,
  toneMapping: 'pbr-neutral',
};

const ROOM_IDS = {
  deskTop: 'room-desk-top',
  rightWall: 'room-right-wall',
} as const;

/**
 * How far the right wall is drawn in for the pickup and the dispatch, where the storyboard has the
 * corner of the room inside the frame. It moves while the camera swings round, before the corner
 * comes into view; up to panel 02 it stands where no view of the desk from above can catch it.
 */
const RIGHT_WALL_DRAW_IN = -0.5;

/** The lamps the scene dims, by the order they are added in, which is how the viewer addresses them. */
const LAMP = { deskSun: 1, idleBeams: 2 } as const;

const SCROLL_IDS = {
  parchmentFront: 'scroll-parchment-front',
  parchmentBack: 'scroll-parchment-back',
  mainBolster: 'scroll-bolster-main',
  mainCapL: 'scroll-cap-main-l',
  mainCapR: 'scroll-cap-main-r',
  mainWalnutL: 'scroll-walnut-main-l',
  mainWalnutR: 'scroll-walnut-main-r',
  mainBrassL: 'scroll-brass-main-l',
  mainBrassR: 'scroll-brass-main-r',
  botBolster: 'scroll-bolster-bot',
  botCapL: 'scroll-cap-bot-l',
  botCapR: 'scroll-cap-bot-r',
  botWalnutL: 'scroll-walnut-bot-l',
  botWalnutR: 'scroll-walnut-bot-r',
  botBrassL: 'scroll-brass-bot-l',
  botBrassR: 'scroll-brass-bot-r',
  waxBody: 'wax-seal-body',
  sealShadow: 'wax-seal-shadow',
  waxText: 'wax-seal-text',
  ribbonBand: 'scroll-ribbon-band',
  ribbonTailL: 'scroll-ribbon-tail-l',
  ribbonTailR: 'scroll-ribbon-tail-r',
  feather0: 'downy-feather-0',
  feather1: 'downy-feather-1',
  feather2: 'downy-feather-2',
  feather3: 'downy-feather-3',
  featherShadow: 'downy-feather-shadow',
} as const;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

function smootherstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function evalCatmullRom(pts: readonly Vec3[], t01: number): Vec3 {
  const n = pts.length;
  if (n === 0) return [0, 0, 0];
  if (n === 1) return [...pts[0]!];
  const u = clamp01(t01) * (n - 1);
  const seg = Math.min(n - 2, Math.floor(u));
  const f = u - seg;
  const p0 = pts[Math.max(0, seg - 1)]!;
  const p1 = pts[seg]!;
  const p2 = pts[Math.min(n - 1, seg + 1)]!;
  const p3 = pts[Math.min(n - 1, seg + 2)]!;
  const f2 = f * f;
  const f3 = f2 * f;
  const out: Vec3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const a = p0[k]!;
    const b = p1[k]!;
    const c = p2[k]!;
    const d = p3[k]!;
    out[k] =
      0.5 *
      (2 * b +
        (-a + c) * f +
        (2 * a - 5 * b + 4 * c - d) * f2 +
        (-a + 3 * b - 3 * c + d) * f3);
  }
  return out;
}

/**
 * Breeze wisps: a few fine threads of lit dust that trail from under the carried scroll. They share
 * one lazy S and stay close together, each with a small wave and drift of its own (`drift` is how
 * far it has left the bundle by its end); the one with a `curl` radius hooks up and back on itself
 * at its end. All additive; the thread and its glow are both in the ribbon's profile. Lengths are
 * in metres.
 */
const WISP_SAMPLES = 72;
const WISPS: ReadonlyArray<{
  length: number;
  drift: number;
  phase: number;
  curl: number;
  width: number;
  alpha: number;
  color: Vec3;
}> = [
  { length: 0.74, drift: 0.0, phase: 0.0, curl: 0, width: 0.05, alpha: 0.8, color: [1.0, 1.0, 1.0] },
  { length: 0.66, drift: 0.026, phase: 1.9, curl: 0, width: 0.044, alpha: 0.75, color: [1.0, 0.98, 0.94] },
  { length: 0.8, drift: -0.03, phase: 3.7, curl: 0, width: 0.042, alpha: 0.7, color: [1.0, 0.96, 0.9] },
  { length: 0.5, drift: 0.05, phase: 5.2, curl: 0.034, width: 0.04, alpha: 0.7, color: [1.0, 0.98, 0.92] },
];

/** Layer bit shared by the back wall and the lamp that lights only it, and the same for the right wall. */
const WALL_LAYER = 2;
const CORNER_LAYER = 4;

/** Size of the seal on the finished roll relative to the idle button. */
const SEAL_ROLLED_SCALE = 0.72;
/** How high the seal lifts off the sheet to let the roll pass under it. */
const SEAL_LIFT = 0.13;

/**
 * The flying bird's shadow is drawn, not thrown: the camera sees the desk at so shallow an angle
 * that the true outline of raised wings is a pair of streaks. It is a body with a wing to either
 * side of `heading` (degrees from +X towards +Z), each `spread` degrees off it, curling `bend`
 * degrees further out with every stroke, and as long as `reach` times the bird's size, placed `throw` (x, z) metres off the bird per metre of its height.
 * At the pickup both wings reach left from the scroll, as on the storyboard, and open and close
 * with the stroke; once the bird is away the shadow lies under it against the wall, clear of the
 * dispatched message, wings across the frame with their tips towards the camera, which is what
 * keeps a bird's outline at that angle.
 */
const FLIGHT_SHADOW_PICKUP = { throw: [-0.6, 0.47], heading: 192, spreadUp: 20, spreadDown: 50, bend: 9, reach: 1.0, fat: 1 } as const;
const FLIGHT_SHADOW_AWAY = { throw: [-0.05, -1.18], heading: 114, spreadUp: 58, spreadDown: 70, bend: 10, reach: 1.1, fat: 1.35 } as const;

/**
 * Light balance. Idle is high-key so the form reads at a glance; once the camera drops to the desk
 * the fill falls away and the window takes over. Colours are linear. `paper` is a colour factor, `wax`
 * the seal's colour (the idle beam lies full on it, so it is darker there) and
 * `desk` the oak's own colour, with `grain` the strength of its figure. `rim` is the strength of
 * `rimLight`. `beams` and `window` are the two cookie lamps: the idle beams from overhead and the
 * panes of sun on the table. `shadowStrength` below 1 lifts the sun's shadows towards the soft,
 * light ones of the mockups; `shade` and `reach` are the depth of the shadows the desk top draws
 * for itself and how far they are thrown, as a fraction of the sun's true throw; `birdReach` is the
 * same for the perched bird alone, which is drawn standing while it really lies on its side.
 */
const LOOK_IDLE = { sun: 2.0, sunColor: [1, 0.93, 0.8] as Vec3, ambient: 1.9, rim: 1.0, exposure: 1.4, paper: [0.59, 0.595, 0.605] as Vec3, wax: [0.15, 0.012, 0.009] as Vec3, desk: [0.585, 0.56, 0.5] as Vec3, grain: 0, beams: 66, window: 0, shadowStrength: 0.8, shade: 0.5, reach: 0.95, birdReach: 0.65 };
const LOOK_ROOM = { sun: 1.2, sunColor: [1, 0.88, 0.72] as Vec3, ambient: 1.4, rim: 0, exposure: 1.3, paper: [0.68, 0.63, 0.55] as Vec3, wax: [0.202, 0.018, 0.014] as Vec3, desk: [0.72, 0.635, 0.51] as Vec3, grain: 1, beams: 0, window: 95, shadowStrength: 0.55, shade: 0.7, reach: 1.2 };

/** The light from the unseen side of the room: how far its four lamps stand from its middle, and how strong each is. */
const BOUNCE_SPREAD = 0.82;
const BOUNCE_POWER = 5.7;

/** Strength of the lamp on the right wall. */
const CORNER_WASH = 34;

/**
 * Glow of the paper once the roll is in the air. The sun is behind it there and the camera looks
 * at its shaded side; this stands in for the light the sunlit desk and wall throw back onto it.
 */
const PAPER_BOUNCE = 0.16;

/** Emissive of the fully fanned tail: see `pigeonTail` in materials.ts. */
const TAIL_GLOW = 0.035;

/** Where the window lamp aims on the desk, and how far up the sun's path it stands. */
const WINDOW_AIM: Vec3 = [0.08, 0, -0.05];
const WINDOW_DISTANCE = 6;

/**
 * Idle only: a broad, shadowless light from low beyond the top of the frame. Seen from straight
 * above, the sun alone lights a roller evenly from edge to edge; this puts the bright band on
 * its upper half and leaves the lower edge in shade, and barely touches the flat desk.
 */
const rimLight = (intensity: number): Array<{ dir: Vec3; color: Vec3; intensity: number; width: number }> =>
  intensity > 0.001 ? [{ dir: [-0.1, 0.22, -0.97], color: [1, 0.95, 0.86], intensity, width: 0.6 }] : [];

/**
 * Camera keys: `[progress, eye xyz, target xyz, fov]`. Idle looks straight down (the 4 mm eye
 * offset only fixes which way is up), so the form has no keystone. The other three are the
 * storyboard framings of panels 02, 03 and 04: from the front left, turned to the right, so the
 * far edge of the desk climbs to the right and its front right corner sits at the right border.
 */
const CAMERA_KEYS: ReadonlyArray<readonly [number, number, number, number, number, number, number, number]> = [
  [0.0, 0.0, 3.74, -0.066, 0.0, 0.0, -0.07, 25],
  [0.26, -0.33, 1.22, 1.14, 0.07, 0.1, 0.0, 34],
  [0.52, -1.158, 0.966, 2.898, 0.2, 0.186, -0.49, 20],
  [0.9, -1.461, 0.93, 2.955, 0.14, 0.16, -0.63, 18.2],
  [1.0, -1.49, 0.93, 2.97, 0.19, 0.185, -0.63, 18.2],
];

/**
 * Monotone cubic (Fritsch-Carlson) tangents for one camera channel: the path passes through every
 * key with continuous velocity and cannot overshoot a key, so the camera never doubles back.
 */
function monotoneTangents(xs: readonly number[], ys: readonly number[]): number[] {
  const n = xs.length;
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) slope.push((ys[i + 1]! - ys[i]!) / (xs[i + 1]! - xs[i]!));
  const m: number[] = new Array<number>(n).fill(0); // both ends rest
  for (let i = 1; i < n - 1; i++) {
    const s0 = slope[i - 1]!;
    const s1 = slope[i]!;
    if (s0 * s1 > 0) {
      const h0 = xs[i]! - xs[i - 1]!;
      const h1 = xs[i + 1]! - xs[i]!;
      m[i] = (3 * (h0 + h1)) / ((2 * h1 + h0) / s0 + (h1 + 2 * h0) / s1);
    }
  }
  return m;
}

const CAMERA_TIMES = CAMERA_KEYS.map((k) => k[0]);
const CAMERA_TANGENTS = [1, 2, 3, 4, 5, 6, 7].map((c) =>
  monotoneTangents(CAMERA_TIMES, CAMERA_KEYS.map((k) => k[c]!)),
);

/** Narrowest window (width over height) each view is framed for; below it the view widens. */
const IDLE_MIN_ASPECT = 0.86;
const FLIGHT_MIN_ASPECT = 1.3;

function evaluateCameraPose(p: number, viewer: ViewerHandle): CameraPose {
  const t = clamp01(p);
  let i = 0;
  while (i < CAMERA_KEYS.length - 2 && t > CAMERA_TIMES[i + 1]!) i++;
  const h = CAMERA_TIMES[i + 1]! - CAMERA_TIMES[i]!;
  const u = (t - CAMERA_TIMES[i]!) / h;
  const u2 = u * u;
  const u3 = u2 * u;
  const v = [0, 0, 0, 0, 0, 0, 0];
  for (let c = 0; c < 7; c++) {
    const y0 = CAMERA_KEYS[i]![c + 1]!;
    const y1 = CAMERA_KEYS[i + 1]![c + 1]!;
    const m = CAMERA_TANGENTS[c]!;
    v[c] =
      (2 * u3 - 3 * u2 + 1) * y0 +
      (u3 - 2 * u2 + u) * h * m[i]! +
      (-2 * u3 + 3 * u2) * y1 +
      (u3 - u2) * h * m[i + 1]!;
  }
  // Seen from straight above, a hair of sideways offset turns the whole picture. The sideways part
  // comes in slowly, so that the turn after Send takes a second and not four frames.
  v[0] = lerp(v[3]!, v[0]!, smoothstep(0, 0.22, t));
  const minAspect = lerp(IDLE_MIN_ASPECT, FLIGHT_MIN_ASPECT, smoothstep(0, 0.2, t));
  return { eye: [v[0]!, v[1]!, v[2]!], target: [v[3]!, v[4]!, v[5]!], fovDeg: fitFov(viewer, v[6]!, minAspect) };
}

/**
 * Flight path of the bird's root from p = 0.30: one knot per row, at the progress given. The clasp
 * at 0.52 is pulled exactly onto the waiting scroll in `applySceneState`.
 */
const FLIGHT_KNOTS: readonly Vec3[] = [
  [-1.02, 0.68, -0.30], // 0.30 in from the upper left
  [-0.42, 0.42, -0.06], // 0.41 swoop
  [0.03, 0.30, 0.06], // 0.52 flare over the scroll (panel 03)
  [0.22, 0.33, 0.00], // 0.71 climbing
  [0.47, 0.43, -0.12], // 0.90 upper right (panel 04)
  [0.51, 0.46, -0.16], // 1.00
];

function evalFlightPosition(p: number): Vec3 {
  let u: number;
  if (p <= 0.52) {
    u = lerp(0.0, 0.4, clamp01((p - 0.30) / 0.22));
  } else if (p <= 0.90) {
    u = lerp(0.4, 0.8, clamp01((p - 0.52) / 0.38));
  } else {
    // Ease out so the bird hangs at the end of the climb.
    const t = clamp01((p - 0.90) / 0.10);
    u = lerp(0.8, 1.0, t * (2 - t) * 0.5 + t * 0.5);
  }
  return evalCatmullRom(FLIGHT_KNOTS, u);
}

/**
 * Shed feathers: when and where each is shed, where it hangs in panel 03, and where it has got to
 * by `settle`. Those that land end lying flat on the desk.
 */
const FEATHER_PATHS: ReadonlyArray<{
  shed: number;
  from: Vec3;
  at52: Vec3;
  after: Vec3;
  settle: number;
  lands: boolean;
  rot: Vec3;
  spin: number;
  scale: number;
}> = [
  { shed: 0.36, from: [-0.62, 0.66, -0.20], at52: [-0.52, 0.42, -0.30], after: [-1.75, 0.20, -0.45], settle: 0.90, lands: false, rot: [1.15, 0.0, 0.2], spin: 0.5, scale: 1.6 },
  { shed: 0.42, from: [-0.40, 0.48, -0.08], at52: [-0.70, 0.27, -0.20], after: [-1.75, 0.10, -0.62], settle: 0.92, lands: false, rot: [1.0, 0.25, -0.2], spin: -0.4, scale: 1.5 },
  { shed: 0.33, from: [0.58, 1.12, -0.20], at52: [0.60, 0.56, -0.18], after: [1.50, 0.30, -0.52], settle: 0.84, lands: false, rot: [1.2, -0.2, 0.1], spin: 0.4, scale: 1.6 },
  { shed: 0.40, from: [-0.40, 0.50, -0.06], at52: [-0.36, 0.25, 0.02], after: [-0.62, 0.045, 0.165], settle: 0.84, lands: true, rot: [1.15, 0.1, 0.25], spin: 0.3, scale: 2.1 },
];
/**
 * How the landed feather lies (panel 04): its shaft across the view, quill to the left, and its
 * hollow face leaned up toward the lens, resting on the edge of its vane. Flat on the desk the
 * low camera would see it as a sliver.
 */
const FEATHER_REST_ROT: Vec3 = [0, 1.157, 0.98];

/** Wingbeats per second of send time while the bird works: take-off, braking and the climb. */
const BEAT_HZ = 6.3;
/** Beats per second of real time once the message is dispatched and the bird hangs in the air. */
const HOVER_HZ = 2.4;
/** Where the rolled scroll floats to be picked up, and how far it has shrunk by then (see section 3). */
const PICKUP_MARK: Vec3 = [0.05, 0.125, 0.07];
/**
 * Heading of the carried roll: along the table, its right end a little raised, so the camera on
 * the left sees it from the side with only a narrow ellipse of each end disc.
 */
const CARRY_ROT: Vec3 = [0.10, 0.0, 0.18];
/** Carried scroll size relative to the bird, and its length in the air relative to the roll on the desk. */
const CARRY_LENGTH = 0.8;
const CARRY_SCALE = 0.5;

/** Foot pad matrix: origin on the surface it stands on, +Y along `up`, +Z along `toe` (squared to `up`). */
function footMatrix(origin: Vec3, toe: Vec3, up: Vec3, scale: number): Float32Array {
  const ul = Math.hypot(up[0], up[1], up[2]) || 1;
  const ux = up[0] / ul, uy = up[1] / ul, uz = up[2] / ul;
  const d = toe[0] * ux + toe[1] * uy + toe[2] * uz;
  let zx = toe[0] - ux * d, zy = toe[1] - uy * d, zz = toe[2] - uz * d;
  const zl = Math.hypot(zx, zy, zz) || 1;
  zx /= zl;
  zy /= zl;
  zz /= zl;
  const xx = uy * zz - uz * zy, xy = uz * zx - ux * zz, xz = ux * zy - uy * zx;
  return new Float32Array([
    xx * scale, xy * scale, xz * scale, 0,
    ux * scale, uy * scale, uz * scale, 0,
    zx * scale, zy * scale, zz * scale, 0,
    origin[0], origin[1], origin[2], 1,
  ]);
}

/** A shadow caster as the desk material takes it: a segment on the desk with a radius at either end. */
type ShadowCone = readonly [ax: number, az: number, bx: number, bz: number, ra: number, rb: number];

const SILHOUETTE_SAMPLES = 360;
const silhouetteScratch = new Float32Array(SILHOUETTE_SAMPLES * 2);

/**
 * Shadow of one part of the bird as a chain of `cones` casters. The part's vertices are thrown onto
 * the desk along the light (`throwX`, `throwZ` per metre of height), and the chain runs down the
 * long axis of that outline, as wide at each station as the outline is there. So a wing seen edge
 * on by the sun throws a line and a spread one a fan. Returns the mean height of the part.
 */
function fitSilhouette(positions: Float32Array, matrix: Float32Array, throwX: number, throwZ: number, cones: number, out: ShadowCone[]): number {
  const count = positions.length / 3;
  const step = Math.max(1, Math.floor(count / SILHOUETTE_SAMPLES));
  const m = matrix;
  let n = 0;
  let mu = 0, mv = 0, height = 0;
  for (let i = 0; i < count && n < SILHOUETTE_SAMPLES; i += step) {
    const x = positions[i * 3]!, y = positions[i * 3 + 1]!, z = positions[i * 3 + 2]!;
    const wy = Math.max(0, m[1]! * x + m[5]! * y + m[9]! * z + m[13]!);
    const u = m[0]! * x + m[4]! * y + m[8]! * z + m[12]! + throwX * wy;
    const v = m[2]! * x + m[6]! * y + m[10]! * z + m[14]! + throwZ * wy;
    silhouetteScratch[n * 2] = u;
    silhouetteScratch[n * 2 + 1] = v;
    mu += u;
    mv += v;
    height += wy;
    n++;
  }
  mu /= n;
  mv /= n;
  let cuu = 0, cuv = 0, cvv = 0;
  for (let i = 0; i < n; i++) {
    const du = silhouetteScratch[i * 2]! - mu, dv = silhouetteScratch[i * 2 + 1]! - mv;
    cuu += du * du;
    cuv += du * dv;
    cvv += dv * dv;
  }
  const angle = 0.5 * Math.atan2(2 * cuv, cuu - cvv);
  const ax = Math.cos(angle), az = Math.sin(angle);
  let t0 = Infinity, t1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const t = (silhouetteScratch[i * 2]! - mu) * ax + (silhouetteScratch[i * 2 + 1]! - mv) * az;
    if (t < t0) t0 = t;
    if (t > t1) t1 = t;
  }
  const stations = cones + 1;
  const bin = (t1 - t0) / stations || 1e-6;
  const lo = new Array<number>(stations).fill(Infinity);
  const hi = new Array<number>(stations).fill(-Infinity);
  for (let i = 0; i < n; i++) {
    const du = silhouetteScratch[i * 2]! - mu, dv = silhouetteScratch[i * 2 + 1]! - mv;
    const k = Math.min(stations - 1, Math.floor((du * ax + dv * az - t0) / bin));
    const side = dv * ax - du * az;
    if (side < lo[k]!) lo[k] = side;
    if (side > hi[k]!) hi[k] = side;
  }
  let prev: [number, number, number] | null = null;
  for (let k = 0; k < stations; k++) {
    const radius = hi[k]! >= lo[k]! ? (hi[k]! - lo[k]!) * 0.5 : 0;
    const side = hi[k]! >= lo[k]! ? (hi[k]! + lo[k]!) * 0.5 : 0;
    // The end stations stand a radius in from the ends, so the round caps finish where the outline does.
    const inset = Math.min(radius, bin * 0.5);
    const t = k === 0 ? t0 + inset : k === stations - 1 ? t1 - inset : t0 + (k + 0.5) * bin;
    const here: [number, number, number] = [mu + ax * t - az * side, mv + az * t + ax * side, radius];
    if (prev) out.push([prev[0], prev[1], here[0], here[1], prev[2], here[2]]);
    prev = here;
  }
  return height / n;
}

/**
 * The bird's materials that load ahead of it (see `mount`). The open wings' two are left out: the engine
 * compiles materials with a depth setting of their own on the spot, which holds up all the others, but
 * takes no time once the plain blended shader is there.
 */
const EARLY_BIRD_MATERIALS = [
  'pigeonCoat', 'pigeonDown', 'pigeonShield', 'pigeonTail', 'pigeonBill', 'pigeonCere', 'pigeonEyeRing', 'pigeonEye',
  'pigeonLeg', 'leatherBand', 'downyFeather', 'featherShadow',
] as const;

export function createPigeonScene(): ContactSceneController {
  let mats: PigeonMaterials | null = null;
  let scrollGeom: ScrollGeometrySet | null = null;
  let pigeonMeshes: PigeonMeshSet | null = null;

  let trails: RibbonTrailHandle[] = [];
  let mounted = false;
  let disposed = false;

  let mode: 'idle' | 'animating' | 'dispatched' = 'idle';
  let progress = 0;
  let sendHovered = false;
  let hoverBlend = 0;
  let typingPulse = 0;
  let idleTime = 0;
  let lastRollUploaded = -1;
  let lastTailGlow = -1;
  let lastWingTint = -1;
  let lastHoverEmissive = -1;
  let lastLookBlend = -1;
  let lastSealBend = -1;
  let lastPaperBounce = -1;
  let lastSealShade = -1;
  let lastSeekApplied = -1;
  /** Clock time at which the dispatched screen began, or -1 while it is not showing. */
  let dispatchedAt = -1;

  const buildLamps = (cookies: WindowCookies) => {
    // The sun is the key light and the only shadow caster. The sky is the warm fill that colours the shade; the ground half of it is
    // darker, which is what rounds the rolls and the bird when seen from above.
    const scene = createScene({
      preset: 'studio',
      backgroundColor: '#3a3028',
      skyZenith: '#ffe2b8',
      skyHorizon: '#ffdcae',
      groundColor: '#5a4632',
      sunDir: sunTravel(0, 0).map((v) => -v) as Vec3,
      sunColor: LOOK_IDLE.sunColor,
      sunIntensity: LOOK_IDLE.sun,
      ambientIntensity: LOOK_IDLE.ambient,
      exposure: LOOK_IDLE.exposure,
      bloomStrength: 0.08,
      bloomThreshold: 0.95,
      softboxes: rimLight(LOOK_IDLE.rim),
    });

    // Window light on the back wall, which the sun itself never reaches. The lamp faces the wall
    // square on from the camera's side of the room and lights that wall alone (its own layer),
    // so nothing on the desk gets a second, shadowless key.
    scene.addLight({
      id: 'wall-wash',
      type: 'spot',
      pos: [0.4, 1.3, 4.5],
      dir: [0, -0.073, -1],
      color: [1, 0.99, 0.96],
      intensity: 50,
      range: 14,
      outerCone: 0.38,
      innerCone: 0.37,
      castShadow: false,
      cookie: cookies.wallWashCookie,
      cookieIntensity: 1,
      layerMask: WALL_LAYER,
    });

    // The sun through the window, for the room views: a lamp far up the sun's path whose cookie
    // is the window, so the panes of light and the soft bars between them fall on the desk, the
    // scroll and the bird alike. It casts no shadow; the sun itself does that.
    const windowPath = sunTravel(1, 0);
    scene.addLight({
      id: 'desk-sun',
      type: 'spot',
      pos: [
        WINDOW_AIM[0] - windowPath[0] * WINDOW_DISTANCE,
        WINDOW_AIM[1] - windowPath[1] * WINDOW_DISTANCE,
        WINDOW_AIM[2] - windowPath[2] * WINDOW_DISTANCE,
      ],
      dir: windowPath,
      color: [1, 0.97, 0.92],
      intensity: 0,
      range: 14,
      outerCone: 0.16,
      innerCone: 0.155,
      castShadow: false,
      cookie: cookies.deskSunCookie,
      cookieIntensity: 1,
    });

    // Idle: broad diagonal beams of window light across the desk and the form (see `createIdleBeamCookie`).
    scene.addLight({
      id: 'idle-beams',
      type: 'spot',
      pos: [-IDLE_BEAM_TRAVEL[0] * 5, -IDLE_BEAM_TRAVEL[1] * 5, -0.07 - IDLE_BEAM_TRAVEL[2] * 5],
      dir: [...IDLE_BEAM_TRAVEL],
      color: [1, 0.97, 0.9],
      intensity: LOOK_IDLE.beams,
      range: 12,
      outerCone: 0.42,
      innerCone: 0.415,
      castShadow: false,
      cookie: cookies.idleBeamCookie,
      cookieIntensity: 1,
    });

    // Window light on the right wall, which closes the corner behind the table: bright high up
    // and gone by the desk (see `createCornerWashCookie`). The gold is the wall's own colour. It
    // lights that wall alone.
    scene.addLight({
      id: 'corner-wash',
      type: 'spot',
      pos: [-2.2, 1.2, 0.4],
      dir: [1, -0.05, -0.25],
      color: [1, 0.98, 0.95],
      intensity: CORNER_WASH,
      range: 12,
      outerCone: 0.5,
      innerCone: 0.3,
      castShadow: false,
      cookie: cookies.cornerWashCookie,
      cookieIntensity: 1,
      layerMask: CORNER_LAYER,
    });

    // Daylight bounced off the unseen side of the room: lifts the back wall and the camera side of
    // the bird. It is a disk of light, 1.6 m in radius, that sits at desk height and aims up so the
    // desk top, calibrated for idle, gets next to none. The engine has a true area light for that, but
    // its code doubles the time every shader of the scene takes to compile. Four wide lamps at the
    // points that stand in best for the disk give the same light.
    const aim = vec3.normalize([0.52, 0.22, -0.83]) as Vec3;
    const side = vec3.normalize(vec3.cross(aim, [0, 1, 0])) as Vec3;
    const up = vec3.cross(side, aim) as Vec3;
    for (const [i, [u, v]] of ([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).entries()) {
      const at = (k: 0 | 1 | 2) => side[k] * u * BOUNCE_SPREAD + up[k] * v * BOUNCE_SPREAD;
      scene.addLight({
        id: `room-bounce-${i}`,
        type: 'spot',
        pos: [-1.6 + at(0), 0.02 + at(1), 3.4 + at(2)],
        dir: aim,
        color: '#fff1dc',
        intensity: BOUNCE_POWER,
        range: 12,
        // From straight ahead to the side, the lamp's edge falls off like light leaving a matt surface.
        outerCone: 1.56,
        innerCone: 0.01,
        castShadow: false,
      });
    }

    return scene;
  };

  /** The lit room with the scroll in it; the bird is still missing. */
  const buildStage = (cookies: WindowCookies, mats: PigeonMaterials, scrollGeom: ScrollGeometrySet) => {
    const scene = buildLamps(cookies);
    scene.addMaterial(mats.wall);
    scene.addMaterial(mats.wallRight);
    scene.addMaterial(mats.parchmentFront);
    scene.addMaterial(mats.parchmentBack);
    scene.addMaterial(mats.parchmentBolster);
    scene.addMaterial(mats.parchmentEndCap);
    scene.addMaterial(mats.walnut);
    scene.addMaterial(mats.brass);
    scene.addMaterial(mats.waxSealBase);
    scene.addMaterial(mats.sealShadow);
    scene.addMaterial(mats.waxSealText);
    scene.addMaterial(mats.silkRibbon);
    scene.addMaterial(mats.pigeonCoat);
    scene.addMaterial(mats.pigeonDown);
    scene.addMaterial(mats.pigeonShield);
    scene.addMaterial(mats.pigeonTail);
    scene.addMaterial(mats.pigeonWing);
    scene.addMaterial(mats.pigeonUnderwing);
    scene.addMaterial(mats.pigeonBill);
    scene.addMaterial(mats.pigeonCere);
    scene.addMaterial(mats.pigeonEyeRing);
    scene.addMaterial(mats.pigeonEye);
    scene.addMaterial(mats.pigeonLeg);
    scene.addMaterial(mats.leatherBand);
    scene.addMaterial(mats.downyFeather);
    scene.addMaterial(mats.featherShadow);

    const room = scrollGeom.room;
    // The top draws its own soft shadows, so it takes none from the sun.
    scene.add(ROOM_IDS.deskTop, room.deskTop, mats.desk, { isGround: true, dynamic: true, receiveShadow: false });
    scene.add('room-desk-frame', room.deskFrame, mats.desk);
    scene.add('room-floor', room.floor, mats.floor, { castShadow: false });
    scene.add('room-back-wall', room.backWall, mats.wall.id!, { castShadow: false, layerMask: 1 | WALL_LAYER });
    scene.add(ROOM_IDS.rightWall, room.rightWall, mats.wallRight.id!, { dynamic: true, castShadow: false, layerMask: 1 | CORNER_LAYER });

    // Deformable Cotton-Vellum Parchment Sheet
    scene.add(SCROLL_IDS.parchmentFront, scrollGeom.parchment.frontMesh, mats.parchmentFront.id!, {
      dynamic: true,
      castShadow: true,
      receiveShadow: true,
    });
    scene.add(SCROLL_IDS.parchmentBack, scrollGeom.parchment.backMesh, mats.parchmentBack.id!, {
      dynamic: true,
      castShadow: true,
      receiveShadow: true,
    });

    // Main Bolster + Dark Walnut Collars + Satin Brass Finials
    scene.add(SCROLL_IDS.mainBolster, scrollGeom.bolsterBody, mats.parchmentBolster.id!, { dynamic: true });
    scene.add(SCROLL_IDS.mainCapL, scrollGeom.bolsterEndCapLeft, mats.parchmentEndCap.id!, { dynamic: true });
    scene.add(SCROLL_IDS.mainCapR, scrollGeom.bolsterEndCapRight, mats.parchmentEndCap.id!, { dynamic: true });
    scene.add(SCROLL_IDS.mainWalnutL, scrollGeom.walnutCollarLeft, mats.walnut.id!, { dynamic: true });
    scene.add(SCROLL_IDS.mainWalnutR, scrollGeom.walnutCollarRight, mats.walnut.id!, { dynamic: true });
    scene.add(SCROLL_IDS.mainBrassL, scrollGeom.brassFinialLeft, mats.brass.id!, { dynamic: true });
    scene.add(SCROLL_IDS.mainBrassR, scrollGeom.brassFinialRight, mats.brass.id!, { dynamic: true });

    // Secondary (Bottom) Bolster
    scene.add(SCROLL_IDS.botBolster, scrollGeom.bolsterBody, mats.parchmentBolster.id!, { dynamic: true });
    scene.add(SCROLL_IDS.botCapL, scrollGeom.bolsterEndCapLeft, mats.parchmentEndCap.id!, { dynamic: true });
    scene.add(SCROLL_IDS.botCapR, scrollGeom.bolsterEndCapRight, mats.parchmentEndCap.id!, { dynamic: true });
    scene.add(SCROLL_IDS.botWalnutL, scrollGeom.walnutCollarLeft, mats.walnut.id!, { dynamic: true });
    scene.add(SCROLL_IDS.botWalnutR, scrollGeom.walnutCollarRight, mats.walnut.id!, { dynamic: true });
    scene.add(SCROLL_IDS.botBrassL, scrollGeom.brassFinialLeft, mats.brass.id!, { dynamic: true });
    scene.add(SCROLL_IDS.botBrassR, scrollGeom.brassFinialRight, mats.brass.id!, { dynamic: true });

    // Wax seal: the Send button.
    scene.add(SCROLL_IDS.waxBody, scrollGeom.waxBody.mesh, mats.waxSealBase.id!, { dynamic: true, castShadow: false, name: 'send-trigger' });
    scene.add(SCROLL_IDS.waxText, scrollGeom.waxSendText.mesh, mats.waxSealText.id!, { dynamic: true, castShadow: false, name: 'send-trigger' });
    // The seal's shadow is a soft blot under it (see section 4): the sun's own is as hard as the seal's edge.
    scene.add(SCROLL_IDS.sealShadow, scrollGeom.sealShadow, mats.sealShadow.id!, { dynamic: true, castShadow: false, receiveShadow: false });

    // Crimson & Gold Silk Ribbon
    scene.add(SCROLL_IDS.ribbonBand, scrollGeom.ribbonBand, mats.silkRibbon.id!, {
      dynamic: true,
      visible: false,
    });
    scene.add(SCROLL_IDS.ribbonTailL, scrollGeom.ribbonTailLeft, mats.silkRibbon.id!, {
      dynamic: true,
      visible: false,
    });
    scene.add(SCROLL_IDS.ribbonTailR, scrollGeom.ribbonTailRight, mats.silkRibbon.id!, {
      dynamic: true,
      visible: false,
    });

    return scene;
  };

  const addBird = (scene: ReturnType<typeof buildStage>, mats: PigeonMaterials, pigeonMeshes: PigeonMeshSet): void => {
    // 100% Procedural Museum-Craft Carrier Pigeon (seamless unified body + iridescent neck!)
    scene.add(PIGEON_PART_IDS.body, pigeonMeshes.body, mats.pigeonCoat.id!, { dynamic: true });
    scene.add(PIGEON_PART_IDS.plumage, pigeonMeshes.plumage, mats.pigeonDown.id!, { dynamic: true, castShadow: false });
    scene.add(PIGEON_PART_IDS.bill, pigeonMeshes.bill, mats.pigeonBill.id!, { dynamic: true });
    scene.add(PIGEON_PART_IDS.cere, pigeonMeshes.cere, mats.pigeonCere.id!, { dynamic: true });
    scene.add(PIGEON_PART_IDS.eyeRingLeft, pigeonMeshes.eyeRingLeft, mats.pigeonEyeRing.id!, { dynamic: true });
    scene.add(PIGEON_PART_IDS.eyeRingRight, pigeonMeshes.eyeRingRight, mats.pigeonEyeRing.id!, { dynamic: true });
    scene.add(PIGEON_PART_IDS.eyeLeft, pigeonMeshes.eyeLeft, mats.pigeonEye.id!, { dynamic: true });
    scene.add(PIGEON_PART_IDS.eyeRight, pigeonMeshes.eyeRight, mats.pigeonEye.id!, { dynamic: true });
    scene.add(PIGEON_PART_IDS.foldedWings, pigeonMeshes.foldedWings, mats.pigeonShield.id!, { dynamic: true });
    scene.add(PIGEON_PART_IDS.wingLeft, pigeonMeshes.wingLeft, mats.pigeonWing.id!, { dynamic: true, visible: false });
    scene.add(PIGEON_PART_IDS.wingRight, pigeonMeshes.wingRight, mats.pigeonWing.id!, { dynamic: true, visible: false });
    scene.add(PIGEON_PART_IDS.wingUnderLeft, pigeonMeshes.wingUnderLeft, mats.pigeonUnderwing.id!, { dynamic: true, visible: false, castShadow: false, receiveShadow: false });
    scene.add(PIGEON_PART_IDS.wingUnderRight, pigeonMeshes.wingUnderRight, mats.pigeonUnderwing.id!, { dynamic: true, visible: false, castShadow: false, receiveShadow: false });
    scene.add(PIGEON_PART_IDS.tail, pigeonMeshes.tail, mats.pigeonTail.id!, { dynamic: true });
    scene.add(PIGEON_PART_IDS.legLeft, pigeonMeshes.tarsus, mats.pigeonLeg.id!, { dynamic: true });
    scene.add(PIGEON_PART_IDS.legRight, pigeonMeshes.tarsus, mats.pigeonLeg.id!, { dynamic: true });
    scene.add(PIGEON_PART_IDS.legBand, pigeonMeshes.legBand, mats.leatherBand.id!, { dynamic: true });
    scene.add(PIGEON_PART_IDS.legBuckle, pigeonMeshes.legBuckle, mats.brass.id!, { dynamic: true });
    scene.add(PIGEON_PART_IDS.footLeft, pigeonMeshes.footLeft, mats.pigeonLeg.id!, { dynamic: true });
    scene.add(PIGEON_PART_IDS.footRight, pigeonMeshes.footRight, mats.pigeonLeg.id!, { dynamic: true });

    // Four Sculpted Luminous White Downy Feathers
    scene.add(SCROLL_IDS.feather0, pigeonMeshes.downyFeathers[0], mats.downyFeather.id!, { dynamic: true, visible: false });
    scene.add(SCROLL_IDS.feather1, pigeonMeshes.downyFeathers[1], mats.downyFeather.id!, { dynamic: true, visible: false });
    scene.add(SCROLL_IDS.feather2, pigeonMeshes.downyFeathers[2], mats.downyFeather.id!, { dynamic: true, visible: false });
    scene.add(SCROLL_IDS.feather3, pigeonMeshes.downyFeathers[3], mats.downyFeather.id!, { dynamic: true, visible: false });
    scene.add(SCROLL_IDS.featherShadow, pigeonMeshes.featherShadow, mats.featherShadow.id!, { dynamic: true, visible: false, castShadow: false, receiveShadow: false });
  };

  const getStageName = (p: number): string => {
    if (p < 0.30) return '02 · ROLL & SEAL';
    if (p < 0.64) return '03 · PICKUP';
    return '04 · DISPATCHED';
  };

  const applySceneState = (
    p: number,
    viewer: ViewerHandle,
    elapsedIdle: number,
    updateCamera: boolean,
    hoverSec = 0,
  ): void => {
    if (!scrollGeom || !pigeonMeshes) return;

    const edits: Array<TransformInput & { id: string }> = [];
    // Light blend: idle to the room views, and the sun coming round once the bird is away.
    const room = smootherstep(0.02, 0.22, p);
    const away = smootherstep(0.54, 0.8, p);
    const travel = sunTravel(room, away);

    // ------------------------------------------------------------------
    // 1. PARCHMENT ROLLING & BOLSTER CONVERGENCE (p: 0.02 -> 0.205)
    // ------------------------------------------------------------------
    const roll01 = smootherstep(0.02, 0.205, p);
    const rollState = evaluateParchmentRoll(scrollGeom.parchment, roll01);

    if (Math.abs(roll01 - lastRollUploaded) > 1e-5) {
      viewer.updateMeshVertices(SCROLL_IDS.parchmentFront, {
        positions: scrollGeom.parchment.frontPositions,
        normals: scrollGeom.parchment.frontNormals,
      });
      viewer.updateMeshVertices(SCROLL_IDS.parchmentBack, {
        positions: scrollGeom.parchment.backPositions,
        normals: scrollGeom.parchment.backNormals,
      });
      lastRollUploaded = roll01;
    }

    // ------------------------------------------------------------------
    // 2. CARRIER PIGEON CHOREOGRAPHY
    // ------------------------------------------------------------------
    // Perched cleanly beside the upper-right of the upright portrait scroll in a charming 3/4
    // presentation matching v1-scroll-pigeon-hero.jpg — showing sculpted head, chalky cere,
    // glossy amber-ringed eye, shimmering emerald-violet neck, bold double wingbars & visible coral feet!
    const idleScale = PIGEON_PERCH.scale;
    // Idle is seen from straight above, so the perch is a cheat: the bird leans away from the lens
    // (roll) until the camera sees its flank the way a standing bird looks from a raised
    // three-quarter view, with both feet flat on the desk so they throw real contact shadows.
    const perchedPos: Vec3 = [...PIGEON_PERCH.pos];
    const perchedYaw = PIGEON_PERCH.rot[1];
    const perchedLean = PIGEON_PERCH.rot[2];
    const perchedFeet: readonly [Vec3, Vec3] = [
      [perchedPos[0] + 0.015, 0, perchedPos[2] + 0.140],
      [perchedPos[0] - 0.060, 0, perchedPos[2] + 0.108],
    ];
    const perchedToe: Vec3 = [-0.62, 0, 0.78];
    const deskUp: Vec3 = [0, 1, 0];
    // The perched head: carried low and forward, bill pointing down at the desk. The take-off starts from it.
    const IDLE_HEAD = { yaw: 0.30, pitch: 0.50, stretch: 0 } as const;

    let pigeonPose: Omit<PigeonPoseParams, 'footLeft' | 'footRight'>;
    // Legs: swing of the shank about the knee (0 straight down, positive back) and of the foot on
    // the shank; `plant` pins the feet to the desk and `clasp` to the carried scroll instead.
    let legSwing = 0;
    let footSwing = 0;
    let plant = 0;
    let clasp = 0;
    let pickupPull = 0;
    /** 1 with the wings at the top of a stroke, 0 at the bottom; 0 on the ground. */
    let wingRaise = 0;
    const dispatchHero = smoothstep(0.68, 0.92, p);
    const birdScaleInFlight = lerp(1.02, 1.18, smoothstep(0.30, 0.46, p)) * lerp(1, 0.62, dispatchHero);
    const carryScale = birdScaleInFlight * CARRY_SCALE * lerp(1, 0.86, dispatchHero);

    if (p <= 0.0001) {
      const breath = Math.sin(elapsedIdle * 2.1) * 0.5 + 0.5;
      // Slow look-around with a quick glance now and then; typing pulls the gaze onto the form.
      const glance = smoothstep(0.86, 0.94, Math.sin(elapsedIdle * 0.37 + 1.3)) * (1 - typingPulse);
      const idleHeadSway = Math.sin(elapsedIdle * 0.85) * 0.05 + glance * 0.30;
      const lookAtTyping = typingPulse * 0.22;
      const perk = hoverBlend;

      pigeonPose = {
        pos: [perchedPos[0], perchedPos[1] + perk * 0.006, perchedPos[2]],
        scale: idleScale,
        rot: [PIGEON_PERCH.rot[0] - perk * 0.04, perchedYaw + idleHeadSway * 0.10, perchedLean],
        breath,
        headYaw: IDLE_HEAD.yaw + lookAtTyping - idleHeadSway + perk * 0.05,
        headPitch: IDLE_HEAD.pitch + lookAtTyping * 0.3 - perk * 0.10 - glance * 0.12,
        headRoll: -0.10 - lookAtTyping * 0.10,
        neckStretch: IDLE_HEAD.stretch + perk * 0.5 + glance * 0.3,
        bodyLean: 0,
        wingSpread: 0,
        wingFlap: 0,
        wingSweep: 0,
        wingTwist: 0,
        wingFlex: 0,
        wingHandRoll: 0,
        wingLoad: 0,
        wingBank: 0,
        wingSkew: 0,
        tailFan: 0.26 + perk * 0.06,
        tailPitch: 0.05,
        tailRoll: -0.95,
        toeCurl: 0,
        wrapRadius: 0.03,
      };
      plant = 1;
    } else if (p < 0.30) {
      // 01 -> 02: crouch, push off, and fly out low across the head of the scroll to the left, so
      // the take-off happens inside the frame the camera is closing on. It is gone before panel 02.
      const crouchT = smoothstep(0.01, 0.045, p) * (1 - smoothstep(0.05, 0.09, p));
      const launchT = smootherstep(0.058, 0.205, p);
      const spreadT = smoothstep(0.032, 0.09, p);

      const takeoffPos = evalCatmullRom(
        [
          perchedPos,
          [0.44, 0.36, -0.10],
          [-0.55, 0.62, -0.10],
          [-2.7, 1.0, -0.20],
        ],
        launchT,
      );
      takeoffPos[1] -= crouchT * 0.022;

      // The first stroke is an upstroke out of the fold; from there it beats at full rate.
      const beat = (p - 0.038) * META.durationSec * BEAT_HZ * Math.PI * 2;
      const beatSin = Math.sin(beat);
      const beatCos = Math.cos(beat);
      const air = smoothstep(0.058, 0.10, p);
      pigeonPose = {
        pos: [takeoffPos[0], takeoffPos[1] - beatSin * 0.010 * air, takeoffPos[2]],
        scale: lerp(idleScale, 1.0, launchT),
        rot: [lerp(-0.10, -0.30, spreadT) + crouchT * 0.10, lerp(perchedYaw, -1.5, launchT), lerp(perchedLean, -0.15, smoothstep(0.055, 0.13, p))],
        breath: 0.5,
        headYaw: lerp(IDLE_HEAD.yaw, 0.0, spreadT),
        headPitch: lerp(IDLE_HEAD.pitch, 0.10, spreadT) + crouchT * 0.2,
        headRoll: 0,
        neckStretch: spreadT * 0.65 - crouchT * 0.4,
        bodyLean: air,
        wingSpread: spreadT,
        wingFlap: 0.16 + beatSin * 0.78,
        wingSweep: 0.06 - beatSin * 0.10,
        wingTwist: beatCos * 0.20,
        wingFlex: Math.max(0, beatCos) * 0.8,
        wingHandRoll: -beatCos * 0.30,
        wingLoad: 0.2 + Math.max(0, -beatCos) * 0.9,
        wingBank: 0,
        wingSkew: 0,
        tailFan: spreadT * 0.8,
        tailPitch: lerp(0.10, -0.30, spreadT),
        tailRoll: 0,
        toeCurl: launchT > 0 ? smoothstep(0.065, 0.14, p) * 0.55 : 0,
        wrapRadius: 0.02,
      };
      plant = 1 - smoothstep(0.060, 0.082, p);
      legSwing = lerp(-0.25, 1.75, smoothstep(0.068, 0.15, p));
      footSwing = lerp(0.25, 0.5, smoothstep(0.068, 0.15, p));
    } else {
      // 02 -> 04: swoop in, flare and clasp at 0.52, then climb away.
      const flightPos = evalFlightPosition(p);
      const nextPos = evalFlightPosition(Math.min(1.0, p + 0.015));
      const birdScale = birdScaleInFlight;
      const dx = nextPos[0] - flightPos[0];
      const dy = nextPos[1] - flightPos[1];
      const dz = nextPos[2] - flightPos[2];

      const pickupHero = Math.exp(-Math.pow((p - 0.52) / 0.11, 2));
      const hero = Math.max(pickupHero, dispatchHero);

      const bodyYaw = lerp(0.90, 1.0, Math.max(pickupHero, dispatchHero));
      const climbSlope = Math.atan2(dy, Math.hypot(dx, dz));
      // Nose up over the scroll, closer to level once it is under way.
      const bodyPitch = -climbSlope * 0.3 - 0.05 - pickupHero * 0.30 - dispatchHero * 0.22;

      // Both key frames (0.52 and 0.90) sit at the top of an upstroke, and so does the end. Four
      // braking beats bring the bird in, with a short glide in the middle of the swoop; the loaded
      // climb beats at full rate. On the dispatched screen it hangs on slow, shallow beats.
      // The counts also put the wings high at 0.46, 0.65 and 0.78, where stills are taken: level
      // with the lens a wing is only an edge.
      const climbBeats = 12;
      // The climb's beats run a shade late in the middle, which is what brings 0.65 and 0.78 to the top of a stroke.
      const climb = clamp01((p - 0.52) / 0.38);
      const lastBeats = Math.round(0.10 * META.durationSec * BEAT_HZ);
      const beats =
        p <= 0.52 ? ((p - 0.52) / 0.22) * 4
        : p <= 0.90 ? climb * climbBeats - 0.3 * climb * Math.sin(Math.PI * climb)
        : ((p - 0.90) / 0.10) * lastBeats + hoverSec * HOVER_HZ;
      const hover = 1 - Math.exp(-hoverSec * 2.5);
      const beatPhase = Math.PI * 0.5 + beats * Math.PI * 2;
      const glide = smoothstep(0.31, 0.35, p) * (1 - smoothstep(0.39, 0.44, p));
      const work = 1 - 0.8 * glide;
      const beatSin = lerp(0.55, Math.sin(beatPhase), work);
      const beatCos = Math.cos(beatPhase) * work;
      // 1 at the top of the stroke, 0 at the bottom. The wing dwells at both ends and is quick
      // through the level between them, where the lens sees it edge on.
      const raised = 0.5 + 0.5 * Math.sign(beatSin) * Math.abs(beatSin) ** 0.6;
      wingRaise = raised;
      // The body rides against the wings: it sinks on the upstroke and is lifted by the downstroke.
      // Not while it settles on the scroll, which hangs still in the air.
      const onMark = p <= 0.52 ? smoothstep(0.43, 0.52, p) : 1 - smoothstep(0.52, 0.56, p);
      const heave = (-beatSin * lerp(0.010, 0.016, hover) + Math.sin(hoverSec * 1.1) * 0.012 * hover) * (1 - onMark);

      const reachT = smoothstep(0.40, 0.49, p);
      // The camera is on the bird's right from the flare onward. There the wings are carried a
      // little apart, the near one back and the far one forward, so both show.
      const shown = smoothstep(0.40, 0.50, p);

      pigeonPose = {
        pos: [flightPos[0], flightPos[1] + heave, flightPos[2]],
        rot: [bodyPitch + beatCos * 0.03, bodyYaw, 0.02],
        scale: birdScale,
        breath: 0.4,
        headYaw: lerp(0.18, 0.26, pickupHero) + dispatchHero * 0.12,
        headPitch: 0.16 + 0.06 * pickupHero - beatCos * 0.02,
        headRoll: -0.05 * pickupHero,
        neckStretch: lerp(0.48, 0.0, Math.max(pickupHero, dispatchHero)),
        bodyLean: 1,
        wingSpread: 1.0,
        // A full stroke: from a high V down well past level. The camera looks at the bird from the
        // side, where a level wing is a line; hung below the body it shows its back as a fan. It
        // trails a little there, clear of the scroll's end. Hovering, the wings stay in the V.
        // Between the two key frames the strokes are shallower, which keeps the tips in the frame.
        wingFlap: lerp(lerp(-0.55, 0.55, hover), lerp(0.85, 1.5 - 0.12 * pickupHero, hero), raised),
        wingSweep: lerp(lerp(0.70, -0.14, hover), lerp(-0.10, -0.275, pickupHero), raised),
        wingSkew: lerp(0.12, lerp(0.35, 0.525, pickupHero), shown) * lerp(0.4, 1, raised),
        // Between the ends of the stroke the wing turns about its length: leading edge down on
        // the way down, which shows the lens its back, and up on the way up, which shows its
        // lining. Untwisted it would pass the level of the lens as a line. Low on the upstroke
        // it stays flat: there it trails behind the body and shows its back as it is. So it does
        // at the top, where it stands clear of the lens anyway and the twist would only narrow it.
        wingTwist: beatCos * lerp(0.75, 0.32, hover) * (beatCos > 0 ? smoothstep(0.18, 0.36, raised) : 1 - smoothstep(0.6, 0.95, raised)),
        // On the upstroke elbow and wrist give and the hand trails, as a pigeon's does.
        wingFlex: Math.max(0, beatCos) * lerp(1.4, 0.4, hover),
        wingHandRoll: -beatCos * 0.28,
        wingLoad: 0.25 + Math.max(0, -beatCos) * 0.85,
        // The far wing is carried lower than the near one and turned to face the lens, most of
        // all in the two key frames, where it leans forward over the head as in the panels.
        wingBank: (-0.25 - 0.41 * hero - 0.20 * pickupHero) * shown * raised,
        wingTwistLeft: (-0.6 * pickupHero + -0.25 * dispatchHero) * shown * raised,
        tailFan: lerp(0.7, 0.85, Math.max(pickupHero, dispatchHero)),
        tailPitch: -0.16 - 0.09 * pickupHero + beatSin * 0.03,
        // Turned toward the camera so the fan shows its face and never closes to a line.
        tailRoll: lerp(0.2, 0.55, shown),
        toeCurl: lerp(0.5, 0.12, reachT * (1 - smoothstep(0.495, 0.52, p))) * (1 - smoothstep(0.495, 0.52, p)) + smoothstep(0.495, 0.52, p),
        wrapRadius: 0.03,
      };
      legSwing = lerp(1.75, -0.30, reachT);
      footSwing = lerp(0.5, 0.15, reachT);
      clasp = smoothstep(0.47, 0.515, p);
      // The bird comes down exactly onto the waiting scroll: by 0.52 its grip is on the mark, and
      // it leaves the mark for its path again over the next beats.
      pickupPull = p <= 0.52 ? onMark : 1 - smoothstep(0.52, 0.62, p);
    }

    // Feet. In the air they hang from the knees at the leg swing; planted, they lie on the desk;
    // clasped, they sit on top of the carried scroll, one either side of the ribbon, with the
    // toes wrapped round it.
    const birdScale = pigeonPose.scale ?? 1;
    const inFlight = p >= 0.30;
    const scrollRadius = (SCROLL_ROLLED_RADIUS + 0.004) * (inFlight ? carryScale : 1);
    // The scroll hangs where relaxed legs would hold it: a shank's length under the knees.
    // A little ahead of the knees: the legs reach forward for it under the breast.
    const gripLocal: Vec3 = [0, PIGEON_KNEE[1] - PIGEON_TARSUS_LENGTH * 0.86 - scrollRadius / birdScale, PIGEON_KNEE[2] + 0.026];
    if (pickupPull > 0) {
      // Coming in, the grip is drawn onto the mark. Leaving, the bird keeps the offset it had on
      // the mark and loses it gradually, so it joins its path again without a step.
      const from = p <= 0.52 ? pigeonPose : { ...pigeonPose, pos: evalFlightPosition(0.52) };
      const grip = mat4.transformPoint(pigeonBodyMatrix(from), gripLocal) as Vec3;
      pigeonPose.pos = [
        pigeonPose.pos[0] + (PICKUP_MARK[0] - grip[0]) * pickupPull,
        pigeonPose.pos[1] + (PICKUP_MARK[1] - grip[1]) * pickupPull,
        pigeonPose.pos[2] + (PICKUP_MARK[2] - grip[2]) * pickupPull,
      ];
    }
    const rootMat = pigeonRootMatrix(pigeonPose);
    const bodyMat = pigeonBodyMatrix(pigeonPose);
    const birdDir = (v: Vec3): Vec3 => {
      const x = rootMat[0]! * v[0] + rootMat[4]! * v[1] + rootMat[8]! * v[2];
      const y = rootMat[1]! * v[0] + rootMat[5]! * v[1] + rootMat[9]! * v[2];
      const z = rootMat[2]! * v[0] + rootMat[6]! * v[1] + rootMat[10]! * v[2];
      const l = Math.hypot(x, y, z) || 1;
      return [x / l, y / l, z / l];
    };
    const carryCenterPos = mat4.transformPoint(bodyMat, gripLocal) as Vec3;

    // ------------------------------------------------------------------
    // 3. SCROLL ROOT POSE: rolled on the desk, floated up to the mark, then in the bird's grip
    // ------------------------------------------------------------------
    // Once sealed, the roll rises off the desk, turns to the bird's line and draws in to a size
    // the bird can carry; it does this slowly while the camera pulls back. From 0.52 it is in the grip.
    const sealFloat = smoothstep(0.20, 0.26, p);
    const presentT = smootherstep(0.30, 0.47, p);
    const carryT = smootherstep(0.48, 0.52, p);
    const deskRollPos: Vec3 = [0, rollState.mainBolsterY, rollState.mainBolsterZ];
    const waiting = lerp3([deskRollPos[0], deskRollPos[1] + sealFloat * 0.015, deskRollPos[2]], PICKUP_MARK, presentT);
    const scrollPos: Vec3 = p >= 0.52 ? carryCenterPos : waiting;
    const scrollScale = lerp(1, carryScale, presentT);
    const scrollRot: Vec3 = [CARRY_ROT[0] * presentT, (CARRY_ROT[1] - dispatchHero * 0.14) * presentT, CARRY_ROT[2] * presentT];

    const carryRotMat = mat4.fromTRS(null, scrollRot);
    const birdLeft = birdDir([1, 0, 0]);
    const axisSign = carryRotMat[0]! * birdLeft[0] + carryRotMat[1]! * birdLeft[1] + carryRotMat[2]! * birdLeft[2] >= 0 ? 1 : -1;
    const scrollAxis: Vec3 = [carryRotMat[0]! * axisSign, carryRotMat[1]! * axisSign, carryRotMat[2]! * axisSign];
    const birdForward = birdDir([0, 0, 1]);

    const footPose = (side: 1 | -1): Float32Array => {
      const knee = mat4.transformPoint(bodyMat, [side * PIGEON_KNEE[0], PIGEON_KNEE[1], PIGEON_KNEE[2]]) as Vec3;
      const shank = birdDir([side * 0.05, -Math.cos(legSwing), -Math.sin(legSwing)]);
      const footAngle = legSwing + footSwing;
      let up = birdDir([0, Math.cos(footAngle), Math.sin(footAngle)]);
      let toe = birdDir([side * 0.12, -Math.sin(footAngle), Math.cos(footAngle)]);
      const reach = PIGEON_TARSUS_LENGTH * birdScale;
      let origin: Vec3 = [
        knee[0] + shank[0] * reach - up[0] * 0.006 * birdScale,
        knee[1] + shank[1] * reach - up[1] * 0.006 * birdScale,
        knee[2] + shank[2] * reach - up[2] * 0.006 * birdScale,
      ];
      if (plant > 0) {
        origin = lerp3(origin, perchedFeet[side > 0 ? 0 : 1], plant);
        up = lerp3(up, deskUp, plant);
        toe = lerp3(toe, perchedToe, plant);
      }
      if (clasp > 0) {
        // Wide enough apart that the toes clear the seal and its ribbon.
        const along = side * 0.047 * birdScale;
        const onAxis: Vec3 = [
          scrollPos[0] + scrollAxis[0] * along,
          scrollPos[1] + scrollAxis[1] * along,
          scrollPos[2] + scrollAxis[2] * along,
        ];
        // Out of the roll toward the knee, square to the axis.
        const toKnee: Vec3 = [knee[0] - onAxis[0], knee[1] - onAxis[1], knee[2] - onAxis[2]];
        const d = toKnee[0] * scrollAxis[0] + toKnee[1] * scrollAxis[1] + toKnee[2] * scrollAxis[2];
        const radial: Vec3 = [toKnee[0] - scrollAxis[0] * d, toKnee[1] - scrollAxis[1] * d, toKnee[2] - scrollAxis[2] * d];
        const rl = Math.hypot(radial[0], radial[1], radial[2]) || 1;
        const out: Vec3 = [radial[0] / rl, radial[1] / rl, radial[2] / rl];
        origin = lerp3(origin, [onAxis[0] + out[0] * scrollRadius, onAxis[1] + out[1] * scrollRadius, onAxis[2] + out[2] * scrollRadius], clasp);
        up = lerp3(up, out, clasp);
        // Toes run square to the roll so they can wrap it.
        const fd = birdForward[0] * scrollAxis[0] + birdForward[1] * scrollAxis[1] + birdForward[2] * scrollAxis[2];
        toe = lerp3(toe, [birdForward[0] - scrollAxis[0] * fd, birdForward[1] - scrollAxis[1] * fd, birdForward[2] - scrollAxis[2] * fd], clasp);
      }
      return footMatrix(origin, toe, up, birdScale);
    };

    const rig = evaluatePigeonRig(pigeonMeshes, {
      ...pigeonPose,
      wrapRadius: clasp > 0 ? scrollRadius / birdScale : pigeonPose.wrapRadius,
      footLeft: footPose(1),
      footRight: footPose(-1),
    });
    edits.push(...rig.edits);
    // Warm light off the desk under the spread tail; none while it is closed.
    const tailGlow = TAIL_GLOW * pigeonPose.tailFan;
    if (tailGlow !== lastTailGlow) {
      viewer.updateMaterial(mats!.pigeonTail.id!, { emissiveIntensity: tailGlow });
      lastTailGlow = tailGlow;
    }
    // Painted for the room's light, the upper wing clips to white under the brighter idle light
    // of the take-off. It is darkened there and restored while the bird is off stage.
    const wingTint = p < 0.25 ? 0.45 : 1;
    if (wingTint !== lastWingTint) {
      viewer.updateMaterial(mats!.pigeonWing.id!, { color: [wingTint, wingTint, wingTint] });
      lastWingTint = wingTint;
    }

    // The bird is off stage round panel 02 and must not shadow the wall.
    const hidePigeonForSeal = p >= 0.215 && p <= 0.295;
    for (const id of Object.values(PIGEON_PART_IDS)) {
      if (hidePigeonForSeal) {
        viewer.setVisible(id, false);
      } else if (PIGEON_FOLDED_WING_IDS.includes(id)) {
        viewer.setVisible(id, rig.showFoldedWings);
      } else if (PIGEON_OPEN_WING_IDS.includes(id)) {
        viewer.setVisible(id, rig.showOpenWings);
      } else {
        viewer.setVisible(id, true);
      }
    }
    if (!hidePigeonForSeal) {
      for (const edit of rig.vertexEdits) {
        viewer.updateMeshVertices(edit.id, { positions: edit.positions, normals: edit.normals });
      }
    }

    const pivotMat = mat4.fromTRS(scrollPos, scrollRot, scrollScale);
    const invPivot = mat4.fromTRS([-deskRollPos[0], -deskRollPos[1], -deskRollPos[2]]);
    const scrollRootMat = sealFloat > 0.001 ? mat4.multiply(pivotMat, invPivot) : mat4.identity();
    // The sheet and its rollers draw in along their length while they roll up (see SCROLL_ROLLED_LENGTH).
    // In the air it draws in once more, to the short roll the storyboard's bird carries.
    const drawIn = lerp(1, SCROLL_ROLLED_LENGTH / SCROLL_SHEET_WIDTH, smoothstep(0.05, 0.9, roll01)) * lerp(1, CARRY_LENGTH, presentT);
    const sheetMat = mat4.multiply(scrollRootMat, mat4.fromTRS([0, 0, 0], [0, 0, 0], [drawIn, 1, 1]));

    edits.push(
      { id: SCROLL_IDS.parchmentFront, matrix: sheetMat },
      { id: SCROLL_IDS.parchmentBack, matrix: sheetMat },
    );

    const bolsterRadiusScale = rollState.mainBolsterRadius / SCROLL_BOLSTER_RADIUS;
    // The core stays inside the paper wound on it, whatever its hand-rolled wobble: under the first
    // turn at once, under the inner wraps of the finished roll by the end.
    const bolsterFit = lerp(0.995, 0.905, smoothstep(0, 0.5, roll01)) / (1 + BOLSTER_WANDER);
    const mainBolsterLocal = mat4.fromTRS(
      [0, rollState.mainBolsterY, rollState.mainBolsterZ],
      [rollState.mainBolsterSpin, 0, 0],
      [drawIn, bolsterFit * bolsterRadiusScale, bolsterFit * bolsterRadiusScale],
    );
    const mainBolsterMat = mat4.multiply(scrollRootMat, mainBolsterLocal);
    // The end discs and finials grow with the roll, so they stand as proud of the finished roll as
    // they do of the bare roller: each scales about its own seat on the roller end.
    const hardwareScale = lerp(1.0, SCROLL_ROLLED_RADIUS / SCROLL_BOLSTER_RADIUS, roll01);
    const mainAxleMat = mat4.multiply(
      scrollRootMat,
      mat4.fromTRS([0, rollState.mainBolsterY, rollState.mainBolsterZ], [rollState.mainBolsterSpin, 0, 0]),
    );
    // On the finished roll the discs close up over the ragged ends of the wraps, so no roller shows between.
    const mainSeat = SCROLL_HARDWARE_X * drawIn - 0.02 * roll01;
    const mainHardwareL = mat4.multiply(mainAxleMat, mat4.fromTRS([-mainSeat, 0, 0], [0, 0, 0], hardwareScale));
    const mainHardwareR = mat4.multiply(mainAxleMat, mat4.fromTRS([mainSeat, 0, 0], [0, 0, 0], hardwareScale));

    edits.push(
      { id: SCROLL_IDS.mainBolster, matrix: mainBolsterMat },
      { id: SCROLL_IDS.mainCapL, matrix: mainBolsterMat },
      { id: SCROLL_IDS.mainCapR, matrix: mainBolsterMat },
      { id: SCROLL_IDS.mainWalnutL, matrix: mainHardwareL },
      { id: SCROLL_IDS.mainWalnutR, matrix: mainHardwareR },
      { id: SCROLL_IDS.mainBrassL, matrix: mainHardwareL },
      { id: SCROLL_IDS.mainBrassR, matrix: mainHardwareR },
    );

    const botVis = rollState.bottomBolsterScale > 0.02;
    viewer.setVisible(SCROLL_IDS.botBolster, botVis);
    viewer.setVisible(SCROLL_IDS.botCapL, botVis);
    viewer.setVisible(SCROLL_IDS.botCapR, botVis);
    viewer.setVisible(SCROLL_IDS.botWalnutL, botVis);
    viewer.setVisible(SCROLL_IDS.botWalnutR, botVis);
    viewer.setVisible(SCROLL_IDS.botBrassL, botVis);
    viewer.setVisible(SCROLL_IDS.botBrassR, botVis);

    if (botVis) {
      const botScale = rollState.bottomBolsterScale;
      const botCentre: Vec3 = [0, rollState.bottomBolsterY, rollState.bottomBolsterZ];
      const botMat = mat4.multiply(scrollRootMat, mat4.fromTRS(botCentre, [0, 0, 0], [botScale * drawIn, botScale, botScale]));
      const botHardware = (side: 1 | -1): Float32Array =>
        mat4.multiply(scrollRootMat, mat4.fromTRS([side * SCROLL_HARDWARE_X * drawIn * botScale, botCentre[1], botCentre[2]], [0, 0, 0], botScale));
      const botHardwareL = botHardware(-1);
      const botHardwareR = botHardware(1);
      edits.push(
        { id: SCROLL_IDS.botBolster, matrix: botMat },
        { id: SCROLL_IDS.botCapL, matrix: botMat },
        { id: SCROLL_IDS.botCapR, matrix: botMat },
        { id: SCROLL_IDS.botWalnutL, matrix: botHardwareL },
        { id: SCROLL_IDS.botWalnutR, matrix: botHardwareR },
        { id: SCROLL_IDS.botBrassL, matrix: botHardwareL },
        { id: SCROLL_IDS.botBrassR, matrix: botHardwareR },
      );
    }

    // ------------------------------------------------------------------
    // 4. SILK RIBBON AND WAX SEAL
    // ------------------------------------------------------------------
    // The ribbon appears once the roll has left the desk, so the tails have room to fall.
    const ribbonReveal = smootherstep(0.19, 0.255, p);
    const ribbonVisible = ribbonReveal > 0.01;
    viewer.setVisible(SCROLL_IDS.ribbonBand, ribbonVisible);
    viewer.setVisible(SCROLL_IDS.ribbonTailL, ribbonVisible);
    viewer.setVisible(SCROLL_IDS.ribbonTailR, ribbonVisible);

    const tailFlutter = carryT * Math.sin(p * 34) * 0.14;
    if (ribbonVisible) {
      const rollCentre: Vec3 = [0, rollState.mainBolsterY, rollState.mainBolsterZ];
      const bandMat = mat4.multiply(
        scrollRootMat,
        mat4.fromTRS(rollCentre, [0, 0, 0], [ribbonReveal, 0.92 + 0.08 * ribbonReveal, 0.92 + 0.08 * ribbonReveal]),
      );
      const tailBase = mat4.multiply(
        scrollRootMat,
        mat4.fromTRS(rollCentre, [0, 0, 0], [ribbonReveal, lerp(0.5, 1, ribbonReveal), lerp(0.8, 1, ribbonReveal)]),
      );
      const tailLMat = mat4.multiply(tailBase, mat4.fromTRS([0, 0, 0], [tailFlutter * 0.6, 0, -tailFlutter]));
      const tailRMat = mat4.multiply(tailBase, mat4.fromTRS([0, 0, 0], [-tailFlutter * 0.6, 0, tailFlutter * 0.8]));
      edits.push(
        { id: SCROLL_IDS.ribbonBand, matrix: bandMat },
        { id: SCROLL_IDS.ribbonTailL, matrix: tailLMat },
        { id: SCROLL_IDS.ribbonTailR, matrix: tailRMat },
      );
    }

    const pressDown = Math.sin(clamp01(p / 0.045) * Math.PI) * 0.0022;
    const sealToRoll = smootherstep(0.14, 0.245, p);

    const waxIdlePos: Vec3 = [0, SCROLL_PAPER_Y + 0.0012 - pressDown, SCROLL_WAX_Z_IDLE];
    const waxIdleScale = 1.0 + hoverBlend * 0.055 * (1 - smoothstep(0.0, 0.04, p));

    // On the roll the seal sits over the free edge, pressed 1.2 mm into the paper and wrapped to its curve.
    const sealRad = SCROLL_ROLLED_RADIUS - 0.0012;
    const sealBend = smoothstep(0.45, 1.0, sealToRoll);
    if (Math.abs(sealBend - lastSealBend) > 1e-4) {
      const parts = [
        [SCROLL_IDS.waxBody, scrollGeom.waxBody],
        [SCROLL_IDS.waxText, scrollGeom.waxSendText],
      ] as const;
      for (const [id, part] of parts) {
        bendSealPart(part, sealBend, sealRad / SEAL_ROLLED_SCALE);
        viewer.updateMeshVertices(id, { positions: part.positions, normals: part.normals });
      }
      lastSealBend = sealBend;
    }
    const waxRolledLocal = mat4.fromTRS(
      [
        0,
        rollState.mainBolsterY + Math.cos(SCROLL_SEAL_ANGLE) * sealRad,
        rollState.mainBolsterZ + Math.sin(SCROLL_SEAL_ANGLE) * sealRad,
      ],
      [SCROLL_SEAL_ANGLE, 0, 0],
      SEAL_ROLLED_SCALE,
    );
    const waxRolledWorld = mat4.multiply(scrollRootMat, waxRolledLocal);

    let waxMat: Float32Array;
    if (sealToRoll <= 0.001) {
      const earlyLift = smootherstep(0.05, 0.14, p) * SEAL_LIFT;
      waxMat = mat4.fromTRS(
        [waxIdlePos[0], waxIdlePos[1] + earlyLift, lerp(waxIdlePos[2], 0.16, smoothstep(0.05, 0.14, p))],
        [0, 0, 0],
        waxIdleScale,
      );
    } else if (sealToRoll >= 0.999) {
      waxMat = waxRolledWorld;
    } else {
      const targetDec = mat4.decompose(waxRolledWorld);
      const midPos = lerp3([waxIdlePos[0], waxIdlePos[1] + SEAL_LIFT, 0.16], targetDec.pos, sealToRoll);
      midPos[1] += Math.sin(sealToRoll * Math.PI) * 0.055;
      waxMat = mat4.fromTRS(
        midPos,
        [lerp(0, SCROLL_SEAL_ANGLE, sealToRoll), 0, 0],
        lerp(waxIdleScale, SEAL_ROLLED_SCALE, sealToRoll),
      );
    }

    // Its shadow on the sheet: close under it at rest, and paler, wider and further off as it lifts.
    // It is gone before the seal comes down on the roll.
    const sealHeight = Math.max(0, waxMat[13]! - SCROLL_PAPER_Y);
    const sealShade = (0.62 / (1 + sealHeight * 16)) * (1 - smoothstep(0.02, 0.3, sealToRoll));
    viewer.setVisible(SCROLL_IDS.sealShadow, sealShade > 0.01);
    if (Math.abs(sealShade - lastSealShade) > 0.004) {
      viewer.updateMaterial('seal-shadow', { opacity: sealShade });
      lastSealShade = sealShade;
    }
    const sealThrow = (0.014 + sealHeight * 0.45) / -travel[1];
    const sealSpread = SCROLL_WAX_RADIUS * (2.5 + sealHeight * 9);
    edits.push({ id: SCROLL_IDS.sealShadow, pos: [waxMat[12]! + travel[0] * sealThrow, SCROLL_PAPER_Y + 0.0009, waxMat[14]! + travel[2] * sealThrow], scale: [sealSpread, 1, sealSpread] });

    // On the roll the word sinks into the wax while the seal is in the air, before it is bent to
    // the roll; the rings, dove and laurel are relief in the wax itself and stay.
    const sealRelief = 1 - smoothstep(0.1, 0.42, sealToRoll);
    viewer.setVisible(SCROLL_IDS.waxText, sealRelief > 0.02);
    const reliefMat = mat4.multiply(waxMat, mat4.fromTRS([0, 0, 0], [0, 0, 0], [1, sealRelief, 1]));
    edits.push(
      { id: SCROLL_IDS.waxBody, matrix: waxMat },
      { id: SCROLL_IDS.waxText, matrix: reliefMat },
    );

    // ------------------------------------------------------------------
    // 5. SHED FEATHERS
    // ------------------------------------------------------------------
    // Each feather has a place in panel 03 (`at52`). It gets there from where it was shed (two
    // leave the bird on its way in, one sails down from above the frame) and then goes where
    // `after` sends it by 0.90: out on the draught, or down onto the desk, where the fourth one
    // is the feather of panel 04.
    const featherIds = [SCROLL_IDS.feather0, SCROLL_IDS.feather1, SCROLL_IDS.feather2, SCROLL_IDS.feather3] as const;
    for (let i = 0; i < FEATHER_PATHS.length; i++) {
      const id = featherIds[i]!;
      const f = FEATHER_PATHS[i]!;
      const grown = smoothstep(f.shed, f.shed + 0.04, p);
      const vis = grown > 0.02;
      viewer.setVisible(id, vis);
      if (!vis) {
        if (f.lands) viewer.setVisible(SCROLL_IDS.featherShadow, false);
        continue;
      }
      const fallIn = clamp01((p - f.shed) / (0.52 - f.shed));
      const fallOut = smootherstep(0.52, f.settle, p);
      const pos = p <= 0.52 ? lerp3(f.from, f.at52, fallIn * (2 - fallIn)) : lerp3(f.at52, f.after, fallOut);
      // A falling feather rocks and side-slips; the rocking dies as it comes to rest.
      const air = f.lands ? 1 - smoothstep(f.settle - 0.12, f.settle, p) : 1;
      const rock = (p - f.shed) * 26 + i * 1.7;
      pos[0] += Math.sin(rock) * 0.016 * air;
      pos[1] += Math.cos(rock * 2) * 0.006 * air;
      // In the air a feather keeps its face to the room; the one that lands turns into its rest.
      const lie = f.lands ? fallOut : 0;
      const yaw = lerp(f.rot[1] + (p - f.shed) * f.spin, FEATHER_REST_ROT[1], lie);
      const rot: Vec3 = [
        lerp(f.rot[0] + Math.sin(rock) * 0.22 * air, FEATHER_REST_ROT[0], lie),
        yaw,
        lerp(f.rot[2] + Math.cos(rock) * 0.26 * air, FEATHER_REST_ROT[2], lie),
      ];
      edits.push({ id, pos, rot, scale: grown * f.scale });
      if (f.lands) {
        // Its shade on the desk gathers under it as it comes down, drawn out along the shaft.
        const near = smoothstep(0.16, 0.04, pos[1]);
        viewer.setVisible(SCROLL_IDS.featherShadow, near > 0.02);
        edits.push({ id: SCROLL_IDS.featherShadow, pos: [pos[0] - 0.035, 0.0015, pos[2] + 0.02], rot: [0, yaw, 0], scale: [0.06 * f.scale * near, 1, 0.13 * f.scale * near] });
      }
    }

    edits.push({ id: ROOM_IDS.rightWall, pos: [RIGHT_WALL_DRAW_IN * smootherstep(0.27, 0.46, p), 0, 0] });

    viewer.updateTransforms(edits);

    // Before the wisps: a trail turns its ribbon to the camera as it is built. Set afterwards, a
    // jump straight to a late frame turned them to the view it came from, edge-on and thin.
    if (updateCamera) {
      viewer.setCamera(evaluateCameraPose(p, viewer), { immediate: true });
    }

    // ------------------------------------------------------------------
    // 6. BREEZE WISPS behind the departing bird
    // ------------------------------------------------------------------
    const trailVis = p >= 0.62;
    const wispFade = smoothstep(0.62, 0.78, p);
    // The threads begin under the tail, a little behind the trailing end of the scroll.
    const wispHead: Vec3 = [carryCenterPos[0] - 0.68 * carryScale, carryCenterPos[1] - 0.02, carryCenterPos[2] + 0.01];
    for (let ti = 0; ti < trails.length; ti++) {
      const trail = trails[ti]!;
      trail.setVisible(trailVis);
      if (!trailVis) {
        if (trail.activeCount > 0) trail.clear();
        continue;
      }
      trail.clear();
      const wisp = WISPS[ti]!;
      // Emitted from the far end to the scroll. Width holds; both ends fade, the near one over a
      // longer stretch so the threads gather out of the air behind the bird.
      for (let k = 0; k < WISP_SAMPLES; k++) {
        const u = k / (WISP_SAMPLES - 1);
        const s = 1 - u;
        // The curling thread runs with the bundle for the first part of its length and spends the
        // rest on its hook, which it enters without a kink: the ribbon twists at one.
        const run = wisp.curl > 0 ? Math.min(s, 0.62) : s;
        const turn = ((s - run) / 0.38) * 4;
        const back = run * wisp.length + Math.sin(turn) * wisp.curl;
        // The bundle's S: level behind the scroll, a slow climb, level again.
        let lift = 0.1 * smoothstep(0.1, 0.7, back) + Math.sin(back * 8.5 + 0.4 - p * 6) * 0.012;
        lift += wisp.drift * Math.pow(run, 1.3) + Math.sin(back * 11 + wisp.phase - p * 9) * 0.008 * (0.3 + run) + (1 - Math.cos(turn)) * wisp.curl;
        const fade = smoothstep(0, 0.16, u) * smoothstep(0, 0.3, s);
        trail.emit([wispHead[0] - back, wispHead[1] + lift, wispHead[2] + back * 0.22], {
          force: true,
          width: wisp.width,
          color: [wisp.color[0] * wisp.alpha * fade * wispFade, wisp.color[1] * wisp.alpha * fade * wispFade, wisp.color[2] * wisp.alpha * fade * wispFade, wisp.alpha * fade * wispFade],
        });
      }
      trail.step(0);
    }

    // ------------------------------------------------------------------
    // 7. LIGHT BALANCE AND SET (soft idle light on a wide desk -> window sun on the small table)
    // ------------------------------------------------------------------
    if (Math.abs(room + away - lastLookBlend) > 0.004) {
      viewer.setEnvironment({
        sunDir: [-travel[0], -travel[1], -travel[2]],
        sunIntensity: lerp(LOOK_IDLE.sun, LOOK_ROOM.sun, room),
        sunColor: lerp3(LOOK_IDLE.sunColor, LOOK_ROOM.sunColor, room),
        ambientIntensity: lerp(LOOK_IDLE.ambient, LOOK_ROOM.ambient, room),
        exposure: lerp(LOOK_IDLE.exposure, LOOK_ROOM.exposure, room),
        shadowStrength: lerp(LOOK_IDLE.shadowStrength, LOOK_ROOM.shadowStrength, room),
        softboxes: rimLight(lerp(LOOK_IDLE.rim, LOOK_ROOM.rim, room)),
      });
      // The beams go before the camera has tipped far enough to show that they lie on the desk only.
      viewer.updateLights(LAMP.idleBeams, { intensity: LOOK_IDLE.beams * (1 - smoothstep(0, 0.45, room)) });
      viewer.updateLights(LAMP.deskSun, { intensity: LOOK_ROOM.window * smoothstep(0.3, 1, room) });
      viewer.updateTransforms([{ id: ROOM_IDS.deskTop, matrix: deskMatrix(room) }]);
      const paper = lerp3(LOOK_IDLE.paper, LOOK_ROOM.paper, room);
      viewer.updateMaterial('pigeon-parchment-front', { color: paper });
      viewer.updateMaterial('pigeon-parchment-back', { color: paper });
      // The rollers sit a step below the sheet so their rounding survives the exposure.
      viewer.updateMaterial('pigeon-parchment-bolster', { color: [paper[0] * 0.86, paper[1] * 0.86, paper[2] * 0.86] });
      const wax = lerp3(LOOK_IDLE.wax, LOOK_ROOM.wax, room);
      viewer.updateMaterial('wax-seal', { color: wax });
      viewer.setUniform('pigeon-desk', {
        tint: lerp3(LOOK_IDLE.desk, LOOK_ROOM.desk, room),
        grain: lerp(LOOK_IDLE.grain, LOOK_ROOM.grain, room),
      });
      lastLookBlend = room + away;
    }

    const paperBounce = PAPER_BOUNCE * presentT;
    if (paperBounce !== lastPaperBounce) {
      for (const id of ['pigeon-parchment-front', 'pigeon-parchment-back', 'pigeon-parchment-bolster']) {
        viewer.updateMaterial(id, { emissiveIntensity: paperBounce });
      }
      lastPaperBounce = paperBounce;
    }

    // Shadows the desk top draws for itself (see `createDeskMaterial`): the two rollers with their
    // ends, the flat of the sheet and the bird. Each is thrown along the sun's path by its height
    // over the desk, and gets softer and paler the higher its caster is.
    const perHeight = 1 / -travel[1];
    const reach = lerp(LOOK_IDLE.reach, LOOK_ROOM.reach, room) * perHeight;
    const shade = lerp(LOOK_IDLE.shade, LOOK_ROOM.shade, room) * (1 - 0.35 * away);
    const shadows: Record<string, number[]> = {};
    const setGroup = (name: keyof typeof DESK_SHADOW_GROUPS, cones: readonly ShadowCone[], strength: number, softness: number): void => {
      shadows[`${name}Look`] = [strength, softness];
      for (let i = 0; i < DESK_SHADOW_GROUPS[name]; i++) {
        const c = cones[i];
        shadows[`${name}${i}`] = c ? [c[0], c[1], c[2], c[3]] : [0, 0, 0, 0];
        shadows[`${name}${i}r`] = c ? [c[4], c[5]] : [-9, -9];
      }
    };
    // A roller: the paper as one capsule, and at each end the walnut disc drawn down to the brass ball.
    const rollShadow = (name: 'rollA' | 'rollB', axle: Float32Array, seat: number, size: number, hardware: number, radius: number, strength: number): void => {
      const at = (x: number): Vec3 => mat4.transformPoint(axle, [x, 0, 0]) as Vec3;
      const cone = (x0: number, x1: number, r0: number, r1: number): ShadowCone => {
        const a = at(x0);
        const b = at(x1);
        return [a[0] + travel[0] * reach * a[1], a[2] + travel[2] * reach * a[1], b[0] + travel[0] * reach * b[1], b[2] + travel[2] * reach * b[1], r0 * size, r1 * size];
      };
      const height = Math.max(0, at(0)[1]);
      const ball = seat + 0.084 * hardware;
      setGroup(
        name,
        [cone(-seat, seat, radius, radius), cone(seat + 0.012 * hardware, ball, 0.082 * hardware, 0.036 * hardware), cone(-seat - 0.012 * hardware, -ball, 0.082 * hardware, 0.036 * hardware)],
        strength / (1 + height),
        0.016 + height * 0.2,
      );
    };
    rollShadow('rollA', mainAxleMat, mainSeat, scrollScale, hardwareScale, rollState.mainBolsterRadius, shade);
    const botScale = rollState.bottomBolsterScale;
    rollShadow('rollB', mat4.fromTRS([0, rollState.bottomBolsterY, rollState.bottomBolsterZ]), SCROLL_HARDWARE_X * drawIn * botScale, botScale, 1, SCROLL_BOLSTER_RADIUS, shade * botScale);

    // The bird: on the desk and taking off, its body, tail and wings from the vertices as posed;
    // from its return on, the drawn flight shadow.
    const birdCones: ShadowCone[] = [];
    let birdHeight = 0;
    if (!hidePigeonForSeal && p < 0.30) {
      const birdReach = LOOK_IDLE.birdReach * perHeight;
      const part = (id: string, cones: number): number => {
        const posed = rig.vertexEdits.find((e) => e.id === id);
        const placed = rig.edits.find((e) => e.id === id);
        return posed && placed?.matrix ? fitSilhouette(posed.positions, placed.matrix as Float32Array, travel[0] * birdReach, travel[2] * birdReach, cones, birdCones) : 0;
      };
      birdHeight = part(PIGEON_PART_IDS.body, 2);
      part(PIGEON_PART_IDS.tail, 1);
      if (rig.showOpenWings) {
        part(PIGEON_PART_IDS.wingLeft, 3);
        part(PIGEON_PART_IDS.wingRight, 3);
      }
    } else if (!hidePigeonForSeal) {
      const a = FLIGHT_SHADOW_PICKUP;
      const b = FLIGHT_SHADOW_AWAY;
      birdHeight = pigeonPose.pos[1];
      const cx = pigeonPose.pos[0] + lerp(a.throw[0], b.throw[0], away) * birdHeight;
      const cz = pigeonPose.pos[2] + lerp(a.throw[1], b.throw[1], away) * birdHeight;
      // The shape turns late and quickly: halfway between the two it is a body with a wing
      // pointing each way, which on the desk falls apart into a blob and two streaks.
      const turned = smootherstep(0.8, 0.9, p);
      const heading = (lerp(a.heading, b.heading, turned) * Math.PI) / 180;
      const spread = (lerp(lerp(a.spreadDown, a.spreadUp, wingRaise), lerp(b.spreadDown, b.spreadUp, wingRaise), turned) * Math.PI) / 180;
      const fat = lerp(a.fat, b.fat, away) * birdScale;
      const reach = lerp(a.reach, b.reach, turned) * lerp(0.82, 1, wingRaise) * birdScale;
      const hx = Math.cos(heading);
      const hz = Math.sin(heading);
      birdCones.push([cx - hx * 0.09 * birdScale, cz - hz * 0.09 * birdScale, cx + hx * 0.09 * birdScale, cz + hz * 0.09 * birdScale, 0.055 * fat, 0.055 * fat]);
      // Each wing in three strokes: broad through the arm, drawn to a point at the tip.
      const bend = (lerp(a.bend, b.bend, turned) * Math.PI) / 180;
      const radii = [0.065, 0.1, 0.08, 0.025];
      for (const side of [-1, 1]) {
        let x = cx;
        let z = cz;
        for (let i = 0; i < 3; i++) {
          const angle = heading + side * (spread + bend * i);
          const nx = x + Math.cos(angle) * 0.14 * reach;
          const nz = z + Math.sin(angle) * 0.14 * reach;
          birdCones.push([x, z, nx, nz, radii[i]! * fat, radii[i + 1]! * fat]);
          x = nx;
          z = nz;
        }
      }
    }
    setGroup('bird', birdCones, (lerp(0.74, 0.64, room) * (1 + 0.3 * away)) / (1 + birdHeight * 0.5), p < 0.30 ? lerp(0.04, 0.035, room) + birdHeight * 0.06 : 0.03);
    viewer.setUniform('pigeon-desk', {
      ...shadows,
      shadowDir: [travel[0] * reach, travel[2] * reach],
      sheet: [-SCROLL_SHEET_WIDTH * 0.5 * drawIn, rollState.mainBolsterZ, SCROLL_SHEET_WIDTH * 0.5 * drawIn, rollState.bottomBolsterZ],
      sheetShade: shade * 0.8 * (1 - smoothstep(0.6, 0.95, roll01)),
    });

    // ------------------------------------------------------------------
    // 8. SEAL HOVER GLOW
    // ------------------------------------------------------------------
    const glow = mode === 'idle' ? hoverBlend : 0;
    if (Math.abs(glow - lastHoverEmissive) > 0.008) {
      viewer.updateMaterial('wax-seal', { emissiveIntensity: glow * 0.5 });
      viewer.updateMaterial('wax-seal-text', { emissiveIntensity: glow * 0.4 });
      lastHoverEmissive = glow;
    }
  };

  return {
    meta: META,

    async mount(viewer: ViewerHandle): Promise<void> {
      disposed = false;
      mounted = false;
      mode = 'idle';
      progress = 0;
      sendHovered = false;
      hoverBlend = 0;
      typingPulse = 0;
      idleTime = 0;
      lastRollUploaded = -1;
      lastTailGlow = -1;
      lastWingTint = -1;
      lastHoverEmissive = -1;
      lastLookBlend = -1;
      lastSealBend = -1;
      lastPaperBounce = -1;
      lastSealShade = -1;
      lastSeekApplied = -1;
      dispatchedAt = -1;

      // Four threads do the slow parts while the graphics card compiles the scene's shaders.
      const heavy = Promise.all([runHeavy('parchmentBack'), runHeavy('coat'), runHeavy('foldedWing'), runHeavy('meshes')]);

      // The lamps go in alone first. Their window patterns change every shader, and brought in together
      // with the parts they would have all of them compiled twice over.
      const cookies = createWindowCookies();
      await viewer.setScene(buildLamps(cookies), { autoFrame: false });
      if (disposed) return;

      // Then the stage in blank materials, with a speck in each of the bird's: enough to ask for every shader.
      const blank = createPigeonMaterials(blankSheets());
      const scroll = createScrollGeometry();
      const rehearsal = buildStage(cookies, blank, scroll);
      const speck = geom.bevelBox(0.001, 0.001, 0.001, 0.0002, 1);
      for (const mat of EARLY_BIRD_MATERIALS) rehearsal.add(`speck-${mat}`, speck, blank[mat].id!, { dynamic: true });
      const compiled = viewer.setScene(rehearsal, { autoFrame: false }).then(() => viewer.whenReady());
      // A moment for the requests to go out, since the painting blocks this thread for about a second.
      await new Promise((resolve) => setTimeout(resolve, 100));
      const light = paintLightSheets();
      const [parchmentBack, coat, foldedWing, meshes] = await heavy;
      await compiled;
      if (disposed) return;
      const painted = createPigeonMaterials({ ...light, parchmentBack, coat, foldedWing });
      mats = painted;
      scrollGeom = scroll;
      pigeonMeshes = meshes;
      const scene = buildStage(cookies, painted, scroll);
      addBird(scene, painted, meshes);
      await viewer.setScene(scene, { autoFrame: false });
      if (disposed) return;

      trails = WISPS.map((_, idx) =>
        createRibbonTrail(viewer, {
          id: `pigeon-breeze-wisp-${idx}`,
          maxPoints: WISP_SAMPLES + 2,
          lifetime: Infinity,
          minDistance: 0,
          billboard: true,
          opacity: 1,
          blending: 'premultiplied',
          depthTest: true,
          depthWrite: false,
          texture: mats!.wispProfile,
        }),
      );
      for (const tr of trails) tr.setVisible(false);

      mounted = true;
      applySceneState(0, viewer, 0, true);
      await viewer.whenReady();
      if (!disposed) {
        viewer.resetTAA();
      }
    },

    getPaperQuad(): PaperQuadCorners {
      const halfW = SCROLL_SHEET_WIDTH * 0.5;
      const halfH = SCROLL_SHEET_HEIGHT * 0.5;
      return {
        topLeft: [-halfW, SCROLL_PAPER_Y, -halfH],
        topRight: [halfW, SCROLL_PAPER_Y, -halfH],
        bottomLeft: [-halfW, SCROLL_PAPER_Y, halfH],
        bottomRight: [halfW, SCROLL_PAPER_Y, halfH],
        sendCenter: [0, SCROLL_PAPER_Y + 0.012, SCROLL_WAX_Z_IDLE],
        sendRadius: SCROLL_WAX_RADIUS * 1.08,
      };
    },

    async applyFormTexture(viewer: ViewerHandle, canvas: HTMLCanvasElement): Promise<void> {
      if (!mounted || disposed || !mats) return;
      // Drawn into the canvas the sheet already wears, so only that layer is uploaded again. A new
      // canvas makes the engine rebuild its whole texture stack: three long frames at every Send.
      const paper = mats.blankPaperCanvas;
      const ctx = paper.getContext('2d')!;
      ctx.globalCompositeOperation = 'copy';
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(canvas, 0, 0, paper.width, paper.height);
      await uploadCanvas(viewer, paper, SCROLL_IDS.parchmentFront);
    },

    setSendHover(hovered: boolean): void {
      sendHovered = hovered;
    },

    onUserTyping(): void {
      typingPulse = 1.0;
    },

    startSend(): void {
      if (!mounted || disposed) return;
      mode = 'animating';
      progress = 0;
      lastSeekApplied = -1;
      dispatchedAt = -1;
    },

    seekSend(progress01: number, viewer: ViewerHandle): void {
      if (!mounted || disposed) return;
      const p = clamp01(progress01);
      progress = p;
      dispatchedAt = -1;
      if (p <= 0) {
        mode = 'idle';
      } else if (p >= 1) {
        mode = 'dispatched';
      } else {
        mode = 'animating';
      }
      if (Math.abs(p - lastSeekApplied) > 1e-6) {
        applySceneState(p, viewer, 0, true);
        viewer.resetTAA();
        lastSeekApplied = p;
      }
    },

    reset(viewer: ViewerHandle): void {
      if (!mounted || disposed) return;
      mode = 'idle';
      progress = 0;
      sendHovered = false;
      hoverBlend = 0;
      typingPulse = 0;
      lastSeekApplied = -1;
      dispatchedAt = -1;
      applySceneState(0, viewer, idleTime, true);
      viewer.resetTAA();
    },

    tick(dt: number, elapsedSec: number, viewer: ViewerHandle): FormPhase {
      if (!mounted || disposed) return { kind: 'idle' };

      const clampedDt = Math.min(Math.max(dt, 0), 0.1);
      idleTime = elapsedSec;

      const hoverTarget = sendHovered && mode === 'idle' ? 1 : 0;
      hoverBlend += (hoverTarget - hoverBlend) * Math.min(1, clampedDt * 10);
      typingPulse = Math.max(0, typingPulse - clampedDt * 1.4);

      if (mode === 'idle') {
        const orbitActive = viewer.getOrbitEnabled();
        applySceneState(0, viewer, elapsedSec, !orbitActive);
        return { kind: 'idle' };
      }

      if (mode === 'animating') {
        progress = Math.min(1, progress + clampedDt / META.durationSec);
        const orbitActive = viewer.getOrbitEnabled();
        applySceneState(progress, viewer, elapsedSec, !orbitActive);
        if (progress >= 1) {
          mode = 'dispatched';
          return { kind: 'dispatched' };
        }
        return {
          kind: 'animating',
          stage: getStageName(progress),
          progress,
        };
      }

      const orbitActive = viewer.getOrbitEnabled();
      if (dispatchedAt < 0) dispatchedAt = elapsedSec;
      applySceneState(1, viewer, elapsedSec, !orbitActive, elapsedSec - dispatchedAt);
      return { kind: 'dispatched' };
    },

    dispose(): void {
      disposed = true;
      mounted = false;
      for (const tr of trails) {
        tr.dispose();
      }
      trails = [];
      mats = null;
      scrollGeom = null;
      pigeonMeshes = null;
    },
  };
}
