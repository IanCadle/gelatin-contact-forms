import {
  createScene,
  eulerToQuat,
  oceanClipmapGrid,
  quatSlerp,
  sampleOceanState,
  sunDirFromAngles,
  vec3,
} from '@gelatin/engine';
import type { EnvironmentInput, Quat, Vec3, ViewerHandle } from '@gelatin/engine';
import { createParticleSystem } from '@gelatin/engine/fx';
import type { ParticleSystemHandle } from '@gelatin/engine/fx';
import { DEMOS } from '../../core/demos';
import { createBlankPaperCanvas } from '../../core/paper-texture';
import type {
  ContactSceneController,
  FormPhase,
  PaperQuadCorners,
} from '../../core/types';
import { breathe, fitFov, uploadCanvas } from '../../core/viewer-util';
import {
  BOTTLE_BASE_Y,
  BOTTLE_TOP_Y,
  createCorkMesh,
  createGlassBottleMesh,
  createHempTwineMesh,
  createSeabedMesh,
  createUnitQuadMesh,
} from './bottle-geom';
import {
  createCardShadowMaterial,
  createCorkMaterial,
  createHempTwineMaterial,
  createScrollCoreMaterial,
  createSeaGlassMaterial,
  createSeaMistDropletMaterial,
  createSeabedMaterial,
  createStationeryBackMaterial,
  createStationeryMaterial,
  CARD_FACE_IDLE,
  CARD_FACE_ROLLED,
} from './materials';
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  SCROLL_SEAM_AZIMUTH,
  createCardShadowMesh,
  createScrollCoreMesh,
  createScrollMeshController,
} from './scroll-mesh';
import { compileGlass, createGlass } from './glass';
import type { Glass } from './glass';
import { compileSea, createSea } from './sea';
import type { Sea } from './sea';

const SCENE_META = DEMOS.bottle;

// Ocean wind & optical parameters matched to designs/v2-bottle-ocean-concept.jpg
const OCEAN_WIND_SPEED = 4.2;
const WIND_DIR: [number, number] = [0.76, 0.65];

// Golden hour: a low sun ahead and to the left. Sky colours are linear radiance and are not
// scaled by any intensity, so they sit above 1 to stay a bright cream at this exposure.
const ENVIRONMENT: EnvironmentInput = {
  preset: 'coastal',
  sunElevation: 12,
  sunAzimuth: 199,
  sunColor: '#ffdcae',
  sunIntensity: 4.6,
  ambientIntensity: 0.9,
  skyZenith: [0.40, 0.60, 0.86],
  skyHorizon: [1.45, 1.26, 1.0],
  groundColor: '#1b6d7c',
  cloudCoverage: 0,
  // Fog fades to skyHorizon, which gives the haze where sea meets sky.
  fogDensity: 0.0018,
  fogHeightFalloff: 0.04,
  waterLevel: 0,
  windSpeed: OCEAN_WIND_SPEED,
  windDir: WIND_DIR,
  exposure: 0.62,
  bloomStrength: 0.2,
  bloomThreshold: 1.18,
  vignette: 0.04,
  shadowStrength: 0.68,
  // Left at 0 the sun shadow map is fitted to the whole visible sea and the twine's shadow
  // becomes a few metre-wide texels on the water.
  shadowRange: 10,
};
const DROPLET_COUNT = 40;
// The sun the water shows: ahead to the left while the form is open and filled, and ahead to the
// right from the cork close-up on, as in panels 02 and 03. Lower than the lamp that lights the
// objects, so the glitter starts at the top of the frame.
const SEA_SUN_LEFT: Vec3 = sunDirFromAngles(9, 199);
const SEA_SUN_RIGHT: Vec3 = sunDirFromAngles(9, 155);

// Idle camera framing (~24.5° downward look across sunlit turquoise bay)
const IDLE_CAM_EYE: Vec3 = [0.0, 1.56, 2.55];
const IDLE_CAM_TARGET: Vec3 = [0.0, 0.40, 0.0];
const IDLE_CAM_FOV = 38;
/** Narrowest window (width over height) each view is framed for; below it the view widens. */
const IDLE_MIN_ASPECT = 0.72;
const FLIGHT_MIN_ASPECT = 1.3;

// Card idle pose: perpendicular to idle camera ray so DOM inputs sit razor-crisp with zero skew
const IDLE_CAM_FWD = vec3.normalize(vec3.sub(IDLE_CAM_TARGET, IDLE_CAM_EYE));
const IDLE_CAM_RIGHT: Vec3 = [1, 0, 0];
const IDLE_CAM_UP = vec3.normalize(vec3.cross(IDLE_CAM_RIGHT, IDLE_CAM_FWD));
const IDLE_PITCH_RAD = Math.asin(IDLE_CAM_FWD[1]); // negative (~-0.427 rad)

const CARD_DIST = 2.40;
const CARD_IDLE_POS: Vec3 = [
  IDLE_CAM_EYE[0] + IDLE_CAM_FWD[0] * CARD_DIST - IDLE_CAM_UP[0] * 0.050,
  IDLE_CAM_EYE[1] + IDLE_CAM_FWD[1] * CARD_DIST - IDLE_CAM_UP[1] * 0.050,
  IDLE_CAM_EYE[2] + IDLE_CAM_FWD[2] * CARD_DIST - IDLE_CAM_UP[2] * 0.050,
];
const CARD_IDLE_QUAT: Quat = eulerToQuat(IDLE_PITCH_RAD, 0, 0);

interface Shot {
  readonly eye: Vec3;
  readonly target: Vec3;
  readonly fovDeg: number;
}

// Poses are composed for the showcase's 16:9 frame.
const FRAME_ASPECT = 16 / 9;

function shotAxes(shot: Shot): { fwd: Vec3; right: Vec3; up: Vec3 } {
  const fwd = vec3.normalize(vec3.sub(shot.target, shot.eye));
  const right = vec3.normalize(vec3.cross(fwd, [0, 1, 0]));
  return { fwd, right, up: vec3.cross(right, fwd) };
}

/** World point `depth` along the shot's view axis that lands at NDC (x, y). */
function pointInShot(shot: Shot, ndcX: number, ndcY: number, depth: number): Vec3 {
  const { fwd, right, up } = shotAxes(shot);
  const halfH = depth * Math.tan((shot.fovDeg * Math.PI) / 360);
  const sx = ndcX * halfH * FRAME_ASPECT;
  const sy = ndcY * halfH;
  return [
    shot.eye[0] + fwd[0] * depth + right[0] * sx + up[0] * sy,
    shot.eye[1] + fwd[1] * depth + right[1] * sx + up[1] * sy,
    shot.eye[2] + fwd[2] * depth + right[2] * sx + up[2] * sy,
  ];
}

/** World point at height `y` seen at NDC (x, y) in the shot: where something floats. */
function pointAfloatInShot(shot: Shot, ndcX: number, ndcY: number, y: number): Vec3 {
  const p = pointInShot(shot, ndcX, ndcY, 1);
  const t = (y - shot.eye[1]) / (p[1] - shot.eye[1]);
  return lerpVec3(shot.eye, p, t);
}

