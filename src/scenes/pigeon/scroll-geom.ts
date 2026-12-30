import { geom, mat4, type MeshData, type Vec3 } from '@gelatin/engine';
import { breathe } from '../../core/viewer-util';

// The idle form is the hero mockup's: a sheet a little wider than it is long between two fat rollers.
export const SCROLL_SHEET_WIDTH = 1.16;
export const SCROLL_SHEET_HEIGHT = 1.06;
export const SCROLL_BOLSTER_RADIUS = 0.07;
export const SCROLL_ROLLED_RADIUS = 0.095;
/**
 * Length of the paper on the finished roll. The storyboard's roll is short and fat (about five
 * diameters from end to end), which no winding of the idle sheet gives, so the scene draws the
 * sheet and its roller in to this length while they roll up.
 */
export const SCROLL_ROLLED_LENGTH = 0.86;
export const SCROLL_PAPER_Y = 0.005;
export const SCROLL_WAX_Z_IDLE = 0.329;
export const SCROLL_WAX_RADIUS = 0.108;
export const SCROLL_COLS = 48;
export const SCROLL_ROWS = 128;

export interface DeformableParchment {
  frontMesh: MeshData;
  backMesh: MeshData;
  frontPositions: Float32Array;
  frontNormals: Float32Array;
  backPositions: Float32Array;
  backNormals: Float32Array;
  deckleLeft: Float32Array;
  deckleRight: Float32Array;
  cols: number;
  rows: number;
}

export interface ScrollGeometrySet {
  parchment: DeformableParchment;
  bolsterBody: MeshData;
  bolsterEndCapLeft: MeshData;
  bolsterEndCapRight: MeshData;
  walnutCollarLeft: MeshData;
  walnutCollarRight: MeshData;
  brassFinialLeft: MeshData;
  brassFinialRight: MeshData;
  waxBody: BendableMesh;
  waxSendText: BendableMesh;
  /** Unit square on the ground, facing up, for the seal's soft shadow on the sheet. */
  sealShadow: MeshData;
  ribbonBand: MeshData;
  ribbonTailLeft: MeshData;
  ribbonTailRight: MeshData;
  room: RoomGeometry;
}

/** Static set dressing, all in world space. */
export interface RoomGeometry {
  deskTop: MeshData;
  deskFrame: MeshData;
  floor: MeshData;
  backWall: MeshData;
  rightWall: MeshData;
}

/** A wax seal part that can be wrapped around the rolled scroll (see `bendSealPart`). */
export interface BendableMesh {
  mesh: MeshData;
  flatPositions: Float32Array;
  flatNormals: Float32Array;
  positions: Float32Array;
  normals: Float32Array;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/**
 * Deterministic organic hand-torn deckle edge contour along V in [0, 1].
 * Tapers cleanly to 0 at v=0 and v=1 so it meets the bolster rolls smoothly.
 */
function evalDeckleOffset(v: number, seedPhase: number): number {
  const endFade = smoothstep(0.0, 0.07, v) * smoothstep(0.0, 0.07, 1 - v);
  const w1 = Math.sin(v * 11.4 + seedPhase) * 0.0052;
  const w2 = Math.sin(v * 27.8 + seedPhase * 2.3) * 0.0030;
  // Only the slow waviness lives in the mesh; the torn fibre edge is cut by the paper's alpha.
  return (w1 + w2) * endFade;
}

/**
 * Build the dual-faced deformable cotton parchment sheet (front inked face + clean parchment back face).
 * Using two offset single-sided sheets prevents mirrored form ink from bleeding onto the outside
 * when the scroll rolls up cleanly in Phase 1 (02 · ROLL & SEAL).
 */
function buildDeformableParchment(): DeformableParchment {
  const cols = SCROLL_COLS;
  const rows = SCROLL_ROWS;
  const vertCount = (cols + 1) * (rows + 1);
  const quadCount = cols * rows;

  const frontPositions = new Float32Array(vertCount * 3);
  const frontNormals = new Float32Array(vertCount * 3);
  const backPositions = new Float32Array(vertCount * 3);
  const backNormals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const frontColors = new Float32Array(vertCount * 3);
  const backColors = new Float32Array(vertCount * 3);
  const attributes = new Float32Array(vertCount * 4);
  const frontIndices = new Uint32Array(quadCount * 6);
  const backIndices = new Uint32Array(quadCount * 6);
  const deckleLeft = new Float32Array(rows + 1);
  const deckleRight = new Float32Array(rows + 1);

  for (let r = 0; r <= rows; r++) {
    const v = r / rows;
    deckleLeft[r] = evalDeckleOffset(v, 0.73);
    deckleRight[r] = evalDeckleOffset(v, 4.19);

    for (let c = 0; c <= cols; c++) {
      const u = c / cols;
      const idx = r * (cols + 1) + c;
      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = v;

      // Subtle warm edge patina + natural cavity shading
      const edgeU = Math.min(u, 1 - u);
      const edgeV = Math.min(v, 1 - v);
      const edgeTint = smoothstep(0, 0.08, edgeU);
      const rollShade = smoothstep(0, 0.06, edgeV);

      frontColors[idx * 3] = 0.96 + 0.04 * edgeTint * rollShade;
      frontColors[idx * 3 + 1] = 0.94 + 0.06 * edgeTint * rollShade;
      frontColors[idx * 3 + 2] = 0.91 + 0.09 * edgeTint * rollShade;

      backColors[idx * 3] = 0.95 + 0.05 * edgeTint;
      backColors[idx * 3 + 1] = 0.93 + 0.07 * edgeTint;
      backColors[idx * 3 + 2] = 0.90 + 0.10 * edgeTint;

      attributes[idx * 4] = 0.05;
      attributes[idx * 4 + 1] = 0.85 + 0.15 * rollShade;
      attributes[idx * 4 + 2] = 0;
      attributes[idx * 4 + 3] = 0.04;
    }
  }

  let io = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = r * (cols + 1) + c;
      const b = a + 1;
      const d = a + (cols + 1);
      const e = d + 1;
      // Front face (+Y outward CCW when +X is right and +Z is down/towards viewer): (a, d, b) and (b, d, e)
      frontIndices[io] = a;
      frontIndices[io + 1] = d;
      frontIndices[io + 2] = b;
      frontIndices[io + 3] = b;
      frontIndices[io + 4] = d;
      frontIndices[io + 5] = e;

      // Back face (-Y outward CCW, reversed winding)
      backIndices[io] = a;
      backIndices[io + 1] = b;
      backIndices[io + 2] = d;
      backIndices[io + 3] = b;
      backIndices[io + 4] = e;
      backIndices[io + 5] = d;
      io += 6;
    }
  }

  const parchment: DeformableParchment = {
    frontMesh: null as unknown as MeshData,
    backMesh: null as unknown as MeshData,
    frontPositions,
    frontNormals,
    backPositions,
    backNormals,
    deckleLeft,
    deckleRight,
    cols,
    rows,
  };

  // Evaluate initial flat idle pose so bounds and normals are valid at construction
  evaluateParchmentRoll(parchment, 0);

  parchment.frontMesh = geom.raw({
    positions: frontPositions,
    normals: frontNormals,
    uvs,
    colors: frontColors,
    attributes,
    indices: frontIndices,
    computeDerivatives: false,
  });

  parchment.backMesh = geom.raw({
    positions: backPositions,
    normals: backNormals,
    uvs: new Float32Array(uvs),
    colors: backColors,
    attributes: new Float32Array(attributes),
    indices: backIndices,
    computeDerivatives: false,
  });

  return parchment;
}

