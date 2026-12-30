import { catmullRomSpline, createScene, cylinder, mat4, raw, sunDirFromAngles } from '@gelatin/engine';
import type { CameraPose, MeshData, SplineHandle, SunShadowBounds, ViewerHandle } from '@gelatin/engine';
import { createBlankPaperCanvas } from '../../core/paper-texture';
import type {
  ContactSceneController,
  FormPhase,
  PaperQuadCorners,
  ShowcaseSceneMeta,
} from '../../core/types';
import { fitFov, uploadCanvas } from '../../core/viewer-util';
import {
  BACK_RELIEF,
  createCycloramaMaterial,
  createCycloramaVeilMaterial,
  createPaperBackCanvas,
  createPaperBackMaterial,
  createPaperFrontMaterial,
  createPaperNormalTexture,
  createPressedSheetCanvas,
  createRibbonMaterial,
  createSendButtonMaterial,
  createSendButtonTopTexture,
  createShadowDecalMaterial,
  FRONT_RELIEF,
} from './materials';
import {
  CARD_HALF_H,
  CARD_HALF_W,
  createIdleDaylight,
  createOrigamiPaperRig,
  createStudioCycloramaMesh,
  evaluateFoldAngles,
  PAPER_HALF_H,
  RIG_TO_CARD_YAW,
  SEND_BUTTON_HEIGHT,
  SEND_BUTTON_RADIUS,
  SEND_CARD_X,
  SEND_CARD_Z,
} from './origami-geom';
import type { IdleDaylight, OrigamiPaperRig } from './origami-geom';

const META: ShowcaseSceneMeta = {
  id: 'origami',
  sendLabel: 'SEND',
  dispatchedTitle: 'Message in Flight',
  resetLabel: 'Send another',
  theme: 'origami',
  durationSec: 4.6,
  toneMapping: 'pbr-neutral',
};

// Idle card: level and unrotated so the DOM form on top of it is square to the screen.
const IDLE_PAPER_POS: readonly [number, number, number] = [0.0, 0.125, 0.08];

interface CameraKey {
  readonly p: number;
  readonly eye: readonly [number, number, number];
  readonly target: readonly [number, number, number];
  readonly fovDeg: number;
}

// One camera move through four poses. Idle looks straight down; the others are the three
// storyboard panels. The launch pose is reached at 0.88, just before the plane settles.
const CAMERA_KEYS: readonly CameraKey[] = [
  { p: 0.0, eye: [0.0, 3.88, -0.036], target: [0.0, 0.125, -0.042], fovDeg: 26 },
  { p: 0.26, eye: [-0.3, 3.0, 2.0], target: [0.05, 0.2, 0.08], fovDeg: 28 },
  { p: 0.6, eye: [-0.353, 1.551, 2.798], target: [-0.113, 0.207, 0.055], fovDeg: 28 },
  { p: 0.88, eye: [0.0, 1.32, 3.14], target: [0.04, 0.62, -0.04], fovDeg: 34 },
];
/** Narrowest window (width over height) each view is framed for; below it the view widens. */
const IDLE_MIN_ASPECT = 1;
const FLIGHT_MIN_ASPECT = 1.45;

/**
 * The same keys as an orbit around the target: `[p, tx, ty, tz, distance, elevation, azimuth, fov]`.
 * The idle camera looks straight down, where the heading of an eye/target pair is decided by
 * millimetres; blending eye positions made the view snap round in the first frames of the move.
 * Blending elevation and azimuth turns it evenly.
 */
const CAMERA_ORBIT: ReadonlyArray<readonly number[]> = CAMERA_KEYS.map((k) => {
  const dx = k.eye[0] - k.target[0];
  const dy = k.eye[1] - k.target[1];
  const dz = k.eye[2] - k.target[2];
  const dist = Math.hypot(dx, dy, dz);
  return [k.p, k.target[0], k.target[1], k.target[2], dist, Math.asin(dy / dist), Math.atan2(dx, dz), k.fovDeg];
});

// Hover pose of the finished plane (storyboard panel 02): seen from behind its left side and
// above, nose away to the upper right, rolled toward the lens so that both wing tops and the
// inside of the keel show. This and the 0.6 camera key were solved together, so that the plane's
// eight corners land where the panel has them; the tail is a hand's width above the table, which
// puts the shadow where the panel has it.
const HOVER_POS: readonly [number, number, number] = [0.1, 0.357, 0.0];
const HOVER_ROT: readonly [number, number, number] = [0.188, -0.864, -0.325];
// Extra heading of the open sheet at panel 01, on top of the card's own.
const FOLD_YAW = 0.2;

// Flight path and ribbon centreline, one centripetal Catmull-Rom curve. The plane itself only
// flies from LAUNCH_START_U to the perch (point 4); the part left of the launch point is where the
// ribbon unfurls back out of frame, and the last point only shapes the tangent at the perch.
const FLIGHT_SPLINE_PTS: ReadonlyArray<readonly [number, number, number]> = [
  [-1.9, 0.05, 1.5],
  [-0.88, 0.52, 0.5],
  [0.0, 0.3, 0.5],
  [0.42, 0.42, 0.1],
  [1.41, 1.06, -0.7],
  [2.58, 1.97, -1.68],
];
const PERCH_POINT_INDEX = 4;
// The plane flies along the path nose first and only banks a little further on the way, so that at
// the perch the lower launch camera sees both wing tops again (storyboard panel 03).
const PERCH_ROLL = -0.41;
// The path is also where the ribbon lies, and it starts low over the table. The plane rides this
// much above it at the release, so that the tail clears the table, and settles onto it as it climbs.
const LAUNCH_LIFT_M = 0.12;
// The plane shrinks a little as it climbs away, on top of the perspective.
const FLIGHT_END_SCALE = 0.83;
const LAUNCH_START_U = 0.42;

// Key light over the card and the open sheet: raking, so that a facet tipped a few degrees toward
// it or away takes a clearly different tone, and one tipped twenty degrees away gets none of it.
const SUN_ELEVATION_DEG = 20;
const SUN_AZIMUTH_DEG = -140;
// Over the finished plane the key stands almost overhead, where both wing tops face it squarely
// through the whole flight and the inside of the keel only gets a glancing share. Under the raking
// key the wing that leans toward the lens was out of the light and the plane was half grey.
const SUN_ELEVATION_FLIGHT_DEG = 78;
const SUN_AZIMUTH_FLIGHT_DEG = -40;
// Light on a level sheet (intensity times the sine of the elevation). The card sits just under the
// top of the tone curve, where its embossed folds still show; the plane is the brightest thing in
// the frame.
const SUN_LEVEL_IDLE = 2.67;
const SUN_LEVEL_FLIGHT = 3.4;
// The backdrop's fall-off is drawn for a dark veil; this share of it leaves the right of the set
// a step under the paper's white without going grey.
const BACKDROP_VEIL_OPACITY = 0.62;
// The table shadow is the one the broad overhead source would cast: from the upper left like the
// key but steeper, so it stays under the paper instead of sliding out of frame as the plane
// rises.
const SHADOW_ELEVATION_DEG = 48;
const SHADOW_AZIMUTH_DEG = -128;

// Ground-shadow decal: a square of table that follows the paper, with the paper's own silhouette
// projected into it every time the pose changes.
const SHADOW_SPAN_M = 3.6;

