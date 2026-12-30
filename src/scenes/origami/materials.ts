import type { MaterialInput } from '@gelatin/engine';
import {
  CARD_HALF_H,
  CARD_HALF_W,
  CARD_HEIGHT,
  CARD_WIDTH,
  PAPER_HALF_W,
  PAPER_HEIGHT,
  PAPER_WIDTH,
  THETA_1_DEG,
  THETA_2_DEG,
  THETA_W_DEG,
} from './origami-geom';

export interface RgbaTextureData {
  readonly rgba: Uint8Array;
  readonly width: number;
  readonly height: number;
}

function hash2D(ix: number, iy: number, seed: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function valueNoise2D(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2D(ix, iy, seed);
  const b = hash2D(ix + 1, iy, seed);
  const c = hash2D(ix, iy + 1, seed);
  const d = hash2D(ix + 1, iy + 1, seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm2D(x: number, y: number, seed: number, octaves = 3): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise2D(x * freq, y * freq, seed + i * 31);
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

const DEG2RAD = Math.PI / 180;

/**
 * Old fold lines of the card, in metres on the card as the visitor reads it (x from the left edge,
 * y from the top): `[x0, y0, x1, y1]`. The long one across the middle is the spine the plane
 * will fold on and the two at the right corners are its nose folds; the upright one, the left
 * corners and the short strokes through each corner are from an earlier folding.
 */
const NOSE_FOLD_REACH = CARD_HALF_H / Math.tan(THETA_1_DEG * DEG2RAD);
// The corner strokes end where they meet the nose folds.
const CORNER_STROKE = 0.27;
const CARD_CREASES: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, CARD_HALF_H, CARD_WIDTH, CARD_HALF_H],
  [CARD_HALF_W, 0, CARD_HALF_W, CARD_HEIGHT],
  ...([0, 1] as const).flatMap((right) =>
    ([0, 1] as const).flatMap((bottom) => {
      const edgeX = right * CARD_WIDTH;
      const edgeY = bottom * CARD_HEIGHT;
      const inX = right ? -1 : 1;
      const inY = bottom ? -1 : 1;
      return [
        [edgeX, CARD_HALF_H, edgeX + inX * NOSE_FOLD_REACH, edgeY],
        [edgeX, edgeY, edgeX + inX * CORNER_STROKE, edgeY + inY * CORNER_STROKE],
      ] as const;
    }),
  ),
];

/** Tilt of each panel between the old folds, as (toward +x, toward +y) on the card. */
const PANEL_TILTS: ReadonlyArray<readonly [number, number]> = [
  [-0.3, -0.27], [0.4, 0.32], [-0.5, -0.7], [0.3, -0.12],
  [0.5, 0.4], [0.3, -0.8], [0.3, 0.1], [-0.5, -0.3],
];

/** Unit vector on the card toward the idle key light, which comes from beyond the upper left corner. */
const CARD_TO_KEY: readonly [number, number] = [-0.64, -0.77];

/**
 * Tangent-space normal map for the sheet, laid out in the rig's frame (u across the spine, v from
 * the nose): fine cotton tooth, `CARD_CREASES` as soft pressed lines, and a tilt of a few degrees
 * for each panel between them, since a sheet that has been folded and flattened does not lie quite
 * flat again. Nothing of the folds is printed in the base colour.
 *
 * A true groove only shows where it lies across the light: under the raking key the folds square
 * to it were dark scratches and the ones along it were gone. So a crease is written as its two
 * flanks, one leaning toward the key and one away from it by the same angle whichever way the
 * line runs, and every fold has the same light side and shade side.
 */
export function createPaperNormalTexture(width = 1024, height = 1024): RgbaTextureData {
  const heights = new Float32Array(width * height);
  const lean = new Float32Array(width * height);
  // Half-width of a pressed line in metres, and the slope of its flanks at their steepest.
  const creaseHalfW = 0.008;
  const creaseLean = 0.2;
  const cardXY = (x: number, y: number): readonly [number, number] => [
    (1 - (y + 0.5) / height) * CARD_WIDTH,
    ((x + 0.5) / width) * CARD_HEIGHT,
  ];
  // Per crease: start, unit direction, length, and the unit normal on the side away from the key.
  const creases = CARD_CREASES.map(([x0, y0, x1, y1]) => {
    const len = Math.hypot(x1 - x0, y1 - y0);
    const dx = (x1 - x0) / len;
    const dy = (y1 - y0) / len;
    const away = -dy * CARD_TO_KEY[0] + dx * CARD_TO_KEY[1] <= 0 ? 1 : -1;
    return { x0, y0, dx, dy, len, nx: -dy * away, ny: dx * away };
  });

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const [cx, cy] = cardXY(x, y);
      const grainCoarse = fbm2D(cx * 150, cy * 150, 101, 3);
      const grainFine = valueNoise2D(cx * 620, cy * 620, 211);
      heights[rowOff + x] = (grainCoarse - 0.5) * 0.00008 + (grainFine - 0.5) * 0.00006;

      let l = 0;
      for (let c = 0; c < creases.length; c++) {
        const k = creases[c]!;
        const along = (cx - k.x0) * k.dx + (cy - k.y0) * k.dy;
        if (along < 0 || along > k.len) continue;
        const across = (cx - k.x0) * k.nx + (cy - k.y0) * k.ny;
        const t = Math.abs(across) / creaseHalfW;
        if (t >= 1) continue;
        // Zero on the line itself and at the flank's outer edge, steepest a third of the way out.
        // Soft stock takes a score a little unevenly along its length.
        const flank = 6.75 * t * (1 - t) * (1 - t) * (0.85 + 0.3 * fbm2D(cx * 9, cy * 9, 57 + c, 2));
        l += Math.sign(across) * flank;
      }
      lean[rowOff + x] = Math.max(-1, Math.min(1, l)) * creaseLean;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  const perMetreU = width / PAPER_WIDTH / 2;
  const perMetreV = height / PAPER_HEIGHT / 2;
  const panelTilt = 0.22;

  for (let y = 0; y < height; y++) {
    const ym = y > 0 ? y - 1 : 0;
    const yp = y < height - 1 ? y + 1 : height - 1;
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x < width - 1 ? x + 1 : width - 1;

      const [cx, cy] = cardXY(x, y);
      const right = cx > CARD_HALF_W ? 1 : 0;
      const bottom = cy > CARD_HALF_H ? 1 : 0;
      // Past the corner fold: nearer the corner than the line from mid-edge to NOSE_FOLD_REACH.
      const ex = (right ? CARD_WIDTH - cx : cx) / NOSE_FOLD_REACH;
      const ey = (bottom ? CARD_HEIGHT - cy : cy) / CARD_HALF_H;
      const corner = ex + ey < 1 ? 4 : 0;
      const tilt = PANEL_TILTS[corner + right * 2 + bottom]!;
      // Which way the surface leans on the card, as (toward +x, toward +y).
      const l = lean[rowOff + x]!;
      const leanX = tilt[0] * panelTilt + l * CARD_TO_KEY[0];
      const leanY = tilt[1] * panelTilt + l * CARD_TO_KEY[1];

      // Card +y is the sheet's +u. Card +x is its -v, and the engine's bitangent runs against v.
      const dx = ((heights[rowOff + xm] ?? 0) - (heights[rowOff + xp] ?? 0)) * perMetreU + leanY;
      const dy = ((heights[yp * width + x] ?? 0) - (heights[ym * width + x] ?? 0)) * perMetreV + leanX;
      const invLen = 1 / Math.hypot(dx, dy, 1.0);

      const idx = (rowOff + x) * 4;
      rgba[idx] = Math.round((dx * invLen * 0.5 + 0.5) * 255);
      rgba[idx + 1] = Math.round((dy * invLen * 0.5 + 0.5) * 255);
      rgba[idx + 2] = Math.round((invLen * 0.5 + 0.5) * 255);
      rgba[idx + 3] = 255;
    }
  }

  return { rgba, width, height };
}