/** Radial gap between successive turns of the rolled sheet. */
const ROLL_PITCH = 0.004;
/** How far the finished roll turns past the desk tangent, which puts its free edge on the upper front. */
const ROLL_LIP_SPIN = 2.18;
const ROLL_HOVER = 0.026;
/** Angle of the free edge, and of the seal that holds it, from straight up towards the front. */
export const SCROLL_SEAL_ANGLE = Math.PI - ROLL_LIP_SPIN;

/**
 * Outer surface radius of the finished roll at `turn` radians of winding behind the free edge:
 * the last half turn of paper, then the bolster the rest is wound on.
 */
function rolledSurfaceRadius(turn: number): number {
  return Math.max(SCROLL_ROLLED_RADIUS * 0.97, SCROLL_ROLLED_RADIUS - (ROLL_PITCH * turn) / (Math.PI * 2));
}

export interface ParchmentRollState {
  /** World-local Z center of the main rolling bolster cylinder. */
  mainBolsterZ: number;
  /** World-local Y center of the main rolling bolster cylinder. */
  mainBolsterY: number;
  /** Current outer radius of the main rolling bolster cylinder. */
  mainBolsterRadius: number;
  /** Spin angle (radians) of the main rolling bolster around X. */
  mainBolsterSpin: number;
  /** World-local Z center of the secondary (bottom) bolster as it converges. */
  bottomBolsterZ: number;
  /** World-local Y center of the secondary (bottom) bolster. */
  bottomBolsterY: number;
  /** Visibility/scale factor of the secondary bolster (1 at idle, 0 once merged into single roll). */
  bottomBolsterScale: number;
}

/**
 * Deterministically compute the exact vertex positions and analytic unit normals of the
 * cotton parchment sheet at any roll progress `roll01 in [0, 1]`.
 *
 * At `roll01 = 0`: flat on the desk (`y = SCROLL_PAPER_Y`, `z in [-H/2, +H/2]`).
 * As `roll01 -> 1`: rolls smoothly from top (`v=0`) into a 1.8-turn Archimedean spiral
 * centred at `(0, SCROLL_PAPER_Y + SCROLL_ROLLED_RADIUS + ROLL_HOVER, 0)` with an exposed outer
 * curled paper lip facing upper-front, as in `02 · ROLL & SEAL`.
 */