/** Unit direction from parts along the shot's right, up and toward-the-eye axes. */
function dirInShot(shot: Shot, rightAmt: number, upAmt: number, towardAmt: number): Vec3 {
  const { fwd, right, up } = shotAxes(shot);
  return vec3.normalize([
    right[0] * rightAmt + up[0] * upAmt - fwd[0] * towardAmt,
    right[1] * rightAmt + up[1] * upAmt - fwd[1] * towardAmt,
    right[2] * rightAmt + up[2] * upAmt - fwd[2] * towardAmt,
  ]);
}

/** Rotation that carries local +Y onto the unit vector `dir` by the shortest arc. */
function quatAimY(dir: Readonly<Vec3>): Quat {
  const q: Quat = [dir[2], 0, -dir[0], 1 + dir[1]];
  const len = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / len, q[1] / len, q[2] / len, q[3] / len];
}

function offsetAlong(p: Readonly<Vec3>, dir: Readonly<Vec3>, d: number): Vec3 {
  return [p[0] + dir[0] * d, p[1] + dir[1] * d, p[2] + dir[2] * d];
}

// Idle: the bottle stands in the water lower right, leaning right and toward the eye, its
// base dipped a few centimetres under. The lean toward the eye keeps the near wall in front
// of the card plane where the two overlap, so the card's corner shows through the glass.
const IDLE_SHOT: Shot = { eye: IDLE_CAM_EYE, target: IDLE_CAM_TARGET, fovDeg: IDLE_CAM_FOV };
const BOTTLE_IDLE_AXIS = dirInShot(IDLE_SHOT, 0.33, 0.82, 0.5);
const BOTTLE_IDLE_QUAT: Quat = quatAimY(BOTTLE_IDLE_AXIS);
const BOTTLE_IDLE_POS: Vec3 = offsetAlong(
  pointAfloatInShot(IDLE_SHOT, 0.295, -0.67, 0.05),
  BOTTLE_IDLE_AXIS,
  -BOTTLE_BASE_Y,
);
// The cork lies in the water just right of the bottle, nearly side-on to the eye so that it shows
// its barrel and its broad end together, the broad end lifted clear.
const CORK_IDLE_POS: Vec3 = pointAfloatInShot(IDLE_SHOT, 0.585, -0.62, 0.058);
const CORK_IDLE_QUAT: Quat = quatAimY(dirInShot(IDLE_SHOT, 0.85, 0.4, 0.75));

// Phase 1 (01 · ROLL INTO BOTTLE): the bottle rises from the lower left with its mouth at
// centre frame, tipped toward the eye so the far end of the roll shows its spiral.
const ROLL_CAM_EYE: Vec3 = [0.24, 1.16, 1.88];
const ROLL_CAM_TARGET: Vec3 = [0.46, 0.44, 0.46];
const ROLL_CAM_FOV = 35;
const ROLL_SHOT: Shot = { eye: ROLL_CAM_EYE, target: ROLL_CAM_TARGET, fovDeg: ROLL_CAM_FOV };
const BOTTLE_ROLL_AXIS = dirInShot(ROLL_SHOT, 0.68, 0.6, 0.4);
const BOTTLE_ROLL_QUAT: Quat = quatAimY(BOTTLE_ROLL_AXIS);
const BOTTLE_ROLL_POS: Vec3 = offsetAlong(
  pointInShot(ROLL_SHOT, -0.06, -0.26, 0.92),
  BOTTLE_ROLL_AXIS,
  -BOTTLE_TOP_Y,
);

// Phase 2 (02 · CORK & SEAL): macro on the neck and cork
const BOTTLE_CORK_POS: Vec3 = [0.20, 0.24, 0.54];
const BOTTLE_CORK_QUAT: Quat = quatAimY(vec3.normalize([0.55, 0.8, 0.22]));

// Phase 3 (03 · CAST TO SEA): a low, long-lens view so the floating bottle is large under
// the confirmation text and the horizon sits about 18% from the top.
const CAST_CAM_EYE: Vec3 = [0.5, 0.6, 2.1];
const CAST_CAM_TARGET: Vec3 = [0.5, -0.03, -1.85];
const CAST_CAM_FOV = 28;
// Afloat the bottle lies with its neck up to the right and a little away from the eye, and
// its base sunk, so the waterline cuts across the hull.
const FLOAT_TILT = (27 * Math.PI) / 180;
const FLOAT_YAW = (18 * Math.PI) / 180;
const BOTTLE_FLOAT_BASE_QUAT: Quat = quatAimY([
  Math.cos(FLOAT_TILT) * Math.cos(FLOAT_YAW),
  Math.sin(FLOAT_TILT),
  -Math.cos(FLOAT_TILT) * Math.sin(FLOAT_YAW),
]);

// Timeline, in send progress
const T_ROLL_END = 0.36; // scroll is seated in the bottle
const T_CORK_PRESS = 0.43; // cork hangs over the mouth, about to be pressed in
const T_CORK_END = 0.56; // cork is seated, the throw begins
const T_SPLASH = 0.645; // hull meets the water

// Where things sit along the bottle axis, in metres from the bottle origin
const SCROLL_ABOVE_MOUTH = 0.82;
const SCROLL_SEATED = -0.06;
// Afloat the roll lies along the bottle, toward the neck and below the axis: the base end of
// the hull is under water, and the sea in front of it would hide a roll lying there.
const SCROLL_AFLOAT = 0.03;
const SCROLL_AFLOAT_DROP = 0.03;
const CORK_READY = 0.73;
// Half in, half out: the cork's taper meets the bore at its mid-height.
const CORK_SEATED = BOTTLE_TOP_Y;

// Out of frame to the right while the scroll goes in
const CORK_WAIT_POS: Vec3 = [1.55, 0.16, 0.70];
const CORK_WAIT_QUAT: Quat = quatAimY(vec3.normalize([0.6, 0.76, 0.25]));

// Where the thrown bottle lands, and how high its origin rides above the water once afloat
const SPLASH_XZ: readonly [number, number] = [0.4, 0.32];
const FLOAT_HEIGHT = 0.055;

interface DropletSpec {
  readonly angle: number;
  readonly elev: number;
  readonly speed: number;
  readonly size: number;
  readonly delay: number;
}

function createDropletSpecs(): readonly DropletSpec[] {
  const specs: DropletSpec[] = [];
  for (let i = 0; i < DROPLET_COUNT; i++) {
    const t = i / DROPLET_COUNT;
    const golden = i * 2.399963229728653;
    specs.push({
      angle: golden,
      elev: 0.22 + ((i * 7) % 11) * 0.095,
      speed: 0.22 + ((i * 5) % 9) * 0.048,
      size: 0.55 + ((i * 3) % 7) * 0.16,
      delay: t * 0.18,
    });
  }
  return specs;
}