// The sun shadow map only has to hold the paper's shadows on itself, so it is fitted round the
// paper and follows it. Spread over the whole set its texels showed as a saw-tooth edge wherever a
// flap's shadow starts at the fold. It is re-centred in steps: every move re-renders the map.
const SELF_SHADOW_RADIUS_M = 1.1;
const SELF_SHADOW_STEP_M = 0.1;
const SHADOW_TEX_PX = 512;

const RIBBON_SEGS = 176;
const RIBBON_ACROSS = 33;
// Half-width of the gold thread, metres: about two pixels at the launch camera.
const THREAD_HALF_WIDTH_M = 0.0045;

// The typed ink fades out of the sheet while it closes, in steps small enough to pass as a fade
// (each step re-uploads the canvas), and the card's old creases are pressed out with it. After the
// last step the wing tops are plain paper with this share of the relief left, which is its tooth.
const INK_FADE_START = 0.4;
const INK_FADE_END = 0.49;
const INK_FADE_STEPS = 10;
const PRESSED_RELIEF = 0.08;

const IDLE_LIGHT_FADE_END = 0.5;
// The table light and the key change in this many steps each: every step re-uploads a mesh or
// re-resolves the environment, and steps this small pass as a fade.
const LIGHT_STEPS = 24;

/**
 * Live playback speed. Seek progress `p` is the storyboard clock (0.26, 0.60 and 0.90 are the
 * three panels); real time is mapped onto it through these knots `[time01, p, dp/dt]` so the fold
 * eases into a settle when the corners land (0.45), rests on the finished plane (0.60), draws back
 * slowly, and reaches the launch at 0.68 of the duration, where the launch sound is scheduled.
 */
const PACE_KNOTS: ReadonlyArray<readonly [number, number, number]> = [
  [0.0, 0.0, 0.0],
  [0.32, 0.45, 0.3],
  [0.5, 0.6, 0.0],
  [0.55, 0.615, 0.45],
  [0.68, 0.7, 0.9375],
  [1.0, 1.0, 0.9375],
];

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

/** Cubic Hermite between two values with end slopes given per unit of the interval's own length. */
function hermite(a: number, b: number, ma: number, mb: number, span: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    (2 * t3 - 3 * t2 + 1) * a + (t3 - 2 * t2 + t) * span * ma + (-2 * t3 + 3 * t2) * b + (t3 - t2) * span * mb
  );
}

function paceProgress(time01: number): number {
  const t = clamp01(time01);
  for (let i = 1; i < PACE_KNOTS.length; i++) {
    const k0 = PACE_KNOTS[i - 1]!;
    const k1 = PACE_KNOTS[i]!;
    if (t <= k1[0]) {
      const span = k1[0] - k0[0];
      return hermite(k0[1], k1[1], k0[2], k1[2], span, (t - k0[0]) / span);
    }
  }
  return 1;
}

/** A dip that starts and ends at zero and is over quickly: the give of paper coming to rest. */
function settleBump(p: number, start: number, length: number): number {
  const x = clamp01((p - start) / length);
  return Math.sin(x * Math.PI) * (1 - x);
}

/** Zero speed at release, top speed almost at once, then a long glide into the perch. */
function launchEase(x: number): number {
  return 1 - Math.pow(1 - Math.pow(clamp01(x), 1.3), 3.2);
}

function stageForProgress(progress01: number): string {
  if (progress01 < 0.54) return '01 · CREASE & FOLD';
  if (progress01 < 0.7) return '02 · WIND UP';
  return '03 · LAUNCH';
}

function selfShadowBounds(center: readonly [number, number, number]): SunShadowBounds {
  return {
    center: [center[0], center[1], center[2]],
    radius: SELF_SHADOW_RADIUS_M,
    back: 10,
    near: 0.5,
    far: 24,
    singleCascade: true,
  };
}

/**
 * Draws a canvas laid out like the card into `out` laid out like the rig's sheet: a quarter turn,
 * so the card's right edge (the nose) becomes the top row.
 */
function cardToSheetCanvas(card: HTMLCanvasElement, out: HTMLCanvasElement): void {
  if (out.width !== card.height || out.height !== card.width) {
    out.width = card.height;
    out.height = card.width;
  }
  const ctx = out.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(0, -1, 1, 0, 0, out.height);
  ctx.drawImage(card, 0, 0);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

function createQuadMesh(size: number): MeshData {
  const h = size * 0.5;
  return raw({
    positions: [-h, 0, -h, h, 0, -h, -h, 0, h, h, 0, h],
    normals: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
    uvs: [0, 0, 1, 0, 0, 1, 1, 1],
    indices: [0, 2, 1, 1, 2, 3],
  });
}

interface Ribbon {
  readonly id: string;
  readonly mesh: MeshData;
  readonly positions: Float32Array;
  readonly colors: Float32Array;
}

/**
 * Position of column `j` across the strip, -1..1, packed a little toward the hems, where the cloth
 * turns fastest, but still close enough in the middle to carry the pleats.
 */
function ribbonSide(j: number): number {
  const x = (j / (RIBBON_ACROSS - 1)) * 2 - 1;
  return 0.5 * (x + Math.sin(x * Math.PI * 0.5));
}

/** A strip of RIBBON_SEGS x (RIBBON_ACROSS - 1) quads whose vertices are streamed every frame. */
function createRibbon(id: string): Ribbon {
  const rows = RIBBON_SEGS + 1;
  const vertCount = rows * RIBBON_ACROSS;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const colors = new Float32Array(vertCount * 4);
  const indices = new Uint32Array(RIBBON_SEGS * (RIBBON_ACROSS - 1) * 6);
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < RIBBON_ACROSS; j++) {
      const vi = i * RIBBON_ACROSS + j;
      normals[vi * 3 + 1] = 1;
      uvs[vi * 2] = i / RIBBON_SEGS;
      uvs[vi * 2 + 1] = j / (RIBBON_ACROSS - 1);
    }
  }
  let o = 0;
  for (let i = 0; i < RIBBON_SEGS; i++) {
    for (let j = 0; j < RIBBON_ACROSS - 1; j++) {
      const a = i * RIBBON_ACROSS + j;
      const b = a + 1;
      const c = a + RIBBON_ACROSS;
      const d = c + 1;
      indices[o++] = a;
      indices[o++] = b;
      indices[o++] = c;
      indices[o++] = b;
      indices[o++] = d;
      indices[o++] = c;
    }
  }
  return { id, mesh: raw({ positions, normals, uvs, colors, indices }), positions, colors };
}

/**
 * One length of silk. It is a broad veil where it trails free, makes a half turn at `turnAt`
 * (so its hems cross there) and runs on to the plane as a narrow band.
 */