export function evaluateParchmentRoll(parchment: DeformableParchment, roll01: number): ParchmentRollState {
  const roll = clamp01(roll01);
  const { cols, rows, frontPositions, frontNormals, backPositions, backNormals, deckleLeft, deckleRight } = parchment;

  const halfW = SCROLL_SHEET_WIDTH * 0.5;
  const L = SCROLL_SHEET_HEIGHT;
  const paperThick = 0.0014;

  // Radius grows softly from base bolster radius to final rolled scroll outer radius
  const outerR = SCROLL_BOLSTER_RADIUS + (SCROLL_ROLLED_RADIUS - SCROLL_BOLSTER_RADIUS) * roll;
  const pitchPerTurn = ROLL_PITCH;
  const avgR = outerR - pitchPerTurn * 0.85;

  // Arc length wound around the main roll cylinder from the top edge (v = 0)
  const arcRoll = roll * L;
  // Raw cylinder contact Z before centering shift: starts at -L/2 (top edge), advances toward +L/2
  const rawRollZ = -L * 0.5 + arcRoll;
  // Shift the whole sheet back smoothly so the finished rolled cylinder sits centred at local Z = 0.
  const centerShiftZ = -rawRollZ * smoothstep(0.0, 1.0, roll);
  const mainBolsterZ = rawRollZ + centerShiftZ;
  // The finished roll lifts off the desk a little, so it reads as an object and throws an offset shadow.
  const hover = smoothstep(0.94, 1.0, roll) * ROLL_HOVER;
  const mainBolsterY = SCROLL_PAPER_Y + outerR + hover;

  // Extra final rotation once fully wound so the trailing curled lip sits cleanly along the upper-front ridge
  const extraSpin = smoothstep(0.72, 1.0, roll) * ROLL_LIP_SPIN;
  const cosSpin = Math.cos(extraSpin);
  const sinSpin = Math.sin(extraSpin);

  // Subtle flat-sheet tension undulation (fades smoothly to 0 as sheet rolls)
  const flatWaveAmp = (1 - smoothstep(0.0, 0.25, roll)) * 0.0012;

  for (let r = 0; r <= rows; r++) {
    const v = r / rows;
    const arc = v * L;

    let yBase: number;
    let zBase: number;
    let ny: number;
    let nz: number;
    // Wound rows only: unit vector out of the roll, and how far this row is into the lifted free end.
    let outY = 0;
    let outZ = 0;
    let lipRow = 0;

    if (arc >= arcRoll) {
      // Unrolled flat portion lying smoothly on the desk
      const flatDist = arc - arcRoll;
      zBase = mainBolsterZ + flatDist;
      yBase = SCROLL_PAPER_Y + hover * clamp01(1 - flatDist / 0.1);
      ny = 1;
      nz = 0;

      // Subtle gentle upward lip right where idle flat sheet tucks under top/bottom bolsters
      const idleOnly = 1 - smoothstep(0.0, 0.12, roll);
      if (idleOnly > 0.001) {
        const topLip = Math.pow(clamp01(1 - v / 0.045), 2) * 0.007 * idleOnly;
        const botLip = Math.pow(clamp01((v - 0.955) / 0.045), 2) * 0.007 * idleOnly;
        yBase += topLip + botLip;
        if (topLip > 0.0001) {
          nz = 0.26 * idleOnly;
          ny = Math.sqrt(1 - nz * nz);
        } else if (botLip > 0.0001) {
          nz = -0.26 * idleOnly;
          ny = Math.sqrt(1 - nz * nz);
        }
      }
    } else {
      // Wound cleanly into an inward-spiraling Archimedean cylinder
      const d = arcRoll - arc; // distance wound past tangent point (>= 0)
      const theta = d / Math.max(avgR, 0.02);
      const turns = theta / (Math.PI * 2);
      const rad = Math.max(SCROLL_BOLSTER_RADIUS * 0.7, outerR - pitchPerTurn * turns);
      lipRow = Math.pow(clamp01(1 - (L - arc) / 0.09), 2);

      // Local coordinates relative to cylinder center before final extraSpin
      const dz0 = -rad * Math.sin(theta);
      const dy0 = -rad * Math.cos(theta);
      // Inward front normal (+Y at theta=0)
      const nz0 = Math.sin(theta);
      const ny0 = Math.cos(theta);

      // Apply smooth extraSpin around cylinder X-axis so final paper edge rests on upper-front like 02 · ROLL & SEAL
      const dz = dz0 * cosSpin - dy0 * sinSpin;
      const dy = dz0 * sinSpin + dy0 * cosSpin;
      nz = nz0 * cosSpin - ny0 * sinSpin;
      ny = nz0 * sinSpin + ny0 * cosSpin;

      zBase = mainBolsterZ + dz;
      yBase = mainBolsterY + dy;
      outY = dy / rad;
      outZ = dz / rad;
    }

    const dL = deckleLeft[r] ?? 0;
    const dR = deckleRight[r] ?? 0;

    for (let c = 0; c <= cols; c++) {
      const u = c / cols;
      const idx = r * (cols + 1) + c;
      const pOff = idx * 3;

      // Interpolate left/right organic deckle contour across sheet width
      const xEdgeOffset = dL * (1 - u) + dR * u;
      // Slightly tighten deckle wobble as it rolls so ends stay tidy inside walnut collars
      const deckleScale = 1 - roll * 0.45;
      const x = (u * 2 - 1) * halfW + xEdgeOffset * deckleScale;

      // Gentle paper wave on flat idle sheet (pinned at all four corners for the DOM overlay)
      const pinFade = Math.sin(u * Math.PI) * Math.sin(v * Math.PI);
      const waveY = flatWaveAmp * pinFade * Math.sin(v * Math.PI * 2.5 + u * 1.6);

      // The free end stands proud of the wrap below it, unevenly along the roll, so the torn edge
      // catches the light and drops a wavering shadow line.
      // It lies flat in the middle, where the seal presses it down.
      const lip =
        lipRow *
        smoothstep(0.1, 0.19, Math.abs(u - 0.5)) *
        (0.008 + 0.0055 * Math.sin(u * 9.0 + 0.8) + 0.003 * Math.sin(u * 23.0 + 2.1) + 0.0015 * Math.sin(u * 61.0 + 0.4));
      const fy = yBase + waveY + outY * lip;
      const fz = zBase + outZ * lip;

      frontPositions[pOff] = x;
      frontPositions[pOff + 1] = fy;
      frontPositions[pOff + 2] = fz;

      frontNormals[pOff] = 0;
      frontNormals[pOff + 1] = ny;
      frontNormals[pOff + 2] = nz;

      // Offset back face cleanly behind front face along -normal so outside of rolled scroll is pure parchment
      backPositions[pOff] = x;
      backPositions[pOff + 1] = fy - ny * paperThick;
      backPositions[pOff + 2] = fz - nz * paperThick;

      backNormals[pOff] = 0;
      backNormals[pOff + 1] = -ny;
      backNormals[pOff + 2] = -nz;
    }
  }

  // Secondary (bottom) bolster tracks the unrolled bottom edge of the sheet and tucks cleanly
  // into the main roll once the sheet finishes winding.
  const flatRem = (1 - roll) * L;
  const bottomEdgeZ = mainBolsterZ + flatRem;
  const mergeT = smoothstep(0.76, 0.94, roll);
  const bottomBolsterZ = bottomEdgeZ + (0.025 * (1 - mergeT));
  const bottomBolsterY = SCROLL_BOLSTER_RADIUS + 0.002 + (mainBolsterY - (SCROLL_BOLSTER_RADIUS + 0.002)) * mergeT;
  const bottomBolsterScale = 1 - smoothstep(0.80, 0.95, roll);

  return {
    mainBolsterZ: mainBolsterZ - 0.025 * (1 - smoothstep(0.0, 0.16, roll)),
    mainBolsterY,
    mainBolsterRadius: outerR,
    mainBolsterSpin: arcRoll / Math.max(avgR, 0.02) + extraSpin,
    bottomBolsterZ,
    bottomBolsterY,
    bottomBolsterScale,
  };
}