const DROPLET_SPECS = createDropletSpecs();

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpVec3(a: Readonly<Vec3>, b: Readonly<Vec3>, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function easeOutCubic(t: number): number {
  const x = clamp01(t);
  return 1 - Math.pow(1 - x, 3);
}

function easeInOutCubic(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) * 0.5;
}

function easeOutBack(t: number): number {
  const x = clamp01(t);
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
}

function rotateVec3ByQuat(q: Quat, v: Vec3): Vec3 {
  const [qx, qy, qz, qw] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

function mulQuat(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

function conjQuat(q: Quat): Quat {
  return [-q[0], -q[1], -q[2], q[3]];
}

function slerpQuat(a: Quat, b: Quat, t: number): Quat {
  const out: Quat = [0, 0, 0, 1];
  quatSlerp(a, b, clamp01(t), out);
  return out;
}

function computeCorkMacroCamera(): { eye: Vec3; target: Vec3; fovDeg: number } {
  const axis = rotateVec3ByQuat(BOTTLE_CORK_QUAT, [0, 1, 0]);
  const mouth: Vec3 = [
    BOTTLE_CORK_POS[0] + axis[0] * (BOTTLE_TOP_Y - 0.01),
    BOTTLE_CORK_POS[1] + axis[1] * (BOTTLE_TOP_Y - 0.01),
    BOTTLE_CORK_POS[2] + axis[2] * (BOTTLE_TOP_Y - 0.01),
  ];
  return {
    // High enough that the frame holds only water behind the neck, as in panel 02.
    eye: [mouth[0] - 0.085, mouth[1] + 0.2, mouth[2] + 0.59],
    target: [mouth[0] + 0.005, mouth[1] - 0.01, mouth[2]],
    fovDeg: 32,
  };
}

const CORK_CAM = computeCorkMacroCamera();
/** Strength of the lamp that lights the cork in the close-up. */
const CORK_SUN = 0.8;
/** Its place in the order the lamps are added in, which is how the viewer addresses them. */
const CORK_SUN_LAMP = 2;

/** Turn about `quat`'s own Y axis that brings its +Z side round to face the world point `eye`. */
function yawToward(quat: Quat, from: Readonly<Vec3>, eye: Readonly<Vec3>): number {
  const local = rotateVec3ByQuat(conjQuat(quat), [eye[0] - from[0], eye[1] - from[1], eye[2] - from[2]]);
  return Math.atan2(local[0], local[2]);
}

function yawQuat(angle: number): Quat {
  return [0, Math.sin(angle * 0.5), 0, Math.cos(angle * 0.5)];
}

// How the roll is turned inside the bottle, as a yaw about the bottle's axis. In the roll
// shot the long seam of the sheet faces the eye, below the middle of the roll, and the bow
// sits above it; afloat the bow faces the eye.
const ROLL_FACE_YAW = yawToward(BOTTLE_ROLL_QUAT, BOTTLE_ROLL_POS, ROLL_CAM_EYE);
const FLOAT_FACE_YAW = yawToward(BOTTLE_FLOAT_BASE_QUAT, [0.5, FLOAT_HEIGHT, -0.04], CAST_CAM_EYE);
const SCROLL_YAW_ROLL = ROLL_FACE_YAW + 0.3 - SCROLL_SEAM_AZIMUTH;
const TWINE_YAW_ROLL = ROLL_FACE_YAW - 0.45;
const TWINE_YAW_FLOAT = FLOAT_FACE_YAW + 0.2;

export function createBottleScene(): ContactSceneController {
  const scrollCtrl = createScrollMeshController();

  let phase: FormPhase = { kind: 'idle' };
  let sendProgress = 0;
  let dispatchedElapsed = 0;
  let hovered = false;
  let hoverBlend = 0;
  let typingPulse = 0;
  let lastCurlUploaded = -1;
  let lastShadowOpacity = -1;
  let lastSeekProgress = -1;
  let blankPaperCanvas: HTMLCanvasElement | null = null;
  let sprayParticles: ParticleSystemHandle | null = null;
  let sea: Sea | null = null;
  let glass: Glass | null = null;
  let corkBurstFired = false;
  let splashBurstFired = false;
  let disposed = false;

  const dropletIds = Array.from({ length: DROPLET_COUNT }, (_, i) => `sea-droplet-${i}`);

  function stageLabelFor(p: number): string {
    if (p < T_ROLL_END) return '01 · ROLL INTO BOTTLE';
    if (p < T_CORK_END) return '02 · CORK & SEAL';
    return '03 · CAST TO SEA';
  }

  /**
   * Idle pose of something floating at `base`: rides the swell, sways, and lifts a little
   * when Send is hovered. `liveliness` scales the sway and hover response (the cork is
   * lighter than the bottle); `phase` keeps the two from moving in step.
   */
  function idleFloatPose(
    base: Vec3,
    baseQuat: Quat,
    simTime: number,
    phase: number,
    waveGain: number,
    liveliness: number,
  ): { pos: Vec3; quat: Quat } {
    const wave = sampleOceanState(base[0], base[2], simTime + phase * 0.55, OCEAN_WIND_SPEED, 0);
    const bob = wave.height * waveGain + Math.sin(simTime * 1.45 + phase) * 0.013;
    const hover = hoverBlend * liveliness;
    const sway = eulerToQuat(
      Math.sin(simTime * 1.15 + phase * 0.64) * 0.03 * liveliness,
      Math.cos(simTime * 0.85) * 0.025 * liveliness,
      Math.sin(simTime * 1.35 + 0.5 + phase) * 0.038 * liveliness + hover * 0.08,
    );
    return {
      pos: [base[0] - hover * 0.025, base[1] + bob + hover * 0.036 + typingPulse * 0.008, base[2]],
      quat: mulQuat(baseQuat, sway),
    };
  }

  /** The view the form is filled in from. Set outright: with the orbit camera on, nothing else moves it back. */
  function showIdleCamera(viewer: ViewerHandle, saveHome: boolean): void {
    const fovDeg = fitFov(viewer, IDLE_CAM_FOV, IDLE_MIN_ASPECT);
    viewer.setCamera({ eye: IDLE_CAM_EYE, target: IDLE_CAM_TARGET, fovDeg, near: 0.04, far: 650 }, { immediate: true, saveHome });
  }

  /**
   * Deterministically updates the entire 3D ocean scene (camera, bottle, cork, curled scroll,
   * braided hemp twine, the water around the hull, and the mist beads) for any send progress
   * `p in [0, 1]` and wave clock `simTime`.
   */
  function applySceneState(
    viewer: ViewerHandle,
    p: number,
    simTime: number,
    extraDriftSec = 0,
    isIdle = false,
  ): void {
    const progress = clamp01(p);
    const orbitFree = viewer.getOrbitEnabled();

    // 1. Scroll curl progression (flat in idle -> tight 3.3-turn Archimedean spiral by p = 0.145)
    const curl = isIdle ? 0 : smoothstep(0.0, 0.145, progress);
    if (Math.abs(curl - lastCurlUploaded) > 1e-4) {
      const { frontPositions, frontNormals, backPositions, backNormals, backColors } = scrollCtrl.evaluate(curl);
      viewer.updateMeshVertices(
        'stationery-scroll',
        { positions: frontPositions, normals: frontNormals },
        { motionActive: !isIdle },
      );
      viewer.updateMeshVertices(
        'stationery-scroll-back',
        { positions: backPositions, normals: backNormals, colors: backColors },
        { motionActive: !isIdle },
      );
      viewer.updateMaterial('stationery-scroll', {
        emissiveIntensity: lerp(CARD_FACE_IDLE.emissive, CARD_FACE_ROLLED.emissive, curl),
        color: lerpVec3(CARD_FACE_IDLE.color, CARD_FACE_ROLLED.color, curl),
      });
      lastCurlUploaded = curl;
    }
    // The plates that darken the ends of the roll only fit the finished spiral.
    viewer.setVisible('scroll-core', curl > 0.985);
    // The card's drop shadow goes as soon as the sheet leaves the plane.
    const shadowOpacity = isIdle ? 1 : 1 - smoothstep(0.0, 0.035, progress);
    if (Math.abs(shadowOpacity - lastShadowOpacity) > 1e-3) {
      viewer.setVisible('card-shadow', shadowOpacity > 0.004);
      viewer.updateMaterial('card-shadow', { opacity: shadowOpacity });
      lastShadowOpacity = shadowOpacity;
    }

    // 2. Camera framing across Idle -> Roll -> Cork Macro -> Cast to Sea Horizon
    let camEye: Vec3 = IDLE_CAM_EYE;
    let camTarget: Vec3 = IDLE_CAM_TARGET;
    let camFov = IDLE_CAM_FOV;

    if (isIdle) {
      // Keep idle camera rock-steady so DOM inputs never shimmer against the 3D cotton card
      camEye = IDLE_CAM_EYE;
      camTarget = IDLE_CAM_TARGET;
      camFov = IDLE_CAM_FOV;
    } else if (progress < T_ROLL_END) {
      const k = easeInOutCubic(smoothstep(0.04, 0.21, progress));
      camEye = lerpVec3(IDLE_CAM_EYE, ROLL_CAM_EYE, k);
      camTarget = lerpVec3(IDLE_CAM_TARGET, ROLL_CAM_TARGET, k);
      camFov = lerp(IDLE_CAM_FOV, ROLL_CAM_FOV, k);
    } else if (progress < T_CORK_END) {
      const k = easeInOutCubic(smoothstep(T_ROLL_END, 0.45, progress));
      camEye = lerpVec3(ROLL_CAM_EYE, CORK_CAM.eye, k);
      camTarget = lerpVec3(ROLL_CAM_TARGET, CORK_CAM.target, k);
      camFov = lerp(ROLL_CAM_FOV, CORK_CAM.fovDeg, k);
    } else {
      // One ease only: a second one holds the macro framing while the bottle is already in the air.
      const k = smoothstep(T_CORK_END, 0.72, progress);
      camEye = lerpVec3(CORK_CAM.eye, CAST_CAM_EYE, k);
      camTarget = lerpVec3(CORK_CAM.target, CAST_CAM_TARGET, k);
      camFov = lerp(CORK_CAM.fovDeg, CAST_CAM_FOV, k);
    }

    if (!orbitFree) {
      viewer.setCamera(
        {
          eye: camEye,
          target: camTarget,
          fovDeg: fitFov(viewer, camFov, lerp(IDLE_MIN_ASPECT, FLIGHT_MIN_ASPECT, smoothstep(0, 0.2, progress))),
          near: 0.04,
          far: 650,
        },
        { immediate: true },
      );
    }

    // The cork's lamp hangs almost in the plane of the flat card and would leave a peach spot on it.
    viewer.updateLights(CORK_SUN_LAMP, { intensity: isIdle ? 0 : CORK_SUN * smoothstep(0.03, 0.055, progress) });

    // 3. Bottle position & orientation across all 4 moments
    const idleBottle = idleFloatPose(BOTTLE_IDLE_POS, BOTTLE_IDLE_QUAT, simTime, 0, 0.24, 1.0);
    const idleCork = idleFloatPose(CORK_IDLE_POS, CORK_IDLE_QUAT, simTime, 1.1, 0.08, 1.5);
    // How much of the live idle motion is still carried just after Send, so nothing snaps.
    const idleCarry = 1 - smoothstep(0.0, 0.1, progress);
    // Seconds since the hull met the water; negative before the splash.
    const sinceSplash = (progress - T_SPLASH) * SCENE_META.durationSec + extraDriftSec;
    // Wave coupling fades in after the splash, so the float starts from the thrown pose.
    const afloat = smoothstep(0.0, 0.6, sinceSplash);

    let bottlePos: Vec3;
    let bottleQuat: Quat;
    let waterY = 0;

    if (isIdle) {
      bottlePos = idleBottle.pos;
      bottleQuat = idleBottle.quat;
    } else if (progress < T_ROLL_END) {
      const k = easeInOutCubic(smoothstep(0.0, 0.18, progress));
      bottlePos = lerpVec3(lerpVec3(BOTTLE_IDLE_POS, idleBottle.pos, idleCarry), BOTTLE_ROLL_POS, k);
      bottleQuat = slerpQuat(slerpQuat(BOTTLE_IDLE_QUAT, idleBottle.quat, idleCarry), BOTTLE_ROLL_QUAT, k);
    } else if (progress < T_CORK_END) {
      const k = easeInOutCubic(smoothstep(T_ROLL_END, 0.44, progress));
      const basePos = lerpVec3(BOTTLE_ROLL_POS, BOTTLE_CORK_POS, k);
      bottleQuat = slerpQuat(BOTTLE_ROLL_QUAT, BOTTLE_CORK_QUAT, k);
      // The bottle gives along its axis as the cork bottoms out, then recovers.
      const thumpT = clamp01((progress - 0.475) / 0.085);
      const thump = Math.sin(thumpT * Math.PI * 2.0) * Math.exp(-thumpT * 4.0) * (1 - thumpT) * 0.024;
      const axis = rotateVec3ByQuat(bottleQuat, [0, 1, 0]);
      bottlePos = [
        basePos[0] - axis[0] * thump,
        basePos[1] - axis[1] * thump,
        basePos[2] - axis[2] * thump,
      ];
    } else {
      // The drift path starts where the throw lands, and slows from the throw's momentum.
      const drift = easeOutCubic(clamp01((progress - T_SPLASH) / (1 - T_SPLASH)));
      // Dispatched: creep on toward the horizon, starting from rest.
      const creep = 0.55 * (1 - Math.exp(-extraDriftSec * 0.06));
      const floatX = lerp(SPLASH_XZ[0], 0.5, drift) + creep * 0.25;
      const floatZ = lerp(SPLASH_XZ[1], -0.06, drift) - creep * 0.6;
      const wave = sampleOceanState(floatX, floatZ, simTime, OCEAN_WIND_SPEED, 0);
      waterY = wave.height * 0.32 * afloat;

      if (progress < T_SPLASH) {
        // Thrown: a ballistic arc, slow to leave the hand and fast into the water.
        const u = (progress - T_CORK_END) / (T_SPLASH - T_CORK_END);
        const along = u * u;
        bottlePos = [
          lerp(BOTTLE_CORK_POS[0], SPLASH_XZ[0], along),
          // The lift starts from rest too, and peaks 0.2 up.
          lerp(BOTTLE_CORK_POS[1], FLOAT_HEIGHT, along) + 1.35 * along * (1 - u),
          lerp(BOTTLE_CORK_POS[2], SPLASH_XZ[1], along),
        ];
        bottleQuat = slerpQuat(BOTTLE_CORK_QUAT, BOTTLE_FLOAT_BASE_QUAT, easeInOutCubic(u));
      } else {
        // Plunge under, come back up past the float line, and settle.
        const plunge = -Math.exp(-sinceSplash * 2.0) * Math.sin(sinceSplash * 6.5) * 0.06;
        const bob = Math.sin(simTime * 1.3 + floatX * 1.4) * 0.012 * afloat;
        bottlePos = [floatX, waterY + FLOAT_HEIGHT + plunge + bob, floatZ];

        const pitch = (wave.normal[2] * 0.38 + Math.sin(simTime * 1.05) * 0.04) * afloat;
        const roll = (-wave.normal[0] * 0.34 + Math.cos(simTime * 0.85) * 0.05) * afloat;
        const yaw = Math.sin(simTime * 0.4) * 0.05 * afloat;
        const rock = Math.exp(-sinceSplash * 1.8) * Math.sin(sinceSplash * 5.2) * 0.16;
        bottleQuat = mulQuat(BOTTLE_FLOAT_BASE_QUAT, eulerToQuat(pitch, yaw, roll + rock));
      }
    }

    const bottleAxis = rotateVec3ByQuat(bottleQuat, [0, 1, 0]);
    const bottleRight = rotateVec3ByQuat(bottleQuat, [1, 0, 0]);
    const bottleFwd = rotateVec3ByQuat(bottleQuat, [0, 0, 1]);
    const alongAxis = (d: number): Vec3 => [
      bottlePos[0] + bottleAxis[0] * d,
      bottlePos[1] + bottleAxis[1] * d,
      bottlePos[2] + bottleAxis[2] * d,
    ];

    // 4. Stationery scroll and twine
    let scrollPos: Vec3;
    let scrollQuat: Quat;
    // The bow's place round the roll, as a yaw in the bottle's frame.
    let twineYaw = TWINE_YAW_ROLL;
    // 0 hides the twine; it draws in thin and wide, then cinches to the scroll.
    const twineT = isIdle ? 0 : smoothstep(0.085, 0.155, progress);

    if (isIdle) {
      // Locked flush with getPaperQuad() for sub-pixel DOM overlay registration
      scrollPos = CARD_IDLE_POS;
      scrollQuat = CARD_IDLE_QUAT;
    } else if (progress < 0.18) {
      // Curls in place, then lifts into line above the bottle mouth
      const alignT = easeInOutCubic(smoothstep(0.08, 0.18, progress));
      scrollPos = lerpVec3(CARD_IDLE_POS, alongAxis(SCROLL_ABOVE_MOUTH), alignT);
      scrollQuat = slerpQuat(CARD_IDLE_QUAT, mulQuat(bottleQuat, yawQuat(SCROLL_YAW_ROLL)), alignT);
    } else if (progress < T_ROLL_END) {
      // Slides down the axis through the collar into the belly, with a slight twist.
      // At 0.24 the lower half is in the neck and the bow sits just above the lip.
      const slideT = easeInOutCubic(smoothstep(0.18, 0.355, progress));
      scrollPos = alongAxis(lerp(SCROLL_ABOVE_MOUTH, SCROLL_SEATED, slideT));
      scrollQuat = mulQuat(bottleQuat, yawQuat(SCROLL_YAW_ROLL + 0.32 * slideT));
    } else {
      // Seated on the axis. In the throw it slides toward the neck and settles low in the hull,
      // still lying along the bottle, and turns its bow to the eye.
      const settle = smoothstep(0.58, 0.72, progress);
      const seat = alongAxis(lerp(SCROLL_SEATED, SCROLL_AFLOAT, settle));
      const sideways = Math.sqrt(Math.max(1e-4, 1 - bottleAxis[1] * bottleAxis[1]));
      const down: Vec3 = [
        (bottleAxis[0] * bottleAxis[1]) / sideways,
        -sideways,
        (bottleAxis[2] * bottleAxis[1]) / sideways,
      ];
      scrollPos = offsetAlong(seat, down, SCROLL_AFLOAT_DROP * settle);
      twineYaw = lerp(TWINE_YAW_ROLL, TWINE_YAW_FLOAT, settle);
      scrollQuat = mulQuat(bottleQuat, yawQuat(SCROLL_YAW_ROLL + 0.32 + (twineYaw - TWINE_YAW_ROLL)));
    }

    // 5. Cork
    let corkPos: Vec3;
    let corkQuat: Quat;

    if (isIdle) {
      corkPos = idleCork.pos;
      corkQuat = idleCork.quat;
    } else if (progress < T_ROLL_END) {
      // Drifts out of frame while the scroll goes in
      const k = easeInOutCubic(smoothstep(0.0, 0.18, progress));
      corkPos = lerpVec3(lerpVec3(CORK_IDLE_POS, idleCork.pos, idleCarry), CORK_WAIT_POS, k);
      corkQuat = slerpQuat(slerpQuat(CORK_IDLE_QUAT, idleCork.quat, idleCarry), CORK_WAIT_QUAT, k);
    } else if (progress < T_CORK_PRESS) {
      // Swoops in over an arc to hang in line above the mouth
      const k = easeInOutCubic(smoothstep(T_ROLL_END, T_CORK_PRESS, progress));
      corkPos = lerpVec3(CORK_WAIT_POS, alongAxis(CORK_READY), k);
      corkPos = [corkPos[0], corkPos[1] + Math.sin(k * Math.PI) * 0.14, corkPos[2]];
      corkQuat = slerpQuat(CORK_WAIT_QUAT, bottleQuat, k);
    } else {
      // Pressed home: easeOutBack drives it a few millimetres past the seat and back.
      // At 0.48 the lower half shows through the neck and the crown stands above the lip.
      // It starts from rest, as it hung, and not at the full speed of the push.
      const pressT = smoothstep(T_CORK_PRESS, T_CORK_PRESS + 0.105, progress);
      corkPos = alongAxis(lerp(CORK_READY, CORK_SEATED, Math.min(easeOutBack(pressT), 1.06)));
      corkQuat = bottleQuat;
    }

    // The twine keeps its own turn about the roll, so the bow can face the eye whichever
    // way the seam of the paper lies.
    const twineQuat = slerpQuat(scrollQuat, mulQuat(bottleQuat, yawQuat(twineYaw)), smoothstep(0.08, 0.18, progress));
    const twineRadial = lerp(1.5, 1.0, easeOutCubic(twineT));
    viewer.updateTransforms([
      ...(glass ? [] : [{ id: 'glass-bottle', pos: bottlePos, quat: bottleQuat }]),
      { id: 'bottle-cork', pos: corkPos, quat: corkQuat },
      { id: 'stationery-scroll', pos: scrollPos, quat: scrollQuat },
      { id: 'stationery-scroll-back', pos: scrollPos, quat: scrollQuat },
      { id: 'scroll-core', pos: scrollPos, quat: scrollQuat },
      {
        id: 'hemp-twine',
        pos: scrollPos,
        quat: twineQuat,
        scale: [twineRadial, lerp(0.15, 1.0, twineT), twineRadial],
      },
    ]);
    viewer.setVisible('hemp-twine', twineT > 0.01);

    // 6. What the bottle does to the water: a gentle ring in idle, none while it is being
    // filled in the air, then the splash and the wash of a floating hull.
    const landed = smoothstep(0, 0.12, sinceSplash);
    // The sun changes sides behind the swing to the cork, while its light on the water is down.
    const sunSwap = (progress - 0.4) / 0.045;
    const sun = {
      sunDir: sunSwap < 0 ? SEA_SUN_LEFT : SEA_SUN_RIGHT,
      sunStrength: isIdle ? 1 : smoothstep(0, 1, Math.abs(sunSwap)),
    };
    glass?.update({
      time: simTime,
      pos: bottlePos,
      right: bottleRight,
      axis: bottleAxis,
      fwd: bottleFwd,
      // By 0.09 the sheet is a narrow roll clear of the bottle's outline, and not yet on its way to the mouth.
      holds: !isIdle && progress >= 0.09,
      ...sun,
    });
    // Focus rides on the bottle's mouth. The lens opens for the two close-ups and shuts again for
    // the throw, which leaves only a slight softness toward the horizon.
    const aperture =
      7 * smoothstep(0.08, 0.2, progress) +
      11 * smoothstep(T_ROLL_END, 0.45, progress) -
      14.5 * smoothstep(T_CORK_END, 0.7, progress);
    sea?.update({
      time: simTime,
      ...sun,
      focus: Math.hypot(...vec3.sub(camEye, alongAxis(BOTTLE_TOP_Y))),
      aperture: isIdle ? 0 : aperture,
      hullPos: bottlePos,
      hullAxis: bottleAxis,
      corkPos,
      corkAxis: rotateVec3ByQuat(corkQuat, [0, 1, 0]),
      rings: 0.8 * idleCarry + landed * (0.7 + 0.6 * Math.exp(-sinceSplash * 2)),
      foam: 0.25 * idleCarry + landed * (0.7 + 0.3 * Math.exp(-sinceSplash * 1.2)),
      splashXZ: SPLASH_XZ,
      splashAge: sinceSplash,
      cast: smoothstep(0.7, 0.84, progress),
    });

    // 7. Mist beads: a halo off the lip as the cork seats. The sea passes draw their own splash.
    const corkMistT = (progress - 0.455) / 0.115;
    const sprayT = sinceSplash / 0.75;
    const inCorkMist = !isIdle && corkMistT > 0 && corkMistT < 1;
    const inSplashSpray = !sea && !isIdle && sprayT > 0 && sprayT < 1;
    // The quads lie in XZ facing +Y; this turns +Y toward the camera.
    const toCam = vec3.normalize(vec3.sub(camEye, camTarget));
    const faceCam = quatAimY(toCam);

    for (let i = 0; i < DROPLET_COUNT; i++) {
      const spec = DROPLET_SPECS[i]!;
      const id = dropletIds[i]!;
      let pos: Vec3 | null = null;
      let size = 0;
      if (inCorkMist) {
        const t = clamp01((corkMistT - spec.delay) / (1 - spec.delay));
        const radial = 0.075 + easeOutCubic(t) * spec.speed * 0.3;
        const axial = 0.005 + t * spec.elev * 0.12 - t * t * 0.06;
        const c = Math.cos(spec.angle) * radial;
        const s = Math.sin(spec.angle) * radial;
        const rim = alongAxis(BOTTLE_TOP_Y + 0.012 + axial);
        pos = [
          rim[0] + bottleRight[0] * c + bottleFwd[0] * s,
          rim[1] + bottleRight[1] * c + bottleFwd[1] * s,
          rim[2] + bottleRight[2] * c + bottleFwd[2] * s,
        ];
        size = 0.0042 * spec.size * Math.sin(t * Math.PI);
      } else if (inSplashSpray) {
        const t = clamp01((sprayT - spec.delay * 0.7) / (1 - spec.delay * 0.7));
        const radial = 0.16 + easeOutCubic(t) * spec.speed * 0.95;
        const arc = t * (0.3 + spec.elev * 0.4) - t * t * 0.62;
        pos = [
          bottlePos[0] + Math.cos(spec.angle) * radial,
          waterY + Math.max(0.01, arc),
          bottlePos[2] + Math.sin(spec.angle) * radial,
        ];
        size = 0.011 * spec.size * Math.sin(t * Math.PI);
      }
      const show = pos !== null && size > 0.0004;
      viewer.setVisible(id, show);
      if (show && pos) viewer.updateTransform(id, { pos, quat: faceCam, scale: size });
    }

    // Keep GPU compute particle emitter origin tracking active action point
    if (sprayParticles?.supported) {
      if (progress >= T_ROLL_END && progress < T_CORK_END) {
        sprayParticles.setOrigin(alongAxis(BOTTLE_TOP_Y + 0.01));
      } else {
        sprayParticles.setOrigin([bottlePos[0], waterY + 0.04, bottlePos[2]]);
      }
    }
  }

  return {
    meta: SCENE_META,

    async mount(viewer: ViewerHandle): Promise<void> {
      disposed = false;
      phase = { kind: 'idle' };
      sendProgress = 0;
      dispatchedElapsed = 0;
      hovered = false;
      hoverBlend = 0;
      typingPulse = 0;
      lastCurlUploaded = -1;
      lastShadowOpacity = -1;
      corkBurstFired = false;
      splashBurstFired = false;

      blankPaperCanvas = createBlankPaperCanvas('ocean', 1536, 1152);

      const scene = createScene(ENVIRONMENT);
      await breathe();
      const bottleMesh = createGlassBottleMesh();
      await breathe();

      // Warm bounce fill, placed off-axis so it leaves no specular spot on the matte card.
      scene.addLight({
        id: 'foreground-warm-fill',
        type: 'point',
        pos: [-1.85, 2.25, 2.05],
        color: '#fff7e6',
        intensity: 8.5,
        range: 8.0,
        radius: 1.4,
        castShadow: false,
      });
      // The sun is ahead of the camera, so cork, twine and paper show their shaded sides.
      // A soft lamp from over the viewer's right shoulder stands in for sky and sea bounce.
      scene.addLight({
        id: 'object-fill',
        type: 'point',
        pos: [1.7, 1.5, 2.6],
        color: '#fff1dc',
        intensity: 3,
        range: 5.5,
        radius: 1.2,
        castShadow: false,
      });
      // The low sun as the cork catches it in the close-up: from the left and a little toward the
      // eye. The sun itself is nearly behind it. `applySceneState` keeps this lamp off in idle.
      scene.addLight({
        id: 'cork-sun',
        type: 'point',
        pos: [CORK_CAM.target[0] - 0.55, CORK_CAM.target[1] + 0.35, CORK_CAM.target[2] + 0.25],
        color: '#ffd9a0',
        intensity: CORK_SUN,
        range: 1.6,
        radius: 0.3,
        castShadow: false,
      });
      // 1. Seabed and water for backends without the sea passes in `sea.ts`, which replace both
      scene.add('seabed-sand', createSeabedMesh(), createSeabedMaterial(), {
        isGround: true,
        castShadow: false,
        receiveShadow: true,
      });

      scene.add(
        'ocean-surface',
        // Default spoke and ring counts: the water shader filters displacement for that density,
        // and a coarser grid shows as facets on the wavelets.
        oceanClipmapGrid({ innerRadius: 3.0, maxRadius: 450, innerRings: 28 }),
        {
          id: 'ocean-water',
          color: '#0e7482',
          roughness: 0.04,
          layer: 'water',
          ior: 1.333,
        },
        {
          castShadow: false,
          receiveShadow: true,
        },
      );

      // 3. The bottle as a mesh, for backends without the glass pass in `glass.ts`
      if (viewer.backend !== 'webgpu') {
        scene.add('glass-bottle', bottleMesh, createSeaGlassMaterial(), {
          pos: BOTTLE_IDLE_POS,
          quat: BOTTLE_IDLE_QUAT,
          castShadow: false,
          receiveShadow: false,
          floatingAllowed: true,
          dynamic: true,
          renderOrder: 10,
        });
      }

      // 4. Natural porous tapered cork
      scene.add('bottle-cork', createCorkMesh(), await createCorkMaterial(), {
        pos: CORK_IDLE_POS,
        quat: CORK_IDLE_QUAT,
        castShadow: true,
        receiveShadow: true,
        floatingAllowed: true,
        dynamic: true,
      });

      await breathe();
      // 5. Deformable ivory cotton stationery sheet -> Archimedean spiral scroll (front + archival ivory back)
      scene.add('stationery-scroll', scrollCtrl.frontMesh, createStationeryMaterial(blankPaperCanvas), {
        pos: CARD_IDLE_POS,
        quat: CARD_IDLE_QUAT,
        castShadow: false,
        receiveShadow: false,
        floatingAllowed: true,
        dynamic: true,
      });
      scene.add('stationery-scroll-back', scrollCtrl.backMesh, createStationeryBackMaterial(), {
        pos: CARD_IDLE_POS,
        quat: CARD_IDLE_QUAT,
        castShadow: false,
        receiveShadow: false,
        floatingAllowed: true,
        dynamic: true,
      });

      scene.add('scroll-core', createScrollCoreMesh(), createScrollCoreMaterial(), {
        pos: CARD_IDLE_POS,
        quat: CARD_IDLE_QUAT,
        visible: false,
        castShadow: false,
        receiveShadow: false,
        floatingAllowed: true,
        allowOverlap: true,
        dynamic: true,
      });
      scene.add('card-shadow', createCardShadowMesh(), createCardShadowMaterial(), {
        pos: CARD_IDLE_POS,
        quat: CARD_IDLE_QUAT,
        castShadow: false,
        receiveShadow: false,
        floatingAllowed: true,
        allowOverlap: true,
        renderOrder: 5,
      });

      await breathe();
      // 6. Jute twine and bow (cinches round the roll's waist as it forms)
      scene.add('hemp-twine', createHempTwineMesh(), createHempTwineMaterial(), {
        pos: CARD_IDLE_POS,
        quat: CARD_IDLE_QUAT,
        visible: false,
        castShadow: true,
        receiveShadow: true,
        floatingAllowed: true,
        dynamic: true,
      });

      // 8. Mist beads for the cork, and for the splash where the sea passes cannot run
      const quadMesh = createUnitQuadMesh();
      const dropletMat = createSeaMistDropletMaterial();
      for (let i = 0; i < DROPLET_COUNT; i++) {
        const id = dropletIds[i]!;
        scene.add(id, quadMesh, dropletMat, {
          pos: [0, -5, 0],
          visible: false,
          castShadow: false,
          receiveShadow: false,
          floatingAllowed: true,
          dynamic: true,
          renderOrder: 30,
        });
      }

      await breathe();
      await viewer.setScene(scene, { autoFrame: false });
      await Promise.all([compileGlass(viewer), compileSea(viewer)]);
      if (disposed) return;
      // Before the sea, whose splash has to land in front of it
      glass = createGlass(viewer);
      await breathe();

      // The iFFT waves, and the passes that shade them. Neither exists on WebGL 2.
      try {
        await viewer.setOceanIfft({
          size: 256,
          cascadeLengths: [61, 17, 4.6],
          windSpeed: 1.2,
          windDir: WIND_DIR,
          fetch: 3000,
          swellScale: 0,
          waveScale: 1.5,
          // Fades out waves under about 15 cm. With all of them the far water breaks into pale
          // threads; the default cut, at 30 cm, turns it to silk.
          capillaryFade: 0.042,
          choppiness: 0.9,
          waterLevel: 0,
          causticStrength: 0,
        });
        sea = createSea(viewer, bottleMesh);
      } catch {
        // Without the iFFT waves the engine's own water and seabed stay visible.
      }
      if (disposed) return;
      if (sea) {
        viewer.setVisible('ocean-surface', false);
        viewer.setVisible('seabed-sand', false);
      }

      // GPU spray particles: paused and invisible in idle and while seeking,
      // so no stray sparkles sit on calm water before the cork pop and the splash.
      try {
        sprayParticles = createParticleSystem(viewer, {
          id: 'bottle-sea-spray',
          preset: 'sparks',
          count: 512,
          seed: 2026,
          blend: 'additive',
          origin: [BOTTLE_IDLE_POS[0], BOTTLE_IDLE_POS[1] + 0.5, BOTTLE_IDLE_POS[2]],
          spread: [0.05, 0.03, 0.05],
          gravity: [0, -2.6, 0],
          curlStrength: 0.3,
          speedMin: 0.22,
          speedMax: 1.05,
          drag: 1.8,
          colorStart: '#fffdf2',
          colorEnd: '#a8f2ff',
          size: 0.006,
          lifeMin: 0.18,
          lifeMax: 0.52,
          hdrGain: 1.5,
          opacity: 0.0,
          depthFade: true,
        });
        if (sprayParticles?.supported) {
          sprayParticles.pause();
        }
      } catch {
        sprayParticles = null;
      }

      // Snap initial idle camera & transforms
      showIdleCamera(viewer, true);
      applySceneState(viewer, 0, 0, 0, true);
      await viewer.whenReady();
    },

    getPaperQuad(): PaperQuadCorners {
      const halfW = CARD_WIDTH * 0.5;
      const halfH = CARD_HEIGHT * 0.5;
      const [cx, cy, cz] = CARD_IDLE_POS;
      const [rx, ry, rz] = IDLE_CAM_RIGHT;
      const [ux, uy, uz] = IDLE_CAM_UP;

      const corner = (sx: number, sy: number): readonly [number, number, number] => [
        cx + rx * sx + ux * sy,
        cy + ry * sx + uy * sy,
        cz + rz * sx + uz * sy,
      ];

      // Centre of the Send button: y = 0.83 of the card height (`0.5 - 0.83 = -0.33`)
      const sendOffsetY = -0.33 * CARD_HEIGHT;
      return {
        topLeft: corner(-halfW, halfH),
        topRight: corner(halfW, halfH),
        bottomLeft: corner(-halfW, -halfH),
        bottomRight: corner(halfW, -halfH),
        sendCenter: corner(0, sendOffsetY),
        sendRadius: CARD_WIDTH * 0.165,
      };
    },

    async applyFormTexture(viewer: ViewerHandle, canvas: HTMLCanvasElement): Promise<void> {
      if (disposed || !blankPaperCanvas) return;
      // Drawn into the canvas the card already wears, so only that layer is uploaded again. A new
      // canvas makes the engine rebuild its whole texture stack: long frames at every Send.
      const ctx = blankPaperCanvas.getContext('2d')!;
      ctx.globalCompositeOperation = 'copy';
      ctx.drawImage(canvas, 0, 0, blankPaperCanvas.width, blankPaperCanvas.height);
      await uploadCanvas(viewer, blankPaperCanvas, 'stationery-scroll');
    },

    setSendHover(isHovered: boolean): void {
      hovered = isHovered;
    },

    onUserTyping(): void {
      typingPulse = 1.0;
    },

    startSend(): void {
      if (phase.kind !== 'idle') return;
      sendProgress = 0;
      dispatchedElapsed = 0;
      corkBurstFired = false;
      splashBurstFired = false;
      phase = { kind: 'animating', stage: stageLabelFor(0), progress: 0 };
    },

    seekSend(progress01: number, viewer: ViewerHandle): void {
      if (disposed) return;
      const p = clamp01(progress01);
      const changed = Math.abs(p - lastSeekProgress) > 1e-5;
      lastSeekProgress = p;
      sendProgress = p;
      dispatchedElapsed = 0;

      if (sprayParticles?.supported) {
        sprayParticles.updateOptions({ opacity: 0.0 });
        sprayParticles.pause();
      }
      if (p <= 0) {
        phase = { kind: 'idle' };
        corkBurstFired = false;
        splashBurstFired = false;
        applySceneState(viewer, 0, 1.2, 0, true);
      } else if (p >= 1) {
        phase = { kind: 'dispatched' };
        applySceneState(viewer, 1, 5.4, 0, false);
      } else {
        phase = { kind: 'animating', stage: stageLabelFor(p), progress: p };
        // Deterministic wave clock locked cleanly to progress01 for reproducible captures
        applySceneState(viewer, p, 1.2 + p * SCENE_META.durationSec, 0, false);
      }
      if (changed && viewer.backend === 'webgpu') {
        viewer.resetTAA();
      }
    },

    reset(viewer: ViewerHandle): void {
      if (disposed) return;
      phase = { kind: 'idle' };
      sendProgress = 0;
      lastSeekProgress = -1;
      dispatchedElapsed = 0;
      hovered = false;
      hoverBlend = 0;
      typingPulse = 0;
      corkBurstFired = false;
      splashBurstFired = false;

      if (sprayParticles?.supported) {
        sprayParticles.updateOptions({ opacity: 0.0 });
        sprayParticles.pause();
      }
      viewer.updateMaterial('stationery-scroll', {
        emissiveIntensity: CARD_FACE_IDLE.emissive,
        color: [...CARD_FACE_IDLE.color],
      });

      showIdleCamera(viewer, false);
      applySceneState(viewer, 0, 0, 0, true);
      if (viewer.backend === 'webgpu') {
        viewer.resetTAA();
      }
    },

    tick(dt: number, elapsedSec: number, viewer: ViewerHandle): FormPhase {
      if (disposed) return phase;
      const safeDt = Math.max(0, Math.min(0.05, Number.isFinite(dt) ? dt : 0.016));

      hoverBlend += ((hovered ? 1 : 0) - hoverBlend) * Math.min(1, safeDt * 8.5);
      typingPulse = Math.max(0, typingPulse - safeDt * 4.2);

      if (phase.kind === 'idle') {
        applySceneState(viewer, 0, elapsedSec, 0, true);
        return phase;
      }

      if (phase.kind === 'animating') {
        sendProgress = clamp01(sendProgress + safeDt / SCENE_META.durationSec);

        // Live GPU particle bursts ONLY during cork-seal & splashdown windows (zero stray idle dots)
        if (!corkBurstFired && sendProgress >= 0.45) {
          corkBurstFired = true;
          if (sprayParticles?.supported) {
            sprayParticles.updateOptions({ opacity: 0.68 });
            sprayParticles.resume();
            sprayParticles.burst(0.7);
          }
        }
        if (!splashBurstFired && sendProgress >= 0.635) {
          splashBurstFired = true;
          if (sprayParticles?.supported) {
            sprayParticles.updateOptions({ opacity: 0.8 });
            sprayParticles.resume();
            sprayParticles.burst(1.25);
          }
        }
        if (sprayParticles?.supported) {
          const inWindow =
            (sendProgress >= 0.45 && sendProgress <= 0.56) ||
            (sendProgress >= 0.635 && sendProgress <= 0.82);
          if (!inWindow) {
            sprayParticles.updateOptions({ opacity: 0.0 });
            sprayParticles.pause();
          }
        }

        if (sendProgress >= 1) {
          phase = { kind: 'dispatched' };
          dispatchedElapsed = 0;
          applySceneState(viewer, 1, elapsedSec, 0, false);
        } else {
          phase = { kind: 'animating', stage: stageLabelFor(sendProgress), progress: sendProgress };
          applySceneState(viewer, sendProgress, elapsedSec, 0, false);
        }
        return phase;
      }

      // Dispatched: gentle buoyant bobbing & calm drift toward the sunlit horizon
      dispatchedElapsed += safeDt;
      applySceneState(viewer, 1, elapsedSec, dispatchedElapsed, false);
      return phase;
    },

    dispose(): void {
      disposed = true;
      try {
        sprayParticles?.dispose();
      } catch {
        // Ignore teardown errors on already-lost GPU contexts
      }
      sprayParticles = null;
      sea = null;
      glass = null;
      blankPaperCanvas = null;
    },
  };
}