// Distance of the printed rule on the back from the spine.
const RULE_OUT_M = 0.41;

/** Canvas position of the sheet point `down` metres from the nose edge and `out` from the spine. */
function sheetPx(canvas: HTMLCanvasElement, down: number, out: number): readonly [number, number] {
  return [((out + PAPER_HALF_W) / PAPER_WIDTH) * canvas.width, (down / PAPER_HEIGHT) * canvas.height];
}

/**
 * Where a point of the finished wing or keel wall, `out` from the spine and `down` from the nose, lies on the
 * open sheet's collar: the dart fold is a mirror in the leading-edge crease.
 */
function throughDartFold(down: number, out: number): readonly [number, number] {
  const r = Math.hypot(down, out);
  const a = 2 * THETA_2_DEG * DEG2RAD - Math.atan2(out, down);
  return [r * Math.cos(a), r * Math.sin(a)];
}

const EDGE_SHADE_INK = '118, 112, 102';

/**
 * Thickness of the cut edge, painted: the last millimetre and a half of the sheet stays clean, the rim that
 * catches the light, and a soft shade lies just inside it where the cut has pressed the stock down.
 */
function shadeSheetEdges(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, strength: number): void {
  const { width, height } = canvas;
  const band = 0.006;
  const bands: ReadonlyArray<readonly [number, number, number, number, number, number]> = [
    [0, 0, (band / PAPER_WIDTH) * width, 0, (band / PAPER_WIDTH) * width, height],
    [width, 0, width - (band / PAPER_WIDTH) * width, 0, -(band / PAPER_WIDTH) * width, height],
    [0, 0, 0, (band / PAPER_HEIGHT) * height, width, (band / PAPER_HEIGHT) * height],
    [0, height, 0, height - (band / PAPER_HEIGHT) * height, width, -(band / PAPER_HEIGHT) * height],
  ];
  for (const [x0, y0, x1, y1, w, h] of bands) {
    const g = ctx.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, `rgba(${EDGE_SHADE_INK}, 0)`);
    g.addColorStop(0.2, `rgba(${EDGE_SHADE_INK}, 0)`);
    g.addColorStop(0.4, `rgba(${EDGE_SHADE_INK}, ${strength})`);
    g.addColorStop(1, `rgba(${EDGE_SHADE_INK}, 0)`);
    ctx.fillStyle = g;
    ctx.fillRect(x0, y0, w, h);
  }
}