/** Rotate a Y-axis lathe/cylinder mesh to run along +X or -X. */
function orientAlongX(mesh: MeshData, sign: 1 | -1, offsetX = 0): MeshData {
  // Lathe/cylinder is along +Y. Rotating around Z by -PI/2 maps +Y -> +X; +PI/2 maps +Y -> -X.
  const rotZ = sign > 0 ? -Math.PI * 0.5 : Math.PI * 0.5;
  return geom.transformMesh(mesh, mat4.fromTRS([offsetX, 0, 0], [0, 0, rotZ]));
}

/** Sides of the turned walnut and brass. Round at the close view of the roll. */
const TURNED_SEGMENTS = 128;

/** Catmull-Rom resample of a lathe profile, so turned parts have round silhouettes instead of facets. */
function smoothProfile(points: ReadonlyArray<readonly [number, number]>, perSegment = 6): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const at = (i: number): readonly [number, number] => points[Math.max(0, Math.min(points.length - 1, i))]!;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    for (let k = 0; k < perSegment; k++) {
      const t = k / perSegment;
      const t2 = t * t;
      const t3 = t2 * t;
      const c = (j: 0 | 1): number =>
        0.5 * (2 * p1[j] + (-p0[j] + p2[j]) * t + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * t2 + (-p0[j] + 3 * p1[j] - 3 * p2[j] + p3[j]) * t3);
      out.push([Math.max(0, c(0)), c(1)]);
    }
  }
  const last = points[points.length - 1]!;
  out.push([last[0], last[1]]);
  return out;
}

/** How far the paper roller stands proud of the sheet at each end. */
const BOLSTER_OVERHANG = 0.014;
const BOLSTER_HALF = SCROLL_SHEET_WIDTH * 0.5 + BOLSTER_OVERHANG;
/** Where the walnut disc seats on the roller end, as a distance from the middle of the roller. */
export const SCROLL_HARDWARE_X = BOLSTER_HALF - 0.004;

/** Largest fraction by which the hand-rolled roller's radius departs from `SCROLL_BOLSTER_RADIUS`. */
export const BOLSTER_WANDER = 0.022;

/**
 * Paper roller the sheet winds onto: hand-rolled, so its radius wanders along its length by up to
 * `BOLSTER_WANDER`. The wander is a millimetre or more, well over a pixel in the idle view: a
 * smaller one moves the outline by a fraction of a pixel and shows as dashes along the edge.
 */
function buildBolster(): MeshData {
  const stations = 120;
  const profile: Array<[number, number]> = [];
  for (let i = 0; i <= stations; i++) {
    const t = (i / stations) * 2 - 1;
    const wander = 0.011 * Math.sin(t * 4.3 + 0.7) + 0.007 * Math.sin(t * 10.9 + 2.1) + 0.004 * Math.sin(t * 27.0 + 4.0);
    profile.push([SCROLL_BOLSTER_RADIUS * (1 + wander), t * BOLSTER_HALF]);
  }
  return orientAlongX(geom.lathe(profile, 64, { capBottom: false, capTop: false, creaseAngleDeg: 180 }), 1);
}

/**
 * Turned walnut end cap: one plain thick disc with eased edges, drawn down to a short neck. Profile
 * is (radius, distance outward along the roller axis). Like the finial, it is built with its seat
 * at the origin; the scene places it at `SCROLL_HARDWARE_X`.
 */
function buildWalnutCollar(side: 1 | -1): MeshData {
  const profile = smoothProfile([
    [0.0, 0.0],
    [0.066, 0.0],
    [0.08, 0.0015],
    [0.0845, 0.006],
    [0.085, 0.012],
    [0.085, 0.02],
    [0.0845, 0.026],
    [0.08, 0.0305],
    [0.066, 0.0325],
    [0.042, 0.0345],
    [0.029, 0.039],
    [0.024, 0.045],
    [0.024, 0.05],
    [0.0, 0.05],
  ], 4);
  const m = geom.lathe(profile, TURNED_SEGMENTS, { capBottom: false, capTop: false, creaseAngleDeg: 180 });
  return orientAlongX(m, side);
}

