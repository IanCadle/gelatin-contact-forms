import { geom } from '@gelatin/engine';
import type { MeshData } from '@gelatin/engine';
import { SCROLL_OUTER_RADIUS, SCROLL_PAPER_THICKNESS, SCROLL_ROLLED_LENGTH } from './bottle-geom';

/**
 * Flat ivory stationery card dimensions (exact 4:3 aspect ratio matching
 * `DEFAULT_PAPER_DIMENSIONS.ocean = [1536, 1152]` in `src/core/paper-texture.ts`).
 */
export const CARD_WIDTH = 1.04;
export const CARD_HEIGHT = 0.78;

// Enough columns that each turn of the finished roll is a 22-gon.
const U_SEGS = 72;
const V_SEGS = 34;
const CORNER_RADIUS = 0.026;
// Grid lines packed into each corner, so the fillet is a 2 x CORNER_SEGS segment arc.
const CORNER_SEGS = 6;
const PAPER_THICKNESS = SCROLL_PAPER_THICKNESS;

/**
 * Spiral roll target parameters at `curl = 1`:
 * 3.3 Archimedean turns out from a narrow hollow, 9 mm apart: 4 mm of paper, then a gap a little wider.
 */
const SPIRAL_TURNS = 3.3;
const SPIRAL_PHI_MAX = SPIRAL_TURNS * Math.PI * 2;
const SPIRAL_R_INNER = 0.0137;
const SPIRAL_R_OUTER = SCROLL_OUTER_RADIUS;
const SPIRAL_R_MID = (SPIRAL_R_INNER + SPIRAL_R_OUTER) * 0.5;
const SPIRAL_ARC_LEN = SPIRAL_PHI_MAX * SPIRAL_R_MID;
/** Where the outer end of the sheet lies round the finished roll, as atan2(x, z). */
export const SCROLL_SEAM_AZIMUTH = Math.atan2(Math.sin(SPIRAL_PHI_MAX * 0.5), -Math.cos(SPIRAL_PHI_MAX * 0.5));

/** How far the last tenth of the sheet stands off the roll: paper springs back a little where nothing holds it. */
const LOOSE_END = 0.0035;
function looseEnd(u: number): number {
  return LOOSE_END * smoothstep(0.9, 1, u);
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function easeInOutCubic(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) * 0.5;
}

export interface ScrollEvaluatedBuffers {
  readonly frontPositions: Float32Array;
  readonly frontNormals: Float32Array;
  readonly backPositions: Float32Array;
  readonly backNormals: Float32Array;
  /** Shade on the outer face, as vertex colour: under the seam and under the twine. */
  readonly backColors: Float32Array;
}

export interface ScrollMeshController {
  readonly frontMesh: MeshData;
  readonly backMesh: MeshData;
  /**
   * Evaluates both front (written letter face curling inward) and back (clean ivory cotton
   * face wrapping outward) deformable meshes for `curl01 in [0, 1]` into pre-allocated
   * Float32Arrays with exact analytical normals.
   */
  evaluate(curl01: number): ScrollEvaluatedBuffers;
}

/**
 * Grid line positions in `[0, 1]` across one side of the card. The first and last
 * `CORNER_SEGS` lines are spaced so that, once `filletCardXY` pulls them onto the corner
 * arc, they land at equal angles; the rest are uniform.
 */
function gridLines(segs: number, size: number): Float32Array {
  const out = new Float32Array(segs + 1);
  const inner = segs - 2 * CORNER_SEGS;
  for (let i = 0; i <= segs; i++) {
    let pos: number;
    if (i < CORNER_SEGS) {
      pos = CORNER_RADIUS * (1 - Math.tan((Math.PI / 4) * (1 - i / CORNER_SEGS)));
    } else if (i > segs - CORNER_SEGS) {
      pos = size - CORNER_RADIUS * (1 - Math.tan((Math.PI / 4) * (1 - (segs - i) / CORNER_SEGS)));
    } else {
      pos = CORNER_RADIUS + ((i - CORNER_SEGS) / inner) * (size - 2 * CORNER_RADIUS);
    }
    out[i] = pos / size;
  }
  return out;
}

/**
 * A two-sided deformable card: flat with rounded corners in idle, curling along an
 * Archimedean spiral with analytical normals into a scroll that fits the bottle neck.
 * The back mesh also carries the cut edge that joins the two faces.
 */