/**
 * What pressing the dart adds to the printed side, drawn over it as the ink fades (transparent elsewhere): the
 * edge shade, and on each wing the soft shadow of the collar's free edge, which lies across it as a step.
 */
export function createPressedSheetCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  shadeSheetEdges(canvas, ctx, 0.3);

  // The collar's free edge is the sheet's side edge between the two nose folds, mirrored onto the wing.
  const reach = 0.012;
  const stepFrom = throughDartFold(PAPER_HALF_W / Math.tan(THETA_1_DEG * DEG2RAD), PAPER_HALF_W);
  const stepTo = throughDartFold(PAPER_HALF_W / Math.tan(THETA_2_DEG * DEG2RAD), PAPER_HALF_W);
  const along = Math.hypot(stepTo[0] - stepFrom[0], stepTo[1] - stepFrom[1]);
  // Unit vector square to the step, toward the tail.
  const tail: readonly [number, number] = [(stepTo[1] - stepFrom[1]) / along, -(stepTo[0] - stepFrom[0]) / along];
  // The step crosses the keel wall first, which is in shade already and needs less, then the wing.
  const hingeSlope = Math.tan(THETA_W_DEG * DEG2RAD);
  const stepSlope = (stepTo[1] - stepFrom[1]) / (stepTo[0] - stepFrom[0]);
  const hingeDown = (stepFrom[1] - stepSlope * stepFrom[0]) / (hingeSlope - stepSlope);
  const stepHinge: readonly [number, number] = [hingeDown, hingeDown * hingeSlope];
  for (const side of [-1, 1] as const) {
    const at = (pt: readonly [number, number], off: number): readonly [number, number] =>
      sheetPx(canvas, pt[0] + tail[0] * off, side * (pt[1] + tail[1] * off));
    for (const [from, to, depth] of [[stepFrom, stepHinge, 0.16], [stepHinge, stepTo, 0.5]] as const) {
      const g = ctx.createLinearGradient(...at(from, 0), ...at(from, reach));
      g.addColorStop(0, `rgba(${EDGE_SHADE_INK}, ${depth})`);
      g.addColorStop(0.3, `rgba(${EDGE_SHADE_INK}, ${depth * 0.4})`);
      g.addColorStop(1, `rgba(${EDGE_SHADE_INK}, 0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(...at(from, 0));
      ctx.lineTo(...at(to, 0));
      ctx.lineTo(...at(to, reach));
      ctx.lineTo(...at(from, reach));
      ctx.closePath();
      ctx.fill();
    }
  }
  return canvas;
}

/**
 * Back of the sheet, in the rig's frame: on the finished plane, the top of both collars. Plain cotton
 * white with one dark blue-grey hairline a side, printed parallel to the long edge like the rules of
 * the form. It is only drawn on the collars, from the nose fold to the leading edge: folded over, it
 * crosses the wing parallel to the step at the collar's rear edge and runs on down the keel wall.
 */
export function createPaperBackCanvas(width = 720, height = 1024): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  ctx.fillStyle = '#fdfdfc';
  ctx.fillRect(0, 0, width, height);

  const img = ctx.getImageData(0, 0, width, height);
  const data = img.data;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const n = (hash2D(x, y, 7331) - 0.5) * 4.0;
      const idx = (y * width + x) * 4;
      data[idx] = Math.max(0, Math.min(255, Math.round(data[idx]! + n)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(data[idx + 1]! + n)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(data[idx + 2]! + n)));
    }
  }
  ctx.putImageData(img, 0, 0);

  const line = (from: readonly [number, number], to: readonly [number, number], side: -1 | 1, ink: string): void => {
    ctx.strokeStyle = ink;
    ctx.beginPath();
    for (const [down, out] of [from, to]) ctx.lineTo(...sheetPx(canvas, down, side * out));
    ctx.stroke();
  };
  ctx.lineCap = 'butt';
  ctx.lineWidth = Math.max(1.4, width * 0.0014);

  for (const side of [-1, 1] as const) {
    line(
      [RULE_OUT_M / Math.tan(THETA_1_DEG * DEG2RAD), RULE_OUT_M],
      [RULE_OUT_M / Math.tan(THETA_2_DEG * DEG2RAD), RULE_OUT_M],
      side,
      '#5b6680',
    );
  }
  shadeSheetEdges(canvas, ctx, 0.3);

  return canvas;
}

/**
 * Top of the SEND disc: royal blue with a thin outline paper-plane glyph and a small tracked
 * label. The disc is too thin for its rounded shoulder to show from straight above, so the
 * shoulder is painted, faintly, as on a matte sticker: a rim a little lighter at the upper left
 * and a little darker at the lower right. `SEND_BUTTON_ALBEDO` is darker than the (35, 85, 215) it has to read as on screen
 * because the scene is exposed for white paper; it was set by measuring the rendered disc.
 */
const SEND_BUTTON_ALBEDO = '#2f4db8';

export function createSendButtonTopTexture(size = 512): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  ctx.fillStyle = SEND_BUTTON_ALBEDO;
  ctx.fillRect(0, 0, size, size);

  // Shoulder: a soft ring just inside the edge, light toward the key and dark away from it,
  // and a faint lift of the whole face toward the same side.
  const mid = size * 0.5;
  const face = ctx.createRadialGradient(mid * 0.72, mid * 0.72, 0, mid, mid, mid);
  face.addColorStop(0, 'rgba(255, 255, 255, 0.07)');
  face.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = face;
  ctx.fillRect(0, 0, size, size);
  const rim = ctx.createLinearGradient(size * 0.15, size * 0.15, size * 0.85, size * 0.85);
  rim.addColorStop(0, 'rgba(255, 255, 255, 0.2)');
  rim.addColorStop(0.45, 'rgba(255, 255, 255, 0.02)');
  rim.addColorStop(0.6, 'rgba(4, 10, 60, 0.03)');
  rim.addColorStop(1, 'rgba(4, 10, 60, 0.26)');
  ctx.save();
  ctx.filter = `blur(${(size * 0.012).toFixed(1)}px)`;
  ctx.strokeStyle = rim;
  ctx.lineWidth = size * 0.045;
  ctx.beginPath();
  ctx.arc(mid, mid, size * 0.474, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // The "send" icon from Feather, https://github.com/feathericons/feather. Copyright (c) 2013-2023 Cole Bemis, MIT License (same terms as LICENSE).
  // Outline glyph on a 24-unit grid: a dart with the fold line from nose to notch.
  const unit = size * 0.0118;
  const ox = size * 0.5 - 12 * unit;
  const oy = size * 0.405 - 12 * unit;
  const pt = (x: number, y: number): readonly [number, number] => [ox + x * unit, oy + y * unit];
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = size * 0.017;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(...pt(22, 2));
  ctx.lineTo(...pt(15, 22));
  ctx.lineTo(...pt(11, 13));
  ctx.lineTo(...pt(2, 9));
  ctx.closePath();
  ctx.moveTo(...pt(22, 2));
  ctx.lineTo(...pt(11, 13));
  ctx.stroke();

  const fontSize = Math.round(size * 0.108);
  ctx.font = `600 ${fontSize}px Inter, "Segoe UI", system-ui, -apple-system, sans-serif`;
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  const label = 'SEND';
  const tracking = size * 0.02;
  let totalW = -tracking;
  for (const ch of label) totalW += ctx.measureText(ch).width + tracking;
  let cursor = size * 0.5 - totalW * 0.5;
  for (const ch of label) {
    ctx.fillText(ch, cursor, size * 0.715);
    cursor += ctx.measureText(ch).width + tracking;
  }

  return canvas;
}

/** sRGB value of a 0.80 linear albedo, a touch warm: white paper reflects about 80 % of the light. */
const PAPER_ALBEDO = '#e8e7e5';

// Normal map strength while the card's old folds still show. They were pressed from the front; on
// the back they are only a faint ridge.
export const FRONT_RELIEF = 1.0;
export const BACK_RELIEF = 0.3;

export function createPaperFrontMaterial(
  baseColorCanvas: HTMLCanvasElement,
  normalTexture: RgbaTextureData,
): MaterialInput {
  return {
    id: 'origami-paper-front-mat',
    alphaMode: 'OPAQUE',
    doubleSided: false,
    color: PAPER_ALBEDO,
    // Uncoated stock: no sheen and almost no specular, which would otherwise veil the ink in
    // grey wherever the sheet is seen at a grazing angle during the fold.
    roughness: 0.95,
    metallic: 0,
    specularFactor: 0.02,
    baseColorTexture: baseColorCanvas,
    normalTexture,
    normalStrength: FRONT_RELIEF,
    wrapS: 'clamp',
    wrapT: 'clamp',
  };
}

export function createPaperBackMaterial(
  backCottonCanvas: HTMLCanvasElement,
  normalTexture: RgbaTextureData,
): MaterialInput {
  return {
    id: 'origami-paper-back-mat',
    alphaMode: 'OPAQUE',
    doubleSided: false,
    color: PAPER_ALBEDO,
    roughness: 0.95,
    metallic: 0,
    specularFactor: 0.02,
    baseColorTexture: backCottonCanvas,
    normalTexture,
    normalStrength: BACK_RELIEF,
    wrapS: 'clamp',
    wrapT: 'clamp',
  };
}

/**
 * The backdrop glows instead of being lit: black to every light, with an emission that comes out of
 * the tone curve at a warm 246, the white of the lit paper. An unlit colour tops out at 240 here,
 * and lit by the set's lights the cove between table and wall showed as a band of its own tone.
 */
export function createCycloramaMaterial(): MaterialInput {
  return {
    id: 'origami-cyclorama-mat',
    alphaMode: 'OPAQUE',
    color: '#000000',
    roughness: 1,
    specularFactor: 0,
    emissive: '#fffffa',
    emissiveIntensity: 1.12,
  };
}

/** Vertex-coloured veil over the backdrop: its fall-off of light (see `createStudioCycloramaMesh`). */
export function createCycloramaVeilMaterial(id = 'origami-cyclorama-veil-mat', opacity = 1): MaterialInput {
  return {
    id,
    alphaMode: 'BLEND',
    blending: 'normal',
    opacity,
    unlit: true,
    depthTest: true,
    depthWrite: false,
    color: '#ffffff',
  };
}

/** Unlit alpha decal that lays a pre-blurred shadow canvas on the table or the card. */
export function createShadowDecalMaterial(id: string, shadowCanvas: HTMLCanvasElement): MaterialInput {
  return {
    id,
    alphaMode: 'BLEND',
    blending: 'normal',
    opacity: 1.0,
    unlit: true,
    doubleSided: false,
    depthTest: true,
    depthWrite: false,
    color: '#ffffff',
    baseColorTexture: shadowCanvas,
    wrapS: 'clamp',
    wrapT: 'clamp',
  };
}

export function createSendButtonMaterial(topTexture: HTMLCanvasElement): MaterialInput {
  return {
    id: 'origami-send-btn-mat',
    alphaMode: 'OPAQUE',
    color: '#ffffff',
    // Fully matte: any highlight would lift the flat blue toward lavender.
    roughness: 1.0,
    metallic: 0.0,
    specularFactor: 0.0,
    baseColorTexture: topTexture,
    wrapS: 'clamp',
    wrapT: 'clamp',
  };
}

/**
 * Silk: unlit and untextured. Dye and opacity are streamed per vertex, and the veils are laid
 * over one another with ordinary alpha, so a gold thread over blue cloth stays gold.
 */
export function createRibbonMaterial(id: string): MaterialInput {
  return {
    id,
    alphaMode: 'BLEND',
    blending: 'normal',
    unlit: true,
    doubleSided: true,
    depthTest: true,
    depthWrite: false,
    color: '#ffffff',
  };
}