/** Lathed brass finial: a ring where it meets the walnut neck, and one ball. */
function buildBrassFinial(side: 1 | -1): MeshData {
  const profile = smoothProfile([
    [0.0, 0.046],
    [0.027, 0.046],
    [0.0305, 0.049],
    [0.0275, 0.053],
    [0.022, 0.056],
    [0.0245, 0.0605],
    [0.0315, 0.0665],
    [0.036, 0.075],
    [0.0375, 0.084],
    [0.035, 0.094],
    [0.0275, 0.103],
    [0.016, 0.109],
    [0.007, 0.1115],
    [0.0, 0.112],
  ]);
  const m = geom.lathe(profile, TURNED_SEGMENTS, { capBottom: false, capTop: false, creaseAngleDeg: 180 });
  return orientAlongX(m, side);
}

function bendable(mesh: MeshData): BendableMesh {
  return {
    mesh,
    flatPositions: new Float32Array(mesh.positions),
    flatNormals: new Float32Array(mesh.normals),
    positions: new Float32Array(mesh.positions),
    normals: new Float32Array(mesh.normals),
  };
}

/**
 * Wrap a seal part around a cylinder of the given radius whose axis runs along local X under the
 * seal. `amount` 0 leaves it flat (idle, on the sheet), 1 presses it fully onto the roll.
 * Writes `part.positions` and `part.normals`.
 */
export function bendSealPart(part: BendableMesh, amount: number, radius: number): void {
  const { flatPositions: fp, flatNormals: fn, positions, normals } = part;
  if (amount <= 0.0005) {
    positions.set(fp);
    normals.set(fn);
    return;
  }
  const rho = radius / amount;
  for (let i = 0; i < fp.length; i += 3) {
    const y = fp[i + 1]!;
    const a = fp[i + 2]! / rho;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    positions[i] = fp[i]!;
    positions[i + 1] = (rho + y) * ca - rho;
    positions[i + 2] = (rho + y) * sa;
    const ny = fn[i + 1]!;
    const nz = fn[i + 2]!;
    normals[i] = fn[i]!;
    normals[i + 1] = ny * ca - nz * sa;
    normals[i + 2] = ny * sa + nz * ca;
  }
}

/** Height of the stamped field inside the seal's rim, and the radius of the round die that pressed it. */
const WAX_FIELD_Y = 0.0075;
const WAX_DIE_RADIUS = SCROLL_WAX_RADIUS * 0.6;

/**
 * Wax seal: an uneven round pour with a thick rolled rim around a flat field pressed by a round die.
 * The field carries the word SEND; its rings, dove and laurel are relief in the wax's normal map
 * (see `createWaxNormal`), which is laid across the whole seal.
 */