export function createScrollMeshController(): ScrollMeshController {
  const cols = U_SEGS + 1;
  const rows = V_SEGS + 1;
  const vertexCount = cols * rows;

  // Perimeter loop, clockwise from the top-left corner. Each entry is a sheet vertex index
  // and which side of the sheet it lies on: 0 top, 1 right, 2 bottom, 3 left.
  const rimVertex: number[] = [];
  const rimSide: number[] = [];
  for (let ix = 0; ix < U_SEGS; ix++) { rimVertex.push(ix); rimSide.push(0); }
  for (let iy = 0; iy < V_SEGS; iy++) { rimVertex.push(iy * cols + U_SEGS); rimSide.push(1); }
  for (let ix = U_SEGS; ix > 0; ix--) { rimVertex.push(V_SEGS * cols + ix); rimSide.push(2); }
  for (let iy = V_SEGS; iy > 0; iy--) { rimVertex.push(iy * cols); rimSide.push(3); }
  const rimCount = rimVertex.length;
  const backVertexCount = vertexCount + rimCount * 2;

  const frontPositions = new Float32Array(vertexCount * 3);
  const frontNormals = new Float32Array(vertexCount * 3);
  const backPositions = new Float32Array(backVertexCount * 3);
  const backNormals = new Float32Array(backVertexCount * 3);
  const backColors = new Float32Array(backVertexCount * 3);
  // Shade of each vertex of the finished roll, 0 none to 1 full; `writeShade` scales it in.
  const backShade = new Float32Array(backVertexCount);
  const uvs = new Float32Array(vertexCount * 2);
  const backUvs = new Float32Array(backVertexCount * 2);
  const attributes = new Float32Array(vertexCount * 4);
  const backAttributes = new Float32Array(backVertexCount * 4);
  const frontIndices = new Uint32Array(U_SEGS * V_SEGS * 6);
  // The edge is drawn with both windings: its facing flips with the curl direction.
  const backIndices = new Uint32Array(U_SEGS * V_SEGS * 6 + rimCount * 12);

  const uLines = gridLines(U_SEGS, CARD_WIDTH);
  const vLines = gridLines(V_SEGS, CARD_HEIGHT);

  const uGrid = new Float32Array(vertexCount);
  const vGrid = new Float32Array(vertexCount);

  let vi = 0;
  for (let iy = 0; iy <= V_SEGS; iy++) {
    const v = vLines[iy] ?? 0; // 0 = top (+H/2), 1 = bottom (-H/2)
    for (let ix = 0; ix <= U_SEGS; ix++) {
      const u = uLines[ix] ?? 0; // 0 = left (-W/2), 1 = right (+W/2)
      uGrid[vi] = u;
      vGrid[vi] = v;

      const rawX = (u - 0.5) * CARD_WIDTH;
      const rawY = (0.5 - v) * CARD_HEIGHT;
      const [fx, fy] = filletCardXY(rawX, rawY, CORNER_RADIUS);

      const mappedU = fx / CARD_WIDTH + 0.5;
      const mappedV = 0.5 - fy / CARD_HEIGHT;
      uvs[vi * 2] = mappedU;
      uvs[vi * 2 + 1] = mappedV;
      backUvs[vi * 2] = 1 - mappedU;
      backUvs[vi * 2 + 1] = mappedV;

      attributes[vi * 4] = 0.08;
      attributes[vi * 4 + 1] = 1.0;
      attributes[vi * 4 + 2] = 0.0;
      attributes[vi * 4 + 3] = 0.15;
      vi++;
    }
  }
  backAttributes.set(attributes);
  for (let k = 0; k < rimCount; k++) {
    const src = rimVertex[k]!;
    for (let side = 0; side < 2; side++) {
      const dst = vertexCount + k * 2 + side;
      backUvs[dst * 2] = backUvs[src * 2] ?? 0;
      backUvs[dst * 2 + 1] = backUvs[src * 2 + 1] ?? 0;
      backAttributes.set(attributes.subarray(src * 4, src * 4 + 4), dst * 4);
    }
  }

  let ii = 0;
  for (let iy = 0; iy < V_SEGS; iy++) {
    for (let ix = 0; ix < U_SEGS; ix++) {
      const a = iy * cols + ix; // top-left
      const b = a + 1; // top-right
      const c = a + cols; // bottom-left
      const d = c + 1; // bottom-right

      // Front face CCW facing +Z
      frontIndices[ii] = a;
      frontIndices[ii + 1] = c;
      frontIndices[ii + 2] = d;
      frontIndices[ii + 3] = a;
      frontIndices[ii + 4] = d;
      frontIndices[ii + 5] = b;

      // Back face CCW facing -Z (outward on the rolled parchment scroll)
      backIndices[ii] = a;
      backIndices[ii + 1] = d;
      backIndices[ii + 2] = c;
      backIndices[ii + 3] = a;
      backIndices[ii + 4] = b;
      backIndices[ii + 5] = d;
      ii += 6;
    }
  }
  // The outer end of the sheet lies on the sheet one turn in, and shades the strip beside it.
  // Round the waist the twine does the same.
  const seamU = 1 - 1 / SPIRAL_TURNS;
  for (let i = 0; i < vertexCount; i++) {
    const du = (uGrid[i] ?? 0) - seamU;
    // A thin line: a broad dark strip down the roll reads as the join of a metal tube.
    const seam = du < -0.004 ? 0 : 0.34 * (1 - smoothstep(0.0, 0.02, du));
    const waist = 0.16 * (1 - smoothstep(0.0, 0.04, Math.abs((vGrid[i] ?? 0) - 0.5)));
    backShade[i] = Math.max(seam, waist);
  }
  // The cut edge is a shade darker than the face, so the seam and the spiral end read as lines.
  for (let k = 0; k < rimCount * 2; k++) backShade[vertexCount + k] = 0.14;

  function writeShade(curl: number): void {
    const amount = smoothstep(0.7, 1, curl);
    for (let i = 0; i < backVertexCount; i++) {
      const c = 1 - (backShade[i] ?? 0) * amount;
      backColors[i * 3] = c;
      backColors[i * 3 + 1] = c * (1 - 0.03 * (1 - c));
      backColors[i * 3 + 2] = c * (1 - 0.1 * (1 - c));
    }
  }

  for (let k = 0; k < rimCount; k++) {
    const a = vertexCount + k * 2; // front copy
    const b = a + 1; // back copy
    const c = vertexCount + ((k + 1) % rimCount) * 2;
    const d = c + 1;
    backIndices.set([a, b, d, a, d, c, a, d, b, a, c, d], ii);
    ii += 12;
  }

  /** Copies the perimeter of both faces into the edge strip and gives it outward normals. */
  function writeRim(): void {
    for (let k = 0; k < rimCount; k++) {
      const src = rimVertex[k]! * 3;
      const side = rimSide[k]!;
      let nx = 0;
      let ny = 0;
      let nz = 0;
      if (side === 0) ny = 1;
      else if (side === 2) ny = -1;
      else {
        // The long cut edges take the outer face's normal. Facing along the sheet they
        // catch the sun as a strip under a pixel wide, which breaks into bright dashes.
        nx = backNormals[src] ?? 0;
        nz = backNormals[src + 2] ?? -1;
      }
      const dst = (vertexCount + k * 2) * 3;
      backPositions[dst] = frontPositions[src] ?? 0;
      backPositions[dst + 1] = frontPositions[src + 1] ?? 0;
      backPositions[dst + 2] = frontPositions[src + 2] ?? 0;
      backPositions[dst + 3] = backPositions[src] ?? 0;
      backPositions[dst + 4] = backPositions[src + 1] ?? 0;
      backPositions[dst + 5] = backPositions[src + 2] ?? 0;
      for (let side2 = 0; side2 < 2; side2++) {
        backNormals[dst + side2 * 3] = nx;
        backNormals[dst + side2 * 3 + 1] = ny;
        backNormals[dst + side2 * 3 + 2] = nz;
      }
    }
  }

  function evaluate(curlRaw: number): ScrollEvaluatedBuffers {
    const curl = clamp01(curlRaw);
    const widthEase = easeInOutCubic(curl);
    const heightEase = smoothstep(0.06, 0.92, curl);

    const curW = CARD_WIDTH + (SPIRAL_ARC_LEN - CARD_WIDTH) * widthEase;
    const curH = CARD_HEIGHT + (SCROLL_ROLLED_LENGTH - CARD_HEIGHT) * heightEase;
    const cornerR = CORNER_RADIUS * (1 - smoothstep(0.0, 0.45, curl));

    // Flat fast path (exact crisp plane for idle DOM overlay alignment)
    if (curl < 1e-4) {
      for (let i = 0; i < vertexCount; i++) {
        const u = uGrid[i] ?? 0;
        const v = vGrid[i] ?? 0;
        const rawX = (u - 0.5) * CARD_WIDTH;
        const rawY = (0.5 - v) * CARD_HEIGHT;
        const [fx, fy] = filletCardXY(rawX, rawY, CORNER_RADIUS);

        const p3 = i * 3;
        frontPositions[p3] = fx;
        frontPositions[p3 + 1] = fy;
        frontPositions[p3 + 2] = 0;
        frontNormals[p3] = 0;
        frontNormals[p3 + 1] = 0;
        frontNormals[p3 + 2] = 1;

        backPositions[p3] = fx;
        backPositions[p3 + 1] = fy;
        backPositions[p3 + 2] = -PAPER_THICKNESS;
        backNormals[p3] = 0;
        backNormals[p3 + 1] = 0;
        backNormals[p3 + 2] = -1;
      }
      writeRim();
      writeShade(0);
      return { frontPositions, frontNormals, backPositions, backNormals, backColors };
    }

    // Smooth curvature-parameterized Archimedean spiral curling forward (+Z)
    // so the typed message rolls cleanly inside while the crisp ivory cotton backing wraps outside.
    const phiTotal = Math.pow(curl, 1.12) * SPIRAL_PHI_MAX;
    const rMid = curW / phiTotal;
    const radialSpread = (SPIRAL_R_OUTER - SPIRAL_R_INNER) * (curl * curl);
    const drDu = radialSpread;
    const centerRecede = smoothstep(0.14, 0.86, curl);
    const zCenter = rMid * (1 - centerRecede);

    for (let i = 0; i < vertexCount; i++) {
      const u = uGrid[i] ?? 0;
      const v = vGrid[i] ?? 0;

      let uEff = u;
      let y = (0.5 - v) * curH;
      if (cornerR > 1e-4) {
        const rawX = (u - 0.5) * CARD_WIDTH;
        const rawY = (0.5 - v) * CARD_HEIGHT;
        const [fx, fy] = filletCardXY(rawX, rawY, cornerR);
        uEff = fx / CARD_WIDTH + 0.5;
        y = (fy / CARD_HEIGHT) * curH;
      }

      const uc = uEff - 0.5;
      const theta = phiTotal * uc;
      const r = rMid + radialSpread * uc + looseEnd(u) * curl * curl;
      const sT = Math.sin(theta);
      const cT = Math.cos(theta);

      const x = r * sT;
      const z = zCenter - r * cT;

      // Exact analytical tangent dP/du = (dx/du, 0, dz/du)
      const dxDu = drDu * sT + r * phiTotal * cT;
      const dzDu = -drDu * cT + r * phiTotal * sT;

      // Front-face normal points inward toward the spiral axis; back-face normal points outward
      const invLen = 1 / (Math.hypot(dxDu, dzDu) || 1);
      const nx = -dzDu * invLen;
      const nz = dxDu * invLen;

      const p3 = i * 3;
      frontPositions[p3] = x;
      frontPositions[p3 + 1] = y;
      frontPositions[p3 + 2] = z;
      frontNormals[p3] = nx;
      frontNormals[p3 + 1] = 0;
      frontNormals[p3 + 2] = nz;

      // Offset back face outward by real paper thickness along -frontNormal
      backPositions[p3] = x - nx * PAPER_THICKNESS;
      backPositions[p3 + 1] = y;
      backPositions[p3 + 2] = z - nz * PAPER_THICKNESS;
      backNormals[p3] = -nx;
      backNormals[p3 + 1] = 0;
      backNormals[p3 + 2] = -nz;
    }

    writeRim();
    writeShade(curl);
    return { frontPositions, frontNormals, backPositions, backNormals, backColors };
  }

  evaluate(0);

  const frontMesh = geom.raw({
    positions: frontPositions,
    normals: frontNormals,
    uvs,
    attributes,
    indices: frontIndices,
    computeDerivatives: false,
  });

  const backMesh = geom.raw({
    positions: backPositions,
    normals: backNormals,
    uvs: backUvs,
    colors: backColors,
    attributes: backAttributes,
    indices: backIndices,
    computeDerivatives: false,
  });

  return {
    frontMesh,
    backMesh,
    evaluate,
  };
}