interface VeilShape {
  /** Vertex colour of the dye. */
  readonly dye: readonly [number, number, number];
  /** Half-width of the free veil in metres, and the fraction of it left after the turn. */
  readonly halfWidth: number;
  readonly slim: number;
  /** Metres along the path where the half turn sits, and the length it takes. */
  readonly turnAt: number;
  readonly turnSpan: number;
  /** Angle between the cloth and the view before the turn; 0 faces the camera squarely. */
  readonly theta0: number;
  /** How far the cross-section is cupped, in radians of surface angle at the hem. */
  readonly curl: number;
  /** Lateral sway in metres and its phase. */
  readonly sway: number;
  readonly swayPhase: number;
  /** Opacity of one layer of the cloth seen square on, and the extra at the rolled hem. */
  readonly density: number;
  readonly hem: number;
  /** Opacity of a bright line down the middle of the narrow band; 0 for plain cloth. */
  readonly core: number;
  /** Number of lengthwise pleats across the free veil; they show as fine denser lines. */
  readonly pleats: number;
  /** Metres the free end is carried toward the camera and up, away from the flight path. */
  readonly driftZ: number;
  readonly driftY: number;
}

// Drawn in this order: two cobalt veils that cross each other once, then the gold, which is a
// pale veil at its free end and a bright thread inside the blue from the turn to the plane.
const VEILS: readonly VeilShape[] = [
  {
    dye: [0.0, 0.16, 0.85], halfWidth: 0.21, slim: 0.24, turnAt: 2.25, turnSpan: 0.8, theta0: 0.42, curl: 0.5,
    sway: 0.03, swayPhase: 0.0, density: 0.075, hem: 0.3, core: 0, pleats: 4, driftZ: 0.9, driftY: 0,
  },
  {
    dye: [0.0, 0.2, 0.9], halfWidth: 0.14, slim: 0.26, turnAt: 2.95, turnSpan: 1.1, theta0: -0.5, curl: -0.4,
    sway: 0.04, swayPhase: 2.1, density: 0.06, hem: 0.22, core: 0, pleats: 3, driftZ: 1.4, driftY: -0.1,
  },
  {
    dye: [1.0, 0.64, 0.2], halfWidth: 0.15, slim: 0.07, turnAt: 2.0, turnSpan: 1.2, theta0: 0.3, curl: 0.3,
    sway: 0.035, swayPhase: 3.4, density: 0.075, hem: 0.06, core: 0.92, pleats: 0, driftZ: 2.3, driftY: -0.2,
  },
];