function buildWaxSealParts(): { waxBody: BendableMesh; waxSendText: BendableMesh } {
  const R = SCROLL_WAX_RADIUS;
  const segs = 224;
  const crest = 0.019;
  // The pour ran out from under the die in six soft scallops of unequal size, with slower bulges
  // across them so the outline stays a pour and never a cog.
  const outerRadius = (a: number): number =>
    R * (0.925 + 0.034 * Math.sin(a * 6 + 0.4) * (0.8 + 0.2 * Math.sin(a * 2 + 1.7)) + 0.016 * Math.sin(a * 2 + 0.6) + 0.012 * Math.sin(a * 3 - 1.1) + 0.006 * Math.sin(a * 11 + 0.3));
  // Ring stations: the field first, then `s` in 0..1 across the rim from the die edge to the outside.
  const fieldRings = [0.004, 0.45, 0.82, 0.94];
  const rimRings = [0, 0.06, 0.13, 0.2, 0.28, 0.38, 0.5, 0.62, 0.73, 0.82, 0.89, 0.94, 0.975, 0.992, 1];
  const ringCount = fieldRings.length + rimRings.length;
  const pos: number[] = [];
  const uvs: number[] = [];
  const idx: number[] = [];
  for (let ri = 0; ri < ringCount; ri++) {
    for (let si = 0; si <= segs; si++) {
      const a = (si / segs) * Math.PI * 2;
      let r: number;
      let y: number;
      if (ri < fieldRings.length) {
        r = WAX_DIE_RADIUS * fieldRings[ri]!;
        y = WAX_FIELD_Y;
      } else {
        const sRim = rimRings[ri - fieldRings.length]!;
        const ro = outerRadius(a);
        r = WAX_DIE_RADIUS + (ro - WAX_DIE_RADIUS) * sRim;
        // The rim stands higher where the pour ran wider.
        const top = crest * (0.86 + 0.14 * (ro / R - 0.925) / 0.08);
        const peak = 0.4;
        y =
          sRim < peak
            ? WAX_FIELD_Y + (top - WAX_FIELD_Y) * (0.5 - 0.5 * Math.cos((sRim / peak) * Math.PI))
            : top * Math.pow(Math.max(0, 1 - Math.pow((sRim - peak) / (1 - peak), 2.4)), 0.5);
      }
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      pos.push(x, y, z);
      uvs.push(0.5 + x / (2 * R), 0.5 + z / (2 * R));
    }
  }
  for (let ri = 0; ri < ringCount - 1; ri++) {
    for (let si = 0; si < segs; si++) {
      const a = ri * (segs + 1) + si;
      const b = a + 1;
      const c = a + (segs + 1);
      const d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  }
  const bodyMesh = geom.raw({
    positions: new Float32Array(pos),
    normals: geom.computeNormals(pos, idx),
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(idx),
  });

  const rawText = geom.text3D('SEND', {
    size: 0.023,
    depth: 0.0042,
    bevel: 0.0009,
    bevelSegs: 2,
    align: 'center',
    verticalAlign: 'center',
    letterSpacing: 0.09,
    centerZ: false,
  });
  const textMesh = geom.transformMesh(rawText, mat4.fromTRS([0, WAX_FIELD_Y - 0.0004, 0.002], [-Math.PI * 0.5, 0, 0]));

  return {
    waxBody: bendable(bodyMesh),
    waxSendText: bendable(textMesh),
  };
}

/**
 * Silk ribbon: a band tied round the middle of the finished roll, and two short tails that fall
 * from under the seal. All in the roll's frame (axis X, centre 0).
 */
function buildSilkRibbonParts(): { ribbonBand: MeshData; ribbonTailLeft: MeshData; ribbonTailRight: MeshData } {
  // The band follows the spiral surface of the roll, just clear of the paper's outer face. A round band would stand
  // several millimetres off the paper on one side and show its lit inner face as a pink sliver.
  const bandHalfW = 0.027;
  const bandSegs = 96;
  const clear = 0.0022;
  const bPos: number[] = [];
  const bNorm: number[] = [];
  const bUvs: number[] = [];
  const bIdx: number[] = [];
  const bridge = 0.3; // radians over which the band climbs back onto the free edge
  for (let i = 0; i <= bandSegs; i++) {
    const turn = (i / bandSegs) * Math.PI * 2;
    const under = rolledSurfaceRadius(turn);
    const step = smoothstep(Math.PI * 2 - bridge, Math.PI * 2, turn);
    const rad = under + (SCROLL_ROLLED_RADIUS + 0.001 - under) * step + clear;
    // Winding `turn` sits at this angle from straight down, see evaluateParchmentRoll.
    const ang = ROLL_LIP_SPIN - turn;
    const ny = -Math.cos(ang);
    const nz = Math.sin(ang);
    for (const u of [0, 1]) {
      bPos.push((u * 2 - 1) * bandHalfW, ny * rad, nz * rad);
      bNorm.push(0, ny, nz);
      bUvs.push(u, (i / bandSegs) * 6);
    }
    if (i > 0) {
      const a = (i - 1) * 2;
      bIdx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  const ribbonBand = geom.raw({
    positions: new Float32Array(bPos),
    normals: new Float32Array(bNorm),
    uvs: new Float32Array(bUvs),
    indices: new Uint32Array(bIdx),
  });

  // Tails: from under the seal a little way down the front of the roll, then free. They part in
  // a V and each ends in a swallowtail. Short enough to hang clear of the desk under the hovering roll.
  const makeRibbonTail = (side: -1 | 1): MeshData => {
    const uSegs = 10;
    const vSegs = 28;
    const halfW = 0.026;
    const length = 0.165;
    const notch = 0.034;
    const splay = 0.5; // sideways travel per metre of length: the tails stand about 55 degrees apart
    const rb = SCROLL_ROLLED_RADIUS + 0.0022;
    const a0 = SCROLL_SEAL_ANGLE + 0.25;
    const a1 = 1.5;
    const onRoll = rb * (a1 - a0);

    // Centre line in the (z, y) plane by walking a heading; samples are reused for every column.
    const steps = 120;
    const cz: number[] = [];
    const cy: number[] = [];
    const cHeading: number[] = [];
    let z = Math.sin(a0) * rb;
    let y = Math.cos(a0) * rb;
    const ds = length / steps;
    for (let i = 0; i <= steps; i++) {
      const sLen = i * ds;
      // Angle of travel from +Z towards +Y: round the roll, then falling a little forward of
      // straight down with one slow wave, so the free end stands off the paper.
      const free = sLen - onRoll;
      const heading = free < 0 ? -(a0 + sLen / rb) : -a1 + 0.32 * smoothstep(0, 0.03, free) + 0.2 * Math.sin(free * 34 + side * 0.7);
      cz.push(z);
      cy.push(y);
      cHeading.push(heading);
      z += Math.cos(heading) * ds;
      y += Math.sin(heading) * ds;
    }

    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    for (let iv = 0; iv <= vSegs; iv++) {
      const v = iv / vSegs;
      for (let iu = 0; iu <= uSegs; iu++) {
        const u = iu / uSegs;
        const across = u * 2 - 1;
        // Swallowtail: every column stops short of the two points by its distance from an edge,
        // which leaves a straight-sided V.
        const sLen = v * (length - notch * (1 - Math.abs(across)));
        const f = Math.min(steps - 1e-6, (sLen / length) * steps);
        const i0 = Math.floor(f);
        const t = f - i0;
        const pz = cz[i0]! + (cz[i0 + 1]! - cz[i0]!) * t;
        const py = cy[i0]! + (cy[i0 + 1]! - cy[i0]!) * t;
        const heading = cHeading[i0]!;
        const free = Math.max(0, sLen - onRoll);
        const centreX = side * (0.004 + sLen * splay);
        // A soft cup across the ribbon once it is off the roll.
        const fold = 0.004 * Math.cos(across * Math.PI * 0.5 + side * 0.4) * smoothstep(0, 0.04, free);
        const nz = -Math.sin(heading);
        const ny = Math.cos(heading);
        positions.push(centreX + across * halfW, py + ny * fold, pz + nz * fold);
        uvs.push(u, v * 3);
      }
    }
    for (let iv = 0; iv < vSegs; iv++) {
      for (let iu = 0; iu < uSegs; iu++) {
        const a = iv * (uSegs + 1) + iu;
        const b = a + 1;
        const c = a + (uSegs + 1);
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }
    return geom.raw({
      positions: new Float32Array(positions),
      uvs: new Float32Array(uvs),
      indices: new Uint32Array(indices),
    });
  };

  return {
    ribbonBand,
    ribbonTailLeft: makeRibbonTail(-1),
    ribbonTailRight: makeRibbonTail(1),
  };
}

// Room layout. The idle camera looks straight down and sees x in [-1.48, 1.48] and
// z in [-0.9, 0.76] of the desk plane at 16:9, so in idle every edge below stays well outside
// that, also on a wider window.
// The storyboard's table is far smaller: its front edge and right end are in frame beside the
// bird. So the top is built idle-sized and drawn in to the room size while the camera comes down
// (`deskMatrix`), and the frame under it is built room-sized.
const DESK_X0 = -2.6;
const DESK_X1 = 2.4;
const DESK_Z0 = -0.97;
const DESK_Z1 = 1.25;
const DESK_ROOM_X1 = 0.8;
const DESK_ROOM_Z1 = 0.51;
const DESK_THICK = 0.042;
const FLOOR_Y = -0.76;
const WALL_BACK_Z = -1.0;
const WALL_RIGHT_X = 2.0;
const WALL_TOP_Y = 3.4;

/**
 * Transform of the desk top: identity in idle (`room01` 0); at 1 the right end and front edge have been drawn in to the room size. The left end and the
 * back edge, which is against the wall, stay.
 */
export function deskMatrix(room01: number): Float32Array {
  const sx = 1 + ((DESK_ROOM_X1 - DESK_X0) / (DESK_X1 - DESK_X0) - 1) * room01;
  const sz = 1 + ((DESK_ROOM_Z1 - DESK_Z0) / (DESK_Z1 - DESK_Z0) - 1) * room01;
  return mat4.fromTRS([DESK_X0 * (1 - sx), 0, DESK_Z0 * (1 - sz)], [0, 0, 0], [sx, 1, sz]);
}

/**
 * Direction the sunlight travels. In idle (`room01` 0) it comes low from the upper left of the
 * frame, so shadows fall down and to the right as on the hero mockup and the rollers keep a shaded
 * lower edge. For the room views it swings round to come from behind and to the right, so shadows
 * fall to the left and towards the camera as on the storyboard. As the bird leaves (`away01`) it
 * climbs and comes round a little, which takes the bird's shadow off the dispatched message.
 */
export function sunTravel(room01: number, away01: number): Vec3 {
  const azDeg = 40 + (-45 - 40) * room01 + 25 * away01; // from +Z towards +X
  const elDeg = 30 + (36 - 30) * room01 + 9 * away01;
  const az = (azDeg * Math.PI) / 180;
  const el = (elDeg * Math.PI) / 180;
  return [Math.cos(el) * Math.sin(az), -Math.sin(el), Math.cos(el) * Math.cos(az)];
}

/** Flat quads with world-scaled UVs. Corners run counter-clockwise seen from the lit side. */
function quadBatch(uvPerMetre: number): {
  quad: (a: Vec3, b: Vec3, c: Vec3, d: Vec3) => void;
  box: (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => void;
  build: () => MeshData;
} {
  const pos: number[] = [];
  const nrm: number[] = [];
  const uvs: number[] = [];
  const idx: number[] = [];
  const quad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3): void => {
    const e1: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const e2: Vec3 = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    const n: Vec3 = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const inv = 1 / Math.hypot(n[0], n[1], n[2]);
    const l1 = Math.hypot(e1[0], e1[1], e1[2]);
    const l2 = Math.hypot(e2[0], e2[1], e2[2]);
    const base = pos.length / 3;
    // U follows the longer side so wood grain runs along the length of every board.
    const long1 = l1 >= l2;
    const corners: Array<[Vec3, number, number]> = [
      [a, 0, 0],
      [b, l1, 0],
      [c, l1, l2],
      [d, 0, l2],
    ];
    for (const [p, s, t] of corners) {
      pos.push(p[0], p[1], p[2]);
      nrm.push(n[0] * inv, n[1] * inv, n[2] * inv);
      uvs.push((long1 ? s : t) * uvPerMetre + a[0] * 0.37, (long1 ? t : s) * uvPerMetre + a[2] * 0.61);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): void => {
    quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]); // top
    quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]); // bottom
    quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]); // front (+Z)
    quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]); // back (-Z)
    quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]); // right (+X)
    quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]); // left (-X)
  };
  return {
    quad,
    box,
    build: () =>
      geom.raw({
        positions: new Float32Array(pos),
        normals: new Float32Array(nrm),
        uvs: new Float32Array(uvs),
        indices: new Uint32Array(idx),
      }),
  };
}