function filletCardXY(x: number, y: number, radius: number): [number, number] {
  if (radius <= 1e-6) return [x, y];
  const hx = CARD_WIDTH * 0.5 - radius;
  const hy = CARD_HEIGHT * 0.5 - radius;
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  if (ax > hx && ay > hy) {
    const dx = ax - hx;
    const dy = ay - hy;
    const dist = Math.hypot(dx, dy);
    if (dist > radius) {
      const scale = radius / dist;
      return [Math.sign(x) * (hx + dx * scale), Math.sign(y) * (hy + dy * scale)];
    }
  }
  return [x, y];
}

/**
 * Two dark plates just inside the ends of the finished roll, cut to the spiral's outline.
 * The roll is open paper with nothing to shade its inside, so without them the gaps between
 * turns show the lit inner faces and the end reads as one thick ring instead of a spiral.
 */
export function createScrollCoreMesh(): MeshData {
  const SEGS = 40;
  const RECESS = 0.004;
  const spread = SPIRAL_R_OUTER - SPIRAL_R_INNER;
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (const side of [1, -1]) {
    const y = side * (SCROLL_ROLLED_LENGTH * 0.5 - RECESS);
    const centre = positions.length / 3;
    positions.push(0, y, 0);
    normals.push(0, side, 0);
    for (let j = 0; j <= SEGS; j++) {
      // The outermost turn of the sheet, kept just under its outer face.
      const uc = 0.5 - (1 - j / SEGS) / SPIRAL_TURNS;
      const theta = SPIRAL_PHI_MAX * uc;
      const r = SPIRAL_R_MID + spread * uc + looseEnd(uc + 0.5) + PAPER_THICKNESS * 0.6;
      positions.push(r * Math.sin(theta), y, -r * Math.cos(theta));
      normals.push(0, side, 0);
      if (j > 0) {
        const a = centre + j;
        const b = centre + j + 1;
        indices.push(centre, a, b, centre, b, a);
      }
    }
  }
  return geom.raw({ positions, normals, indices, computeDerivatives: false });
}