export function createOrigamiScene(): ContactSceneController {
  let rig: OrigamiPaperRig | null = null;
  let idleDaylight: IdleDaylight | null = null;
  let idleLightStrength = 1;
  let sunTurn = 0;
  let flightSpline: SplineHandle | null = null;
  let flightLength = 1;
  let perchU = 0.8;
  let ribbons: ReadonlyArray<readonly [Ribbon, VeilShape]> = [];
  let shadowCanvas: HTMLCanvasElement | null = null;
  let shadowCtx: CanvasRenderingContext2D | null = null;
  let shadowPts = new Float32Array(0);
  let shadowIndices: ArrayLike<number> = [];

  let mounted = false;
  let mode: 'idle' | 'animating' | 'dispatched' = 'idle';
  let progress01 = 0;
  // Live-only clocks; all three are zero while seeking so seek frames are deterministic.
  let playSec = 0;
  let flowSec = 0;
  let hangSec = 0;

  let sendHovered = false;
  let hoverBlend = 0;
  let typingPulse = 0;
  let lastShadowP = -1;
  let ribbonsShown = false;
  const selfShadowCenter: [number, number, number] = [NaN, NaN, NaN];

  // `frontCanvas` is what the paper wears for good: the form, turned into the sheet's layout
  // (`formSheet`), mixed toward the plain sheet from INK_FADE_START on. `inkLevel` counts the
  // remaining steps of ink. Only its pixels are uploaded again; a new canvas object would make the
  // engine rebuild its whole texture stack, which showed as long frames at Send and at the fade.
  let frontCanvas: HTMLCanvasElement | null = null;
  let formSheet: HTMLCanvasElement | null = null;
  let cleanSheetCanvas: HTMLCanvasElement | null = null;
  let pressedSheet: HTMLCanvasElement | null = null;
  let inkLevel = INK_FADE_STEPS;

  function drawFront(): void {
    const ctx = frontCanvas?.getContext('2d');
    if (!ctx || !formSheet || !cleanSheetCanvas || !pressedSheet) return;
    const ink = inkLevel / INK_FADE_STEPS;
    ctx.globalAlpha = 1;
    ctx.drawImage(cleanSheetCanvas, 0, 0);
    ctx.globalAlpha = ink;
    ctx.drawImage(formSheet, 0, 0);
    ctx.globalAlpha = 1 - ink;
    ctx.drawImage(pressedSheet, 0, 0);
    ctx.globalAlpha = 1;
  }

  /** Sun for `turn` 0 (card and open sheet) .. 1 (finished plane), keeping the light on a level sheet rising evenly. */
  function sunAt(turn: number): { sunElevation: number; sunAzimuth: number; sunIntensity: number } {
    const sunElevation = lerp(SUN_ELEVATION_DEG, SUN_ELEVATION_FLIGHT_DEG, turn);
    return {
      sunElevation,
      sunAzimuth: lerp(SUN_AZIMUTH_DEG, SUN_AZIMUTH_FLIGHT_DEG, turn),
      sunIntensity: lerp(SUN_LEVEL_IDLE, SUN_LEVEL_FLIGHT, turn) / Math.sin((sunElevation * Math.PI) / 180),
    };
  }

  const shadowDir = sunDirFromAngles(SHADOW_ELEVATION_DEG, SHADOW_AZIMUTH_DEG);
  const liveIdlePos: [number, number, number] = [IDLE_PAPER_POS[0], IDLE_PAPER_POS[1], IDLE_PAPER_POS[2]];

  const tmpPos: [number, number, number] = [0, 0, 0];
  const tmpRot: [number, number, number] = [0, 0, 0];
  const tmpTan: [number, number, number] = [0, 0, 0];
  const tmpStartPt: [number, number, number] = [0, 0, 0];
  const tmpStartRot: [number, number, number] = [0, 0, 0];
  const tmpPt: [number, number, number] = [0, 0, 0];
  const tailLocal: [number, number, number] = [0, 0, PAPER_HALF_H];
  let tailLocalKnown = false;
  const tmpMat = new Float32Array(16);

  function getPaperQuad(): PaperQuadCorners {
    const m = mat4.fromTRS(liveIdlePos, [0, 0, 0], 1);
    const yLift = 0.002;
    const tl = mat4.transformPoint(m, [-CARD_HALF_W, yLift, -CARD_HALF_H]);
    const tr = mat4.transformPoint(m, [CARD_HALF_W, yLift, -CARD_HALF_H]);
    const bl = mat4.transformPoint(m, [-CARD_HALF_W, yLift, CARD_HALF_H]);
    const br = mat4.transformPoint(m, [CARD_HALF_W, yLift, CARD_HALF_H]);
    const sc = mat4.transformPoint(m, [SEND_CARD_X, 0.012, SEND_CARD_Z]);
    return {
      topLeft: [tl[0], tl[1], tl[2]],
      topRight: [tr[0], tr[1], tr[2]],
      bottomLeft: [bl[0], bl[1], bl[2]],
      bottomRight: [br[0], br[1], br[2]],
      sendCenter: [sc[0], sc[1], sc[2]],
      sendRadius: SEND_BUTTON_RADIUS * 1.05,
    };
  }

  /** Attitude of the plane flying along the path at `u`. Local nose is -Z, keel is -Y. */
  function flightAttitude(u: number, glide01: number, outRot: [number, number, number]): void {
    flightSpline!.getTangentAt(u, tmpTan);
    outRot[0] = Math.atan2(tmpTan[1], Math.hypot(tmpTan[0], tmpTan[2]));
    outRot[1] = Math.atan2(-tmpTan[0], -tmpTan[2]);
    outRot[2] = lerp(HOVER_ROT[2], PERCH_ROLL, glide01);
  }

  /** World position, YXZ Euler rotation and (returned) scale of the sheet or plane at `p`. */
  function evalPaperTransform(
    p: number,
    idleTimeSec: number,
    outPos: [number, number, number],
    outRot: [number, number, number],
  ): number {
    if (p <= 0.0001) {
      outPos[0] = IDLE_PAPER_POS[0];
      outPos[1] = IDLE_PAPER_POS[1] + Math.sin(idleTimeSec * 1.55) * 0.003 + Math.sin(typingPulse * Math.PI) * 0.0045;
      outPos[2] = IDLE_PAPER_POS[2];
      outRot[0] = 0;
      outRot[1] = RIG_TO_CARD_YAW;
      outRot[2] = 0;
      liveIdlePos[0] = outPos[0];
      liveIdlePos[1] = outPos[1];
      liveIdlePos[2] = outPos[2];
      return 1.0;
    }

    if (p <= 0.7) {
      // Lift off the table while the corners fold (panel 01 pose at 0.26), then turn to the
      // hover (panel 02) by 0.58, once the dart fold has made the sheet narrow enough to swing
      // round inside the frame. Each landing gives a little.
      const toFold = smootherstep(0.0, 0.28, p);
      const toHover = smootherstep(0.36, 0.58, p);
      // Nose-up and banked only once there is a keel to hang below the wings.
      const toKeel = smootherstep(0.42, 0.58, p);
      const give = settleBump(p, 0.44, 0.07) * 0.5 + settleBump(p, 0.555, 0.06);

      const hx = lerp(lerp(IDLE_PAPER_POS[0], 0.02, toFold), HOVER_POS[0], toHover);
      const hy = lerp(lerp(IDLE_PAPER_POS[1], 0.2, toFold), HOVER_POS[1], toHover) - give * 0.014;
      const hz = lerp(lerp(IDLE_PAPER_POS[2], 0.04, toFold), HOVER_POS[2], toHover);
      const hrx = lerp(lerp(0.0, 0.1, toFold), HOVER_ROT[0], toKeel) - give * 0.02;
      const hry = lerp(RIG_TO_CARD_YAW + FOLD_YAW * toFold, HOVER_ROT[1], toHover);
      const hrz = lerp(lerp(0.0, -0.09, toFold), HOVER_ROT[2], toKeel) + give * 0.025;

      // Anticipation: draw back along the flight path to the launch point, nose settling onto
      // the launch heading, so the release continues the same line with no change of attitude.
      const pull = smootherstep(0.61, 0.7, p);
      flightSpline!.getPointAt(LAUNCH_START_U, tmpStartPt);
      flightAttitude(LAUNCH_START_U, 0, tmpStartRot);
      const coil = Math.sin(pull * Math.PI);
      outPos[0] = lerp(hx, tmpStartPt[0], pull);
      outPos[1] = lerp(hy, tmpStartPt[1] + LAUNCH_LIFT_M, pull) + coil * 0.03;
      outPos[2] = lerp(hz, tmpStartPt[2], pull);
      outRot[0] = lerp(hrx, tmpStartRot[0], pull) + coil * 0.07;
      outRot[1] = lerp(hry, tmpStartRot[1], pull);
      outRot[2] = lerp(hrz, tmpStartRot[2], pull);
      return 1.0;
    }

    const glide = launchEase((p - 0.7) / 0.3);
    const u = lerp(LAUNCH_START_U, perchU, glide);
    flightSpline!.getPointAt(u, outPos);
    outPos[1] += LAUNCH_LIFT_M * (1 - smoothstep(0.1, 0.9, glide));
    flightAttitude(u, glide, outRot);

    // Hanging at the perch after a live send: a slow bob that fades in from rest.
    const hang = smoothstep(0.0, 1.2, hangSec);
    outPos[1] += hang * 0.022 * Math.sin(hangSec * 1.7);
    outRot[0] += hang * 0.022 * Math.sin(hangSec * 1.7 + 1.1);
    outRot[2] += hang * 0.03 * Math.sin(hangSec * 1.15 + 0.4);

    return lerp(1.0, FLIGHT_END_SCALE, glide);
  }

  /** Catmull-Rom through CAMERA_ORBIT, at rest on the first and last key. */
  function evalCameraPose(p: number, viewer: ViewerHandle): CameraPose {
    const last = CAMERA_ORBIT.length - 1;
    let i = 0;
    while (i < last - 1 && p > CAMERA_ORBIT[i + 1]![0]!) i++;
    const k0 = CAMERA_ORBIT[i]!;
    const k1 = CAMERA_ORBIT[i + 1]!;
    const span = k1[0]! - k0[0]!;
    const t = clamp01((p - k0[0]!) / span);
    const slope = (idx: number, c: number): number => {
      if (idx <= 0 || idx >= last) return 0;
      const a = CAMERA_ORBIT[idx - 1]!;
      const b = CAMERA_ORBIT[idx + 1]!;
      return (b[c]! - a[c]!) / (b[0]! - a[0]!);
    };
    const at = (c: number): number => hermite(k0[c]!, k1[c]!, slope(i, c), slope(i + 1, c), span, t);

    const tx = at(1);
    const ty = at(2);
    const tz = at(3);
    const dist = at(4);
    const elevation = at(5);
    const azimuth = at(6);
    const eye: [number, number, number] = [
      tx + dist * Math.cos(elevation) * Math.sin(azimuth),
      ty + dist * Math.sin(elevation),
      tz + dist * Math.cos(elevation) * Math.cos(azimuth),
    ];
    const minAspect = lerp(IDLE_MIN_ASPECT, FLIGHT_MIN_ASPECT, smoothstep(0, 0.2, p));
    return { eye, target: [tx, ty, tz], fovDeg: fitFov(viewer, at(7), minAspect) };
  }

  /** Rear end of the spine (the bottom of the keel at the tail) in rig space: the ribbons are tied on here. */
  function locateTail(positions: Float32Array): void {
    let best = -Infinity;
    for (let i = 0; i < positions.length; i += 3) {
      if (Math.abs(positions[i]!) < 0.004 && positions[i + 2]! > best) {
        best = positions[i + 2]!;
        tailLocal[0] = 0;
        tailLocal[1] = positions[i + 1]!;
        tailLocal[2] = best;
      }
    }
    tailLocalKnown = true;
  }

  /**
   * Lays the silk along the flight path behind the plane. `worldMat` is the plane's transform
   * this frame; the head of every veil is pinned to the tail point under it. The cloth frame is
   * built against the line of sight from `eye`, so the turn angle is also the angle between the
   * cloth and the view, and that angle sets the opacity: thin cloth is densest seen edge on.
   */
  function updateRibbons(p: number, worldMat: Float32Array, eye: readonly number[], viewer: ViewerHandle): void {
    const spline = flightSpline;
    const show = p > 0.7 && spline !== null && rig !== null;
    if (show !== ribbonsShown) {
      for (const [ribbon] of ribbons) viewer.setVisible(ribbon.id, show);
      ribbonsShown = show;
    }
    if (!show || !spline || !rig) return;
    if (!tailLocalKnown) locateTail(rig.frontPositions);

    const tail = mat4.transformPoint(worldMat, tailLocal);
    const glide = launchEase((p - 0.7) / 0.3);
    const tailGapU = (Math.abs(tailLocal[2]) * lerp(1.0, FLIGHT_END_SCALE, glide)) / flightLength;
    const uHead = lerp(LAUNCH_START_U, perchU, glide) - tailGapU;
    // The free end runs back out of frame to the left faster than the plane climbs away.
    const uFree = Math.min(uHead - 1e-3, lerp(LAUNCH_START_U - tailGapU, 0, smootherstep(0.7, 0.86, p)));
    spline.getPointAt(uHead, tmpPt);
    const pinX = tail[0] - tmpPt[0];
    const pinY = tail[1] - tmpPt[1];
    const pinZ = tail[2] - tmpPt[2];
    const appear = smoothstep(0.7, 0.75, p);
    // A short ribbon is a narrow one: it only opens out as it pays out behind the plane.
    const paidOut = smoothstep(0.0, 2.2, (uHead - uFree) * flightLength);

    for (const [ribbon, shape] of ribbons) {
      const { positions, colors } = ribbon;
      for (let i = 0; i <= RIBBON_SEGS; i++) {
        const f = i / RIBBON_SEGS;
        const u = lerp(uFree, uHead, f);
        const s = u * flightLength;
        spline.getPointAt(u, tmpPt);
        spline.getTangentAt(u, tmpTan);

        // Level side vector and up-ish normal of the path, for the sway.
        const tl = Math.hypot(tmpTan[0], tmpTan[1], tmpTan[2]) || 1;
        const tx = tmpTan[0] / tl;
        const ty = tmpTan[1] / tl;
        const tz = tmpTan[2] / tl;
        const sl = Math.hypot(tz, tx) || 1;
        const sx = -tz / sl;
        const sz = tx / sl;
        const nx = -ty * sz;
        const ny = tz * sx - tx * sz;
        const nz = ty * sx;

        // Free silk sways; the sway dies out toward the head, where it is tied to the plane.
        const loose = 1 - smoothstep(0.45, 0.95, f);
        const pin = smootherstep(0.7, 1.0, f);
        const wave = Math.sin(s * 2.1 - flowSec * 1.5 + shape.swayPhase);
        const wave2 = Math.sin(s * 1.3 - flowSec * 0.95 + shape.swayPhase * 1.7);
        const away = Math.pow(clamp01(1 - s / 2.8), 1.7);
        const cx = tmpPt[0] + pinX * pin + (nx * wave + sx * wave2) * shape.sway * loose;
        const cy = Math.max(0.03, tmpPt[1] + pinY * pin + ny * wave * shape.sway * loose + shape.driftY * away);
        const cz = tmpPt[2] + pinZ * pin + (nz * wave + sz * wave2) * shape.sway * loose + shape.driftZ * away;

        // Cloth frame against the line of sight: `a` lies across the view, `b` points at the eye.
        let vx = eye[0]! - cx;
        let vy = eye[1]! - cy;
        let vz = eye[2]! - cz;
        const vl = Math.hypot(vx, vy, vz) || 1;
        vx /= vl;
        vy /= vl;
        vz /= vl;
        let ax = ty * vz - tz * vy;
        let ay = tz * vx - tx * vz;
        let az = tx * vy - ty * vx;
        const al = Math.hypot(ax, ay, az) || 1;
        ax /= al;
        ay /= al;
        az /= al;
        const bx = ay * tz - az * ty;
        const by = az * tx - ax * tz;
        const bz = ax * ty - ay * tx;

        const turned = smootherstep(shape.turnAt - shape.turnSpan * 0.5, shape.turnAt + shape.turnSpan * 0.5, s);
        const theta =
          shape.theta0 + Math.PI * turned + 0.2 * Math.sin(s * 0.9 - flowSec * 0.6 + shape.swayPhase);
        const ct = Math.cos(theta);
        const st = Math.sin(theta);
        // Broad where it billows free, narrow after the turn, drawn down to a point at the knot.
        const taper = shape.halfWidth * paidOut * lerp(1 + 0.5 * away, shape.slim, turned) * (0.1 + 0.9 * Math.pow(1 - f, 0.4));
        // The thread keeps its width and its colour right up to the knot; cloth thins out into it.
        const thread = shape.core > 0 ? turned : 0;
        const halfW = Math.max(taper, THREAD_HALF_WIDTH_M * thread);
        const fade = appear * smoothstep(0.0, 0.14, f) * (1 - 0.92 * (1 - thread) * smoothstep(0.8, 1.0, f));
        // Gathered into a narrow band the same cloth lies in more layers, and most where it turns over.
        const layers = lerp(1, 2.2, turned) + 0.9 * Math.sin(Math.PI * turned);
        const pleatPhase = s * 1.1 + shape.swayPhase;
        const pleated = shape.pleats * (1 - turned);

        for (let j = 0; j < RIBBON_ACROSS; j++) {
          const side = ribbonSide(j);
          const cup = shape.curl * side;
          const off = halfW * side;
          const lift = halfW * shape.curl * 0.5 * (1 - side * side);
          const wAcross = off * ct - lift * st;
          const wToward = off * st + lift * ct;
          const vo = (i * RIBBON_ACROSS + j) * 3;
          positions[vo] = cx + ax * wAcross + bx * wToward;
          positions[vo + 1] = Math.max(0.012, cy + ay * wAcross + by * wToward);
          positions[vo + 2] = cz + az * wAcross + bz * wToward;

          const facing = Math.max(0.16, Math.abs(Math.cos(theta + cup)));
          const edge = Math.abs(side);
          // A pleat seen from the front is a narrow line of doubled cloth.
          const pleat = pleated > 0 ? Math.pow(0.5 + 0.5 * Math.cos(side * Math.PI * shape.pleats + pleatPhase), 3) : 0;
          const thin =
            shape.density * layers * (1 + (shape.hem / shape.density) * Math.pow(edge, 3) + 0.9 * pleat * (1 - turned));
          let alpha = 1 - Math.pow(1 - Math.min(0.9, thin), 1 / facing);
          if (shape.core > 0) {
            const line = 1 - edge * edge * edge * edge;
            alpha = lerp(alpha, shape.core * line, turned);
          }
          alpha *= fade * (1 - smoothstep(0.93, 1.0, edge));
          const co = (i * RIBBON_ACROSS + j) * 4;
          colors[co] = shape.dye[0];
          colors[co + 1] = shape.dye[1];
          colors[co + 2] = shape.dye[2];
          colors[co + 3] = alpha;
        }
      }
      viewer.updateMeshVertices(ribbon.id, { positions, colors });
    }
  }

  /**
   * Redraws the ground shadow from the paper's current silhouette, projected onto the table along
   * `shadowDir`. A broad source throws a shadow that is firm and dark where the paper is close
   * to the table and spreads and thins further out, so the silhouette is laid down three times:
   * where the light puts it, and twice further along the same way, each wider and fainter.
   * A fourth, straight below, is the occlusion under a sheet that is nearly on the table.
   */
  function updateGroundShadow(worldMat: Float32Array, viewer: ViewerHandle): void {
    const canvas = shadowCanvas;
    const ctx = shadowCtx;
    if (!rig || !canvas || !ctx) return;

    const src = rig.frontPositions;
    const vertCount = src.length / 3;
    const m = worldMat;
    // Per vertex: the point straight below on the table, and the offset from it to the cast point.
    let sumY = 0;
    for (let i = 0; i < vertCount; i++) {
      const x = src[i * 3]!;
      const y = src[i * 3 + 1]!;
      const z = src[i * 3 + 2]!;
      const wx = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
      const wy = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
      const wz = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
      const drop = Math.max(0, wy) / shadowDir[1];
      shadowPts[i * 4] = wx;
      shadowPts[i * 4 + 1] = wz;
      shadowPts[i * 4 + 2] = -shadowDir[0] * drop;
      shadowPts[i * 4 + 3] = -shadowDir[2] * drop;
      sumY += wy;
    }
    const height = Math.max(0, sumY / vertCount);
    const strength = (1 - 0.4 * smoothstep(0.15, 0.9, height)) * (1 - smoothstep(0.6, 1.0, height));
    const visible = strength > 0.01;
    viewer.setVisible('origami-shadow', visible);
    if (!visible) return;

    // Close to the table the penumbra reaches well past the core; high up the two merge.
    const reach = 1 + 2.2 * Math.exp(-height / 0.25);
    const drop0 = Math.max(0, m[13]!) / shadowDir[1];
    const cx = m[12]! - shadowDir[0] * drop0 * reach * 0.5;
    const cz = m[14]! - shadowDir[2] * drop0 * reach * 0.5;
    const pxPerM = SHADOW_TEX_PX / SHADOW_SPAN_M;
    const half = SHADOW_TEX_PX * 0.5;

    const fillSilhouette = (throwScale: number, blurM: number, alpha: number): void => {
      ctx.filter = `blur(${(blurM * pxPerM).toFixed(2)}px)`;
      ctx.fillStyle = `rgba(92, 80, 62, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      for (let t = 0; t < shadowIndices.length; t += 3) {
        const a = shadowIndices[t]! * 4;
        const b = shadowIndices[t + 1]! * 4;
        const c = shadowIndices[t + 2]! * 4;
        const ax = (shadowPts[a]! + shadowPts[a + 2]! * throwScale - cx) * pxPerM + half;
        const ay = (shadowPts[a + 1]! + shadowPts[a + 3]! * throwScale - cz) * pxPerM + half;
        const bx = (shadowPts[b]! + shadowPts[b + 2]! * throwScale - cx) * pxPerM + half;
        const by = (shadowPts[b + 1]! + shadowPts[b + 3]! * throwScale - cz) * pxPerM + half;
        const ccx = (shadowPts[c]! + shadowPts[c + 2]! * throwScale - cx) * pxPerM + half;
        const ccy = (shadowPts[c + 1]! + shadowPts[c + 3]! * throwScale - cz) * pxPerM + half;
        // One winding for every triangle, or overlapping facets would cancel under nonzero fill.
        const area = (bx - ax) * (ccy - ay) - (by - ay) * (ccx - ax);
        if (Math.abs(area) < 0.01) continue;
        ctx.moveTo(ax, ay);
        if (area > 0) {
          ctx.lineTo(bx, by);
          ctx.lineTo(ccx, ccy);
        } else {
          ctx.lineTo(ccx, ccy);
          ctx.lineTo(bx, by);
        }
        ctx.closePath();
      }
      ctx.fill();
    };

    ctx.clearRect(0, 0, SHADOW_TEX_PX, SHADOW_TEX_PX);
    // Straight below, tight: the dark line a sheet lying just off the table has all round it.
    const rim = Math.exp(-height / 0.14);
    if (rim > 0.02) fillSilhouette(0, 0.012 + height * 0.06, 0.3 * rim);
    // In the air nothing bounces back under the paper, so the pool below it is deeper.
    const aloft = smoothstep(0.05, 0.45, height);
    fillSilhouette(reach, 0.11 + height * 0.36, lerp(0.12, 0.06, aloft) * strength);
    fillSilhouette((1 + reach) * 0.5, 0.05 + height * 0.16, lerp(0.14, 0.2, aloft) * strength);
    // The firm layer keeps the paper's own outline, so the pool still has the shape of the plane.
    fillSilhouette(1, 0.018 + height * 0.05, lerp(0.26, 0.34, aloft) * strength);
    ctx.filter = 'none';

    // Aloft, the part of the shadow thrown furthest is the part furthest from the paper: it
    // thins out along the throw, while the end under the plane stays firm.
    if (aloft > 0.01) {
      const throwLen = Math.hypot(shadowDir[0], shadowDir[2]) || 1;
      const tx = -shadowDir[0] / throwLen;
      const tz = -shadowDir[2] / throwLen;
      const from = -0.3 * pxPerM;
      const to = 1.0 * pxPerM;
      const thin = ctx.createLinearGradient(half + tx * from, half + tz * from, half + tx * to, half + tz * to);
      thin.addColorStop(0, 'rgba(0, 0, 0, 1)');
      thin.addColorStop(1, `rgba(0, 0, 0, ${(1 - 0.85 * aloft).toFixed(3)})`);
      ctx.globalCompositeOperation = 'destination-in';
      ctx.fillStyle = thin;
      ctx.fillRect(0, 0, SHADOW_TEX_PX, SHADOW_TEX_PX);
      ctx.globalCompositeOperation = 'source-over';
    }

    viewer.updateTexture(canvas);
    viewer.updateTransform('origami-shadow', { pos: [cx, 0.003, cz] });
  }

  function applySceneState(p: number, idleTimeSec: number, viewer: ViewerHandle, immediateCam: boolean): void {
    if (!rig || !mounted) return;

    const level = Math.round((1 - smoothstep(INK_FADE_START, INK_FADE_END, p)) * INK_FADE_STEPS);
    if (level !== inkLevel && frontCanvas) {
      const relief = lerp(PRESSED_RELIEF, 1, level / INK_FADE_STEPS);
      viewer.updateMaterial('origami-paper', { normalStrength: FRONT_RELIEF * relief });
      viewer.updateMaterial('origami-paper-back', { normalStrength: BACK_RELIEF * relief });
      inkLevel = level;
      drawFront();
      void uploadCanvas(viewer, frontCanvas, 'origami-paper');
    }

    // The window light on the table belongs to the idle view. Part of it stays while the open
    // sheet is folded over the table, so its lit facets still have something darker behind them;
    // it is gone before the camera has dropped far enough to show the table beyond it.
    const lightStrength =
      Math.round(lerp(1, 0.75, smoothstep(0.0, 0.2, p)) * (1 - smoothstep(0.36, IDLE_LIGHT_FADE_END, p)) * LIGHT_STEPS) /
      LIGHT_STEPS;
    if (idleDaylight && lightStrength !== idleLightStrength) {
      idleLightStrength = lightStrength;
      viewer.setVisible('origami-idle-light', lightStrength > 0);
      if (lightStrength > 0) {
        idleDaylight.setStrength(lightStrength);
        viewer.updateMeshVertices('origami-idle-light', { colors: idleDaylight.colors });
      }
    }

    const turn = Math.round(smoothstep(0.42, 0.58, p) * LIGHT_STEPS) / LIGHT_STEPS;
    if (turn !== sunTurn) {
      sunTurn = turn;
      viewer.setEnvironment(sunAt(turn));
    }

    rig.evaluate(evaluateFoldAngles(p));
    const motionActive = p > 0 && p < 1;
    viewer.updateMeshVertices(
      'origami-paper',
      { positions: rig.frontPositions, normals: rig.frontNormals, colors: rig.frontColors },
      { motionActive },
    );
    viewer.updateMeshVertices(
      'origami-paper-back',
      { positions: rig.backPositions, normals: rig.backNormals, colors: rig.backColors },
      { motionActive },
    );

    const paperScale = evalPaperTransform(p, idleTimeSec, tmpPos, tmpRot);
    const transformPatch = {
      pos: [tmpPos[0], tmpPos[1], tmpPos[2]] as [number, number, number],
      rot: [tmpRot[0], tmpRot[1], tmpRot[2]] as [number, number, number],
      scale: paperScale,
    };
    viewer.updateTransform('origami-paper', transformPatch);
    viewer.updateTransform('origami-paper-back', transformPatch);
    mat4.fromTRS(tmpPos, tmpRot, paperScale, null, tmpMat);

    // The idle card only breathes by millimetres, so its shadow is drawn once and left alone.
    if (p !== lastShadowP || hangSec > 0) {
      updateGroundShadow(tmpMat, viewer);
      lastShadowP = p;
    }

    // SEND disc rides on the card, lifts on hover, and sinks into the paper as the fold begins.
    const btnFade = 1 - smootherstep(0.0, 0.075, p);
    const btnVisible = btnFade > 0.01;
    viewer.setVisible('origami-send-btn', btnVisible);
    if (btnVisible) {
      const hoverScale = 1 + hoverBlend * 0.07;
      const btnLocalY = (SEND_BUTTON_HEIGHT * 0.5 + 0.0012) * btnFade + hoverBlend * 0.011;
      const scaleXZ = btnFade * hoverScale * paperScale;
      viewer.updateTransform('origami-send-btn', {
        // Card coordinates in the rig's frame. The disc keeps the card's heading and stays level:
        // it is gone before the sheet has tipped a degree.
        pos: mat4.transformPoint(tmpMat, [SEND_CARD_Z, btnLocalY, -SEND_CARD_X]),
        rot: [0, tmpRot[1] - RIG_TO_CARD_YAW, 0],
        scale: [scaleXZ, Math.max(0.01, btnFade * paperScale), scaleXZ],
      });
    }

    const moved = Math.hypot(
      tmpPos[0] - selfShadowCenter[0],
      tmpPos[1] - selfShadowCenter[1],
      tmpPos[2] - selfShadowCenter[2],
    );
    if (!(moved < SELF_SHADOW_STEP_M)) {
      selfShadowCenter[0] = tmpPos[0];
      selfShadowCenter[1] = tmpPos[1];
      selfShadowCenter[2] = tmpPos[2];
      viewer.setEnvironment({ shadowBounds: selfShadowBounds(selfShadowCenter) });
    }
    // The sheet's own shadow map only has work to do once something stands up off the card.
    if (p > 0) viewer.invalidateSunShadow();

    const camPose = evalCameraPose(p, viewer);
    if (immediateCam || !viewer.getOrbitEnabled() || p > 0) {
      viewer.setCamera(camPose, { immediate: immediateCam || p > 0 });
    }

    // evalCameraPose always returns the eye as an array.
    updateRibbons(p, tmpMat, camPose.eye as readonly number[], viewer);
  }

  return {
    meta: META,

    async mount(viewer: ViewerHandle): Promise<void> {
      rig = createOrigamiPaperRig();
      flightSpline = catmullRomSpline(FLIGHT_SPLINE_PTS, {
        catmullRomType: 'centripetal',
        arcLengthDivisions: 240,
      });
      flightLength = flightSpline.getLength();
      const perch = FLIGHT_SPLINE_PTS[PERCH_POINT_INDEX]!;
      let best = Infinity;
      for (let i = 0; i <= 400; i++) {
        flightSpline.getPointAt(i / 400, tmpPt);
        const d = Math.hypot(tmpPt[0] - perch[0], tmpPt[1] - perch[1], tmpPt[2] - perch[2]);
        if (d < best) {
          best = d;
          perchU = i / 400;
        }
      }

      const blankCard = createBlankPaperCanvas('origami', 1536, 1152);
      cleanSheetCanvas = document.createElement('canvas');
      cardToSheetCanvas(blankCard, cleanSheetCanvas);
      formSheet = document.createElement('canvas');
      cardToSheetCanvas(blankCard, formSheet);
      frontCanvas = document.createElement('canvas');
      cardToSheetCanvas(blankCard, frontCanvas);
      pressedSheet = createPressedSheetCanvas(frontCanvas.width, frontCanvas.height);
      const backPaper = createPaperBackCanvas();
      inkLevel = INK_FADE_STEPS;

      const paperNormal = createPaperNormalTexture();

      shadowCanvas = document.createElement('canvas');
      shadowCanvas.width = SHADOW_TEX_PX;
      shadowCanvas.height = SHADOW_TEX_PX;
      // Taken now: the engine cannot upload a canvas that has no rendering context yet.
      shadowCtx = shadowCanvas.getContext('2d');
      shadowPts = new Float32Array((rig.frontPositions.length / 3) * 4);
      shadowIndices = rig.frontMesh.indices ?? [];

      // Gallery light. One raking, shadow-casting key from the upper left behind the card does
      // the modelling. The preset's ambient is a cold grey and cannot be tinted, so it is kept
      // low and the fill is built from warm lights instead: two softboxes, a reflector beside
      // the camera, a top light and the table's bounce. Together they hold a face the key does
      // not reach at a light warm grey. Paper the key reaches is lighter than any part of the
      // backdrop, so the sheet needs no drawn edge.
      const scene = createScene({
        preset: 'studio',
        backgroundColor: '#f6f6f1',
        ...sunAt(0),
        sunColor: '#ffffff',
        ambientIntensity: 1.0,
        shadowStrength: 0.85,
        shadowNormalBias: 0.0022,
        shadowBounds: selfShadowBounds(IDLE_PAPER_POS),
        ssaoStrength: 0.6,
        ssaoRadius: 0.05,
        exposure: 1.04,
        bloomStrength: 0.0,
        bloomThreshold: 12.0,
        vignette: 0.0,
        softboxes: [
          { dir: [-0.52, 0.72, -0.44], color: '#fffcf5', intensity: 0.45, width: 0.5 },
          { dir: [0.76, 0.38, 0.52], color: '#fffcf5', intensity: 0.62, width: 0.6 },
        ],
      });

      // Layer 4 is the paper's own: these light nothing else.
      scene.addLight({
        id: 'origami-front-fill',
        type: 'directional',
        dir: [0.3, -0.45, -0.85],
        color: '#fffaf3',
        intensity: 1.6,
        layerMask: 4,
        castShadow: false,
      });
      scene.addLight({
        id: 'origami-top-fill',
        type: 'directional',
        dir: [0, -1, 0],
        color: '#fff6e8',
        intensity: 0.34,
        layerMask: 4,
        castShadow: false,
      });

      // Light returned by the white table onto the underside of the plane.
      scene.addLight({
        id: 'origami-table-bounce',
        type: 'directional',
        dir: [-0.1, 0.7, -0.7],
        color: '#f3f0eb',
        intensity: 2.8,
        layerMask: 1,
        castShadow: false,
      });

      // The backdrop takes no light from the set. Its tone is its own glow, the veil's fall-off
      // and the projected decal shadow, which unlike a shadow map has a penumbra that widens
      // with the paper's height.
      scene.add('origami-desk', createStudioCycloramaMesh(), createCycloramaMaterial(), {
        pos: [0, 0, 0],
        castShadow: false,
        receiveShadow: false,
        layerMask: 3,
        isGround: true,
      });
      scene.add(
        'origami-desk-veil',
        createStudioCycloramaMesh(true),
        createCycloramaVeilMaterial('origami-cyclorama-veil-mat', BACKDROP_VEIL_OPACITY),
        {
          pos: [0, 0, 0],
          castShadow: false,
          receiveShadow: false,
          renderOrder: 1,
        },
      );

      idleDaylight = createIdleDaylight();
      idleLightStrength = 1;
      sunTurn = 0;
      scene.add('origami-idle-light', idleDaylight.mesh, createCycloramaVeilMaterial('origami-idle-light-mat'), {
        pos: [0, 0.0015, 0],
        castShadow: false,
        receiveShadow: false,
        renderOrder: 2,
        dynamic: true,
      });

      scene.add(
        'origami-shadow',
        createQuadMesh(SHADOW_SPAN_M),
        createShadowDecalMaterial('origami-shadow-mat', shadowCanvas),
        { pos: [0, 0.002, 0], castShadow: false, receiveShadow: false, renderOrder: 3, dynamic: true },
      );

      const paperOpts = {
        pos: [IDLE_PAPER_POS[0], IDLE_PAPER_POS[1], IDLE_PAPER_POS[2]] as [number, number, number],
        castShadow: true,
        receiveShadow: true,
        // Layer 4 is the paper's own: the front fill lights nothing else.
        layerMask: 5,
        dynamic: true,
        floatingAllowed: true,
      };
      scene.add('origami-paper', rig.frontMesh, createPaperFrontMaterial(frontCanvas, paperNormal), paperOpts);
      scene.add('origami-paper-back', rig.backMesh, createPaperBackMaterial(backPaper, paperNormal), paperOpts);

      scene.add(
        'origami-send-btn',
        cylinder(SEND_BUTTON_RADIUS, SEND_BUTTON_RADIUS, SEND_BUTTON_HEIGHT, 128, 0.003),
        createSendButtonMaterial(createSendButtonTopTexture(512)),
        { pos: [0, 0, 0], castShadow: true, receiveShadow: true, dynamic: true, floatingAllowed: true },
      );

      ribbons = VEILS.map((shape, i) => {
        const ribbon = createRibbon(`origami-veil-${i}`);
        scene.add(ribbon.id, ribbon.mesh, createRibbonMaterial(`${ribbon.id}-mat`), {
          castShadow: false,
          receiveShadow: false,
          visible: false,
          dynamic: true,
          floatingAllowed: true,
          renderOrder: 4 + i,
        });
        return [ribbon, shape] as const;
      });

      await viewer.setScene(scene, { autoFrame: false });

      mounted = true;
      mode = 'idle';
      progress01 = 0;
      playSec = 0;
      flowSec = 0;
      hangSec = 0;
      hoverBlend = 0;
      typingPulse = 0;
      lastShadowP = -1;
      ribbonsShown = false;
      tailLocalKnown = false;
      selfShadowCenter[0] = IDLE_PAPER_POS[0];
      selfShadowCenter[1] = IDLE_PAPER_POS[1];
      selfShadowCenter[2] = IDLE_PAPER_POS[2];

      viewer.setCamera(evalCameraPose(0, viewer), { immediate: true, saveHome: true });
      applySceneState(0, 0, viewer, true);
      await viewer.whenReady();
    },

    getPaperQuad,

    async applyFormTexture(viewer: ViewerHandle, canvas: HTMLCanvasElement): Promise<void> {
      if (!mounted || !frontCanvas || !formSheet) return;
      cardToSheetCanvas(canvas, formSheet);
      drawFront();
      await uploadCanvas(viewer, frontCanvas, 'origami-paper');
    },

    setSendHover(hovered: boolean): void {
      sendHovered = hovered;
    },

    onUserTyping(): void {
      typingPulse = 1.0;
    },

    startSend(): void {
      mode = 'animating';
      progress01 = 0;
      playSec = 0;
      flowSec = 0;
      hangSec = 0;
    },

    seekSend(p01: number, viewer: ViewerHandle): void {
      progress01 = clamp01(p01);
      mode = progress01 <= 0 ? 'idle' : progress01 >= 1 ? 'dispatched' : 'animating';
      playSec = 0;
      flowSec = 0;
      hangSec = 0;
      applySceneState(progress01, 0, viewer, true);
    },

    reset(viewer: ViewerHandle): void {
      mode = 'idle';
      progress01 = 0;
      playSec = 0;
      flowSec = 0;
      hangSec = 0;
      hoverBlend = 0;
      typingPulse = 0;
      if (mounted) {
        lastShadowP = -1;
        applySceneState(0, 0, viewer, true);
      }
    },

    tick(dt: number, elapsedSec: number, viewer: ViewerHandle): FormPhase {
      const safeDt = Math.max(0, Math.min(dt, 0.1));
      hoverBlend += ((sendHovered ? 1 : 0) - hoverBlend) * Math.min(1, safeDt * 12);
      typingPulse = Math.max(0, typingPulse - safeDt * 4.5);

      if (mode === 'animating') {
        playSec += safeDt;
        progress01 = paceProgress(playSec / META.durationSec);
        if (progress01 > 0.7) flowSec += safeDt;
        applySceneState(progress01, elapsedSec, viewer, false);
        if (playSec >= META.durationSec) {
          mode = 'dispatched';
          return { kind: 'dispatched' };
        }
        return { kind: 'animating', stage: stageForProgress(progress01), progress: progress01 };
      }

      if (mode === 'dispatched') {
        // Still alive after arrival: the plane bobs at its perch and the silk keeps flowing.
        // A frame reached by seeking stays frozen (playSec is zero there).
        if (playSec > 0) {
          flowSec += safeDt;
          hangSec += safeDt;
          applySceneState(1, elapsedSec, viewer, false);
        }
        return { kind: 'dispatched' };
      }

      applySceneState(0, elapsedSec, viewer, false);
      return { kind: 'idle' };
    },

    dispose(): void {
      mounted = false;
      ribbons = [];
      flightSpline = null;
      rig = null;
      idleDaylight = null;
      shadowCanvas = null;
      shadowCtx = null;
      frontCanvas = null;
      formSheet = null;
      cleanSheetCanvas = null;
      pressedSheet = null;
    },
  };
}