/** Table top, idle-sized: one board profile swept along X, with eased front and back edges and a cap on the right end. */
function buildDeskTop(): MeshData {
  const r = 0.007;
  const arcSegs = 5;
  // Closed profile in (z, y), counter-clockwise seen from +X.
  const profile: Array<[number, number, number, number]> = []; // z, y, nz, ny
  const corner = (cz: number, cy: number, a0: number): void => {
    for (let i = 0; i <= arcSegs; i++) {
      const a = a0 + (i / arcSegs) * Math.PI * 0.5;
      profile.push([cz + Math.cos(a) * r, cy + Math.sin(a) * r, Math.cos(a), Math.sin(a)]);
    }
  };
  corner(DESK_Z0 + r, -r, Math.PI * 0.5); // back top
  corner(DESK_Z0 + r, -DESK_THICK + r, Math.PI); // back bottom
  corner(DESK_Z1 - r, -DESK_THICK + r, Math.PI * 1.5); // front bottom
  corner(DESK_Z1 - r, -r, 0); // front top
  profile.push(profile[0]!);

  const pos: number[] = [];
  const nrm: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i < profile.length; i++) {
    const [z, y, nz, ny] = profile[i]!;
    for (const x of [DESK_X0, DESK_X1]) {
      pos.push(x, y, z);
      nrm.push(0, ny, nz);
    }
    if (i > 0) {
      const b = (i - 1) * 2;
      idx.push(b, b + 1, b + 3, b, b + 3, b + 2);
    }
  }
  const capBase = pos.length / 3;
  pos.push(DESK_X1, -DESK_THICK * 0.5, (DESK_Z0 + DESK_Z1) * 0.5);
  nrm.push(1, 0, 0);
  for (let i = 0; i < profile.length; i++) {
    const [z, y] = profile[i]!;
    pos.push(DESK_X1, y, z);
    nrm.push(1, 0, 0);
    if (i > 0) idx.push(capBase, capBase + i + 1, capBase + i);
  }
  return geom.raw({
    positions: new Float32Array(pos),
    normals: new Float32Array(nrm),
    uvs: new Float32Array((pos.length / 3) * 2),
    indices: new Uint32Array(idx),
  });
}