/**
 * Soft drop shadow for the flat card: bands round its outline whose vertex alpha falls to
 * zero, dropped a little below the card as if lit from above. In the card's local space,
 * just behind its back face.
 */
export function createCardShadowMesh(): MeshData {
  // Distance outside the card edge, and shadow strength there.
  const bands: ReadonlyArray<readonly [number, number]> = [
    [-0.03, 0.6],
    [0.006, 0.5],
    [0.035, 0.2],
    [0.09, 0.0],
  ];
  const ARC = 8;
  const DROP = 0.03;
  const z = -PAPER_THICKNESS - 0.004;
  const hx = CARD_WIDTH * 0.5 - CORNER_RADIUS;
  const hy = CARD_HEIGHT * 0.5 - CORNER_RADIUS;
  const perRing = 4 * (ARC + 1);
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  bands.forEach(([grow, alpha], ring) => {
    const radius = CORNER_RADIUS + grow;
    for (let corner = 0; corner < 4; corner++) {
      const cx = corner === 0 || corner === 3 ? hx : -hx;
      const cy = corner < 2 ? hy : -hy;
      for (let k = 0; k <= ARC; k++) {
        const a = (corner + k / ARC) * Math.PI * 0.5;
        positions.push(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius - DROP, z);
        normals.push(0, 0, 1);
        colors.push(1, 1, 1, alpha);
      }
    }
    if (ring === 0) return;
    for (let k = 0; k < perRing; k++) {
      const a = (ring - 1) * perRing + k;
      const b = (ring - 1) * perRing + ((k + 1) % perRing);
      const c = a + perRing;
      const d = b + perRing;
      indices.push(a, c, d, a, d, b);
    }
  });
  return geom.raw({ positions, normals, colors, indices, computeDerivatives: false });
}