function buildRoom(): RoomGeometry {
  // Apron rails under the front edge and the right end, and the two right-hand legs, all set back
  // a little from the edge of the room-sized top.
  const frame = quadBatch(1);
  const inset = 0.035;
  const rail = 0.024;
  const railY0 = -DESK_THICK - 0.085;
  const leg = 0.062;
  const x1 = DESK_ROOM_X1 - inset;
  const z1 = DESK_ROOM_Z1 - inset;
  frame.box(DESK_X0 + inset, x1, railY0, -DESK_THICK, z1 - rail, z1);
  frame.box(x1 - rail, x1, railY0, -DESK_THICK, DESK_Z0 + inset, z1 - rail);
  for (const legZ1 of [z1 + 0.006, DESK_Z0 + inset + leg]) {
    frame.box(x1 + 0.006 - leg, x1 + 0.006, FLOOR_Y, -DESK_THICK, legZ1 - leg, legZ1);
  }

  // Boards run across the room, so U (the long side) follows X.
  const floorBatch = quadBatch(0.5);
  floorBatch.quad([-6, FLOOR_Y, 5], [WALL_RIGHT_X, FLOOR_Y, 5], [WALL_RIGHT_X, FLOOR_Y, WALL_BACK_Z], [-6, FLOOR_Y, WALL_BACK_Z]);

  // Plain plaster: the back wall and the right wall that closes the corner. They are separate
  // objects because the wall wash lights only the back one.
  const z = WALL_BACK_Z;
  const backWall = quadBatch(0.5);
  backWall.quad([-6, FLOOR_Y, z], [WALL_RIGHT_X, FLOOR_Y, z], [WALL_RIGHT_X, WALL_TOP_Y, z], [-6, WALL_TOP_Y, z]);
  const rightWall = quadBatch(0.5);
  rightWall.quad([WALL_RIGHT_X, FLOOR_Y, z], [WALL_RIGHT_X, FLOOR_Y, 5], [WALL_RIGHT_X, WALL_TOP_Y, 5], [WALL_RIGHT_X, WALL_TOP_Y, z]);

  return {
    deskTop: buildDeskTop(),
    deskFrame: frame.build(),
    floor: floorBatch.build(),
    backWall: backWall.build(),
    rightWall: rightWall.build(),
  };
}


export async function createScrollGeometry(): Promise<ScrollGeometrySet> {
  const parchment = buildDeformableParchment();
  await breathe();

  const bolsterBody = buildBolster();

  // Spiral-paper end caps sitting just inside the walnut collars
  const rawCap = geom.cylinder(SCROLL_BOLSTER_RADIUS * 0.96, SCROLL_BOLSTER_RADIUS * 0.96, 0.004, 36, 0.0005);
  const bolsterEndCapLeft = orientAlongX(rawCap, -1, -(BOLSTER_HALF - 0.002));
  const bolsterEndCapRight = orientAlongX(rawCap, 1, BOLSTER_HALF - 0.002);

  await breathe();
  const walnutCollarLeft = buildWalnutCollar(-1);
  const walnutCollarRight = buildWalnutCollar(1);
  await breathe();
  const brassFinialLeft = buildBrassFinial(-1);
  const brassFinialRight = buildBrassFinial(1);
  await breathe();

  const { waxBody, waxSendText } = buildWaxSealParts();
  const { ribbonBand, ribbonTailLeft, ribbonTailRight } = buildSilkRibbonParts();

  return {
    parchment,
    bolsterBody,
    bolsterEndCapLeft,
    bolsterEndCapRight,
    walnutCollarLeft,
    walnutCollarRight,
    brassFinialLeft,
    brassFinialRight,
    waxBody,
    waxSendText,
    sealShadow: geom.raw({
      positions: new Float32Array([-0.5, 0, 0.5, 0.5, 0, 0.5, 0.5, 0, -0.5, -0.5, 0, -0.5]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
      uvs: new Float32Array([0, 1, 1, 1, 1, 0, 0, 0]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    }),
    ribbonBand,
    ribbonTailLeft,
    ribbonTailRight,
    room: buildRoom(),
  };
}
