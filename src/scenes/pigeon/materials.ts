import { createPRNG, defineMaterial, type Expr, type MaterialDesc, type MaterialInput, type TextureInput } from '@gelatin/engine';
import { createBlankPaperCanvas, parchmentInset } from '../../core/paper-texture';
import { breathe } from '../../core/viewer-util';
import { COAT_LENGTH, PLUMAGE_SHEET_GREY, WING_PLAN, collarAt, WING_SHEET_RECT, farWingEdge, nearWingEdge, pl, shieldFold, smoothCurve, wingChordAt, wingFeatherPoint, type Curve, type WingFeather } from './pigeon-rig';
import { SCROLL_SHEET_HEIGHT, SCROLL_SHEET_WIDTH } from './scroll-geom';

export interface RgbaTexture {
  rgba: Uint8Array;
  width: number;
  height: number;
}

export interface WindowCookies {
  wallWashCookie: RgbaTexture;
  cornerWashCookie: RgbaTexture;
  deskSunCookie: RgbaTexture;
  idleBeamCookie: RgbaTexture;
}

export interface PigeonMaterials {
  desk: MaterialDesc;
  wall: MaterialInput;
  floor: MaterialDesc;
  wallRight: MaterialInput;
  wispProfile: HTMLCanvasElement;
  parchmentFront: MaterialInput;
  parchmentBack: MaterialInput;
  parchmentBolster: MaterialInput;
  parchmentEndCap: MaterialInput;
  walnut: MaterialInput;
  brass: MaterialInput;
  waxSealBase: MaterialInput;
  waxSealText: MaterialInput;
  sealShadow: MaterialInput;
  silkRibbon: MaterialInput;
  pigeonCoat: MaterialInput;
  pigeonShield: MaterialInput;
  pigeonDown: MaterialInput;
  pigeonWing: MaterialInput;
  pigeonUnderwing: MaterialInput;
  pigeonTail: MaterialInput;
  pigeonBill: MaterialInput;
  pigeonCere: MaterialInput;
  pigeonEyeRing: MaterialInput;
  pigeonEye: MaterialInput;
  pigeonLeg: MaterialInput;
  leatherBand: MaterialInput;
  downyFeather: MaterialInput;
  featherShadow: MaterialInput;
  blankPaperCanvas: HTMLCanvasElement;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function makeTiledNoise2D(seed: number, gridSize: number): (u: number, v: number) => number {
  const rng = createPRNG(seed);
  const g = new Float32Array(gridSize * gridSize);
  for (let i = 0; i < g.length; i++) g[i] = rng.next();
  return (u: number, v: number): number => {
    const x = (((u % 1) + 1) % 1) * gridSize;
    const y = (((v % 1) + 1) % 1) * gridSize;
    const x0 = Math.floor(x) % gridSize;
    const y0 = Math.floor(y) % gridSize;
    const x1 = (x0 + 1) % gridSize;
    const y1 = (y0 + 1) % gridSize;
    const fx = x - Math.floor(x);
    const fy = y - Math.floor(y);
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const n00 = g[y0 * gridSize + x0] ?? 0;
    const n10 = g[y0 * gridSize + x1] ?? 0;
    const n01 = g[y1 * gridSize + x0] ?? 0;
    const n11 = g[y1 * gridSize + x1] ?? 0;
    return lerp(lerp(n00, n10, sx), lerp(n01, n11, sx), sy);
  };
}

function makeTiledFbm(seed: number, baseGrid: number, octaves: number): (u: number, v: number) => number {
  const layers: Array<(u: number, v: number) => number> = [];
  for (let o = 0; o < octaves; o++) {
    layers.push(makeTiledNoise2D(seed + o * 977, baseGrid * (1 << o)));
  }
  return (u: number, v: number): number => {
    let sum = 0;
    let amp = 0.5;
    let norm = 0;
    for (let o = 0; o < layers.length; o++) {
      sum += layers[o]!(u, v) * amp;
      norm += amp;
      amp *= 0.5;
    }
    return sum / norm;
  };
}

function heightToNormalXY(
  height: Float32Array,
  width: number,
  heightPx: number,
  strength: number,
  wrapX = true,
  wrapY = true,
): RgbaTexture {
  const rgba = new Uint8Array(width * heightPx * 4);
  const sample = (x: number, y: number): number => {
    const xi = wrapX ? ((x % width) + width) % width : Math.max(0, Math.min(width - 1, x));
    const yi = wrapY ? ((y % heightPx) + heightPx) % heightPx : Math.max(0, Math.min(heightPx - 1, y));
    return height[yi * width + xi] ?? 0;
  };
  for (let y = 0; y < heightPx; y++) {
    for (let x = 0; x < width; x++) {
      const hL = sample(x - 1, y);
      const hR = sample(x + 1, y);
      const hU = sample(x, y - 1);
      const hD = sample(x, y + 1);
      const dx = (hL - hR) * strength;
      const dy = (hU - hD) * strength;
      const dz = 1.0;
      const inv = 1 / Math.hypot(dx, dy, dz);
      const o = (y * width + x) * 4;
      rgba[o] = Math.round((dx * inv * 0.5 + 0.5) * 255);
      rgba[o + 1] = Math.round((dy * inv * 0.5 + 0.5) * 255);
      rgba[o + 2] = Math.round((dz * inv * 0.5 + 0.5) * 255);
      rgba[o + 3] = 255;
    }
  }
  return { rgba, width, height: heightPx };
}

function heightToNormal(
  height: Float32Array,
  width: number,
  heightPx: number,
  strength: number,
  wrap = true,
): RgbaTexture {
  return heightToNormalXY(height, width, heightPx, strength, wrap, wrap);
}

// ---------------------------------------------------------------------------
// STUDIO DESK, WALLS & ARCHITECTURAL MORNING WINDOW SUNBEAMS
// ---------------------------------------------------------------------------

function createWallNormal(): RgbaTexture {
  const w = 256;
  const h = 256;
  const fbm = makeTiledFbm(2027, 8, 4);
  const height = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      height[y * w + x] = fbm(x / w, y / h);
    }
  }
  return heightToNormal(height, w, h, 0.26, true);
}

/** Soft-edged band: 1 within `half` of zero, 0 beyond it, eased over `edge` either side of the limit. */
const softBand = (d: number, half: number, edge: number): number => 1 - smoothstep(half - edge, half + edge, Math.abs(d));

/**
 * Cookie for the wall wash, which faces the back wall square on, so this is the picture on the
 * wall. It is laid out in metres on the wall (`x` to the right, `y` up from the desk top), which
 * the lamp's cone covers `WALL_WASH_SPAN` across, centred on `WALL_WASH_CENTRE`.
 *
 * One broad pane of window light: its left edge slants up to the right, its right edge is steeper
 * and wider, and the shades of two glazing bars cross inside it, far too soft to draw a line. The
 * shade round it is lifted a little, more towards the window. Beside the corner a few thin shafts
 * fall from the upper right.
 */
const WALL_WASH_CENTRE: readonly [number, number] = [0.4, 0.9];
const WALL_WASH_SPAN = 4.4;
function createWallWashCookie(): RgbaTexture {
  const w = 256;
  const h = 256;
  const rgba = new Uint8Array(w * h * 4);
  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      const u = px / w - 0.5;
      const v = py / h - 0.5;
      const x = WALL_WASH_CENTRE[0] + u * WALL_WASH_SPAN;
      const y = WALL_WASH_CENTRE[1] - v * WALL_WASH_SPAN;
      // Distance to the right of the pane's slanted left edge.
      const fromLeft = (x + 0.34) * 0.602 - (y - 0.06) * 0.799;
      const pane = smoothstep(-0.2, 0.2, fromLeft) * (1 - smoothstep(0.5, 1.0, x - 0.2 * y));
      const bars = (1 - 0.16 * softBand(fromLeft - 0.42, 0.03, 0.06)) * (1 - 0.12 * softBand(x + 0.6 * y - 0.72, 0.025, 0.05));
      const lift = 0.2 + (0.22 * smoothstep(-0.9, 0.3, x) + 0.14 * smoothstep(0.6, 1.2, x)) * (0.7 + 0.3 * smoothstep(0, 0.5, y));
      const along = x - 0.55 * y;
      const shafts =
        (softBand(along - 0.98, 0.03, 0.03) + 0.7 * softBand(along - 1.12, 0.018, 0.025) + 0.8 * softBand(along - 1.25, 0.024, 0.03)) *
        smoothstep(0.1, 0.7, y) *
        smoothstep(0.9, 1.05, x);
      const light = Math.min(1, lift + (0.96 - lift) * pane * bars + 0.26 * shafts);
      // Fade to nothing at the rim so the cone has no edge.
      const rim = 1 - smoothstep(0.34, 0.5, Math.hypot(u, v));
      const o = (py * w + px) * 4;
      rgba[o] = rgba[o + 1] = rgba[o + 2] = Math.round(light * rim * 255);
      rgba[o + 3] = 255;
    }
  }
  return { rgba, width: w, height: h };
}

/**
 * Cookie for the lamp on the right wall: bright where the wall meets the ceiling side of the frame
 * and gone by the desk top, so the corner darkens downwards. `v` runs down the wall; the lamp's
 * axis meets it `CORNER_WASH_HEIGHT` above the desk and its cone covers `CORNER_WASH_SPAN`.
 */
const CORNER_WASH_HEIGHT = 1.0;
const CORNER_WASH_SPAN = 4.15;
function createCornerWashCookie(): RgbaTexture {
  const w = 16;
  const h = 256;
  const rgba = new Uint8Array(w * h * 4);
  for (let py = 0; py < h; py++) {
    const y = CORNER_WASH_HEIGHT - (py / h - 0.5) * CORNER_WASH_SPAN;
    const level = Math.round(255 * lerp(0.45, 1, smoothstep(-0.15, 1.3, y)));
    for (let px = 0; px < w; px++) {
      const o = (py * w + px) * 4;
      rgba[o] = rgba[o + 1] = rgba[o + 2] = level;
      rgba[o + 3] = 255;
    }
  }
  return { rgba, width: w, height: h };
}

/**
 * Cookie of the lamp that stands in for the sun through the window in the room views. The lamp
 * looks down the sun's path, so on the desk this picture is stretched towards the camera. `u` runs
 * along the window, `v` down it: four panes of light with a wide, soft-edged frame, the way a
 * glazing bar far from the desk throws no line, only a dip in the light.
 */
function createDeskSunCookie(): RgbaTexture {
  const w = 512;
  const h = 512;
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = x / w - 0.5;
      const v = y / h - 0.5;
      const opening = softBand(u + 0.02, 0.3, 0.06) * softBand(v, 0.33, 0.065);
      const mullion = 1 - 0.3 * softBand(u + 0.05, 0.022, 0.03);
      const transom = 1 - 0.3 * softBand(v + 0.04, 0.02, 0.03);
      const o = (y * w + x) * 4;
      rgba[o] = rgba[o + 1] = rgba[o + 2] = Math.round(opening * mullion * transom * 255);
      rgba[o + 3] = 255;
    }
  }
  return { rgba, width: w, height: h };
}

/**
 * Cookie of the idle lamp, which shines straight down on the form. It is laid out in the pixels of
 * the idle view at 1280 x 720 (`IDLE_BEAM_SPAN` of them across the cookie): one broad beam of
 * window light from the upper left to the lower right, between a shaded lower left and a shaded
 * upper right, with the shade of one glazing bar inside it that fades out over the sheet. The
 * edges fan a little, as beams from a near window do.
 *
 * The lamp shines down along `IDLE_BEAM_TRAVEL`, leaning 28 degrees towards the lower right of the
 * frame: from straight overhead it mirrors in everything glossy under the camera. The engine lays
 * the cookie's `u` square to that lean and its `v` back along it, where the lean stretches it.
 */
export const IDLE_BEAM_TRAVEL: readonly [number, number, number] = [0.4, -0.883, 0.249];
const IDLE_BEAM_SPAN = 1928;
function createIdleBeamCookie(): RgbaTexture {
  // Large for what it shows: its slow gradients step visibly at a smaller size.
  const w = 1024;
  const h = 1024;
  const rgba = new Uint8Array(w * h * 4);
  // Signed distance from the line a -> b, positive on its upper right, and the distance along it.
  const line = (ax: number, ay: number, bx: number, by: number): ((x: number, y: number) => [number, number]) => {
    const l = Math.hypot(bx - ax, by - ay);
    const dx = (bx - ax) / l;
    const dy = (by - ay) / l;
    return (x, y) => [(x - ax) * dy - (y - ay) * dx, (x - ax) * dx + (y - ay) * dy];
  };
  const leanLength = Math.hypot(IDLE_BEAM_TRAVEL[0], IDLE_BEAM_TRAVEL[2]);
  const leanX = IDLE_BEAM_TRAVEL[0] / leanLength;
  const leanZ = IDLE_BEAM_TRAVEL[2] / leanLength;
  const lower = line(0, 150, 640, 700);
  const upper = line(650, 70, 1280, 400);
  const bar = line(280, 70, 700, 320);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = x / w - 0.5;
      const v = y / h - 0.5;
      const ou = u * IDLE_BEAM_SPAN;
      const ov = (v * IDLE_BEAM_SPAN) / -IDLE_BEAM_TRAVEL[1];
      const px = 640 - ou * leanZ - ov * leanX;
      const py = 360 + ou * leanX - ov * leanZ;
      const beam = smoothstep(-55, 55, lower(px, py)[0]) * (1 - smoothstep(-80, 80, upper(px, py)[0]));
      const [across, along] = bar(px, py);
      const barShade = (1 - smoothstep(14, 52, Math.abs(across))) * (1 - smoothstep(260, 560, along));
      const rim = 1 - smoothstep(0.4, 0.5, Math.hypot(u, v));
      const o = (y * w + x) * 4;
      rgba[o] = rgba[o + 1] = rgba[o + 2] = Math.round(beam * (1 - 0.7 * barShade) * rim * 255);
      rgba[o + 3] = 255;
    }
  }
  return { rgba, width: w, height: h };
}

/**
 * Shadow casters the desk top draws, by group and how many primitives each may use: the bird (two
 * for the body, three a wing, one for the tail) and the two rollers (paper and both ends).
 */
export const DESK_SHADOW_GROUPS = { bird: 9, rollA: 3, rollB: 3 } as const;

/**
 * Blonde oak for the table, all computed from the world position, so nothing is stored in a
 * texture that block compression could blotch. The grain is straight and runs along the table (X).
 *
 * The top also draws its own shadows. The engine's sun shadow has the true, nearly hard edge of
 * the sun, where the mockups have the wide, pale shadows of a window; so the top receives no sun
 * shadow and shades itself. The scene sets the casters every frame, already thrown onto the desk:
 * each is a segment `(x0, z0, x1, z1)` with a radius at either end (`<name>r`), and the casters of
 * a group merge into one shape with one `(strength, softness)`. The sheet is a rectangle.
 * The rails and legs under the top are in its shade: darker and warmer.
 */
function createDeskMaterial(): MaterialDesc {
  return defineMaterial(
    ({ pos, vec2, vec3, float, smoothstep, uniform }) => {
      const tint = uniform('tint', [0.8, 0.72, 0.6]);
      const grainAmount = uniform('grain', 1);
      const shadowDir = uniform('shadowDir', [0, 0]);
      const sheet = uniform('sheet', [0, 0, 0, 0]);
      const sheetShade = uniform('sheetShade', 0);

      const q = vec2(pos.x, pos.z);
      const one = float(1);

      // Grain: fine lines, wider streaks and slow bands, all long in X and wandering a little.
      // Each fades out before its lines get thinner than a pixel.
      const zc = pos.z.add(vec2(pos.x.mul(1.3), pos.z.mul(5)).noise2D().sub(0.5).mul(0.012));
      const pxZ = zc.fwidth();
      const lines = (alongFreq: number, acrossFreq: number, salt: number): Expr =>
        vec2(pos.x.mul(alongFreq).add(salt), zc.mul(acrossFreq))
          .noise2D()
          .sub(0.5)
          .mul(one.sub(smoothstep(0.4, 1.1, pxZ.mul(acrossFreq))));
      const grain = lines(2.6, 430, 3.1).mul(0.13).add(lines(1.2, 120, 7.7).mul(0.12)).add(lines(0.5, 24, 1.9).mul(0.06)).mul(grainAmount);
      const tone = one.add(grain);
      // Darker grain is also warmer.
      const wood = vec3(tone, tone.pow(1.25), tone.pow(1.7));

      const group = (name: string, count: number): Expr => {
        const look = uniform(`${name}Look`, [0, 0.03]);
        let dist: Expr | null = null;
        for (let i = 0; i < count; i++) {
          const seg = uniform(`${name}${i}`, [0, 0, 0, 0]);
          const radii = uniform(`${name}${i}r`, [-9, -9]);
          const a = vec2(seg.x, seg.y);
          const ab = vec2(seg.z, seg.w).sub(a);
          const aq = q.sub(a);
          const t = aq.dot(ab).div(ab.dot(ab).max(1e-6)).clamp(0, 1);
          const d = aq.sub(ab.mul(t)).length().sub(radii.x.mix(radii.y, t));
          dist = dist ? dist.min(d) : d;
        }
        return one.sub(smoothstep(look.y.neg(), look.y, dist!)).mul(look.x);
      };
      const sheetCentre = vec2(sheet.x.add(sheet.z), sheet.y.add(sheet.w)).mul(0.5).add(shadowDir.mul(0.02));
      const sheetHalf = vec2(sheet.z.sub(sheet.x), sheet.w.sub(sheet.y)).mul(0.5);
      const outside = q.sub(sheetCentre).abs().sub(sheetHalf);
      const sheetDist = outside.max(0).length().add(outside.x.max(outside.y).min(0));
      const sheetShadow = one.sub(smoothstep(-0.02, 0.035, sheetDist)).mul(sheetShade);

      let lit: Expr = one.sub(sheetShadow);
      for (const [name, count] of Object.entries(DESK_SHADOW_GROUPS)) lit = lit.mul(one.sub(group(name, count)));
      // Only the top is shaded; the rails and legs under it keep the plain wood.
      const onTop = smoothstep(-0.012, -0.004, pos.y);
      const shade = one.sub(one.sub(lit).mul(onTop));
      // Shadows keep a little more red than blue: the shade is lit by the warm room.
      const shadeColour = vec3(shade.pow(0.9), shade, shade.pow(1.12));
      const under = one.sub(smoothstep(-0.05, -0.043, pos.y));
      const underColour = vec3(1, 1, 1).mix(vec3(0.5, 0.36, 0.24), under);

      return {
        color: tint.mul(wood).mul(shadeColour).mul(underColour),
        roughness: float(0.52).sub(grain.mul(0.6)),
        metallic: 0,
        specular: 0.4,
      };
    },
    { id: 'pigeon-desk' },
  );
}

/**
 * Floor boards: dark in the shade under the table and lighter out in the room. A floor dark all
 * over cuts a hard corner into the frame while the camera comes down.
 */
function createFloorMaterial(): MaterialDesc {
  return defineMaterial(
    ({ pos, vec2, vec3, smoothstep, uniform }) => {
      const tableEnd = uniform('tableEnd', [0.8, 0.51]);
      const beyond = vec2(pos.x, pos.z).sub(tableEnd).max(0).length();
      return {
        color: vec3(0.085, 0.052, 0.03).mix(vec3(0.42, 0.34, 0.25), smoothstep(0.05, 1.1, beyond)),
        roughness: 0.7,
        metallic: 0,
      };
    },
    { id: 'pigeon-floor' },
  );
}

function makeOffscreenCanvas(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  // Kept in memory: reading one back from the graphics card waits for the shaders it is compiling.
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Failed to acquire 2D canvas context');
  return { canvas, ctx };
}

/**
 * Cross-section of a breeze wisp: a fine pale thread inside a wide golden glow that fades to
 * nothing at both edges. It carries colour and cover, premultiplied, because the threads are laid
 * over the wall and not added to it: added light only bleaches a wall the sun is already on.
 */
function createWispProfile(): HTMLCanvasElement {
  const { canvas, ctx } = makeOffscreenCanvas(8, 128);
  const image = ctx.createImageData(8, 128);
  for (let y = 0; y < 128; y++) {
    const d = Math.abs((y + 0.5) / 128 - 0.5) * 2;
    const core = Math.exp(-Math.pow(d / 0.2, 2));
    const cover = Math.min(1, 0.8 * core + 0.55 * Math.pow(1 - d, 1.5));
    for (let x = 0; x < 8; x++) {
      const o = (y * 8 + x) * 4;
      image.data[o] = lerp(240, 255, core) * cover;
      image.data[o + 1] = lerp(176, 224, core) * cover;
      image.data[o + 2] = lerp(84, 156, core) * cover;
      image.data[o + 3] = 255 * cover;
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

// ---------------------------------------------------------------------------
// PARCHMENT, WALNUT, BRASS, WAX SEAL & SILK RIBBON
// ---------------------------------------------------------------------------

async function createParchmentNormal(): Promise<RgbaTexture> {
  const w = 512;
  const h = 512;
  const fbmLow = makeTiledFbm(3011, 8, 3);
  const fbmTooth = makeTiledFbm(3083, 32, 3);
  const height = new Float32Array(w * h);

  for (let y = 0; y < h; y++) {
    if (y % 256 === 0) await breathe();
    const v = y / h;
    for (let x = 0; x < w; x++) {
      const u = x / w;
      const tooth = fbmTooth(u, v);
      const wave = fbmLow(u, v);
      const laid = Math.sin(v * 96 * Math.PI * 2) * 0.04;
      height[y * w + x] = tooth * 0.55 + wave * 0.45 + laid;
    }
  }
  await breathe();
  return heightToNormal(height, w, h, 0.72, true);
}

/** Outside of the sheet: plain rag paper, toned along the torn edges and cut by the same tear line as the front. */
export function createParchmentBackAlbedo(): RgbaTexture {
  const w = 1024;
  const h = 1024;
  const rgba = new Uint8Array(w * h * 4);
  const fbm = makeTiledFbm(3313, 6, 4);
  const fine = makeTiledFbm(3371, 24, 2);
  const aspect = SCROLL_SHEET_HEIGHT / SCROLL_SHEET_WIDTH;

  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / h;
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w;
      const inset = parchmentInset(u, v, aspect);
      // Age: broad foxed patches on top of the fibre tone.
      const warm = (fbm(u, v) * 0.65 + fine(u, v) * 0.35) * (1 - 0.75 * Math.pow(fbm(u * 0.5 + 0.31, v * 0.5 + 0.67), 2.4));
      // Handling stain: deepest at the tear, fading out over an uneven width with no inner line.
      const reach = 0.02 + 0.05 * fbm(u * 2 + 0.37, v * 2 + 0.11);
      const edgeAmt = Math.pow(clamp01(1 - inset / reach), 2) * 0.6;
      const o = (y * w + x) * 4;
      rgba[o] = Math.round(lerp(lerp(231, 249, warm), 200, edgeAmt));
      rgba[o + 1] = Math.round(lerp(lerp(216, 240, warm), 170, edgeAmt));
      rgba[o + 2] = Math.round(lerp(lerp(188, 221, warm), 126, edgeAmt));
      rgba[o + 3] = Math.round(clamp01(inset * w + 0.5) * 255);
    }
  }
  return { rgba, width: w, height: h };
}

/** Plain rag paper for the bolster the sheet is wound on, with long fibres lying along the roll (U). */
function createBolsterAlbedo(): RgbaTexture {
  const w = 256;
  const h = 256;
  const rgba = new Uint8Array(w * h * 4);
  const fbm = makeTiledFbm(3413, 6, 3);
  const fibre = makeTiledFbm(3457, 8, 3);
  for (let i = 0; i < w * h; i++) {
    const u = (i % w) / w;
    const v = Math.floor(i / w) / h;
    const warm = fbm(u, v) * 0.6 + fibre(u, v * 6) * 0.4;
    rgba[i * 4] = Math.round(lerp(238, 250, warm));
    rgba[i * 4 + 1] = Math.round(lerp(229, 243, warm));
    rgba[i * 4 + 2] = Math.round(lerp(207, 225, warm));
    rgba[i * 4 + 3] = 255;
  }
  return { rgba, width: w, height: h };
}

/**
 * Soft creases left in the roller's paper by rolling it by hand: long, shallow folds that run along
 * the roll (the material repeats `u` four times along it, so they are drawn short in `u` here).
 */
function createBolsterNormal(): RgbaTexture {
  const w = 256;
  const h = 256;
  const fold = makeTiledFbm(3491, 3, 2);
  const swell = makeTiledFbm(3517, 2, 2);
  const height = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = x / w;
      const v = y / h;
      const ridge = 1 - Math.abs(2 * fold(u, v * 5) - 1);
      height[y * w + x] = ridge * ridge * ridge * 0.55 + swell(u, v) * 0.45;
    }
  }
  return heightToNormal(height, w, h, 0.9, true);
}

function createParchmentEndCapTextures(): { albedo: RgbaTexture; normal: RgbaTexture } {
  const w = 256;
  const h = 256;
  const rgba = new Uint8Array(w * h * 4);
  const height = new Float32Array(w * h);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (x / (w - 1)) * 2 - 1;
      const dy = (y / (h - 1)) * 2 - 1;
      const r = Math.hypot(dx, dy);
      const ang = Math.atan2(dy, dx);
      const spiral = r * 7.2 + ang / (Math.PI * 2);
      const frac = ((spiral % 1) + 1) % 1;
      const groove = smoothstep(0.0, 0.18, frac) * (1 - smoothstep(0.84, 1.0, frac));
      const coreDark = smoothstep(0.18, 0.34, r);
      const shade = (0.38 + 0.62 * groove) * (0.46 + 0.54 * coreDark);

      height[y * w + x] = groove * coreDark;

      const o = (y * w + x) * 4;
      rgba[o] = Math.round(234 * shade);
      rgba[o + 1] = Math.round(215 * shade);
      rgba[o + 2] = Math.round(180 * shade);
      rgba[o + 3] = 255;
    }
  }

  return {
    albedo: { rgba, width: w, height: h },
    normal: heightToNormal(height, w, h, 2.2, false),
  };
}

/** Dark walnut with straight, fine grain. U runs round the turned disc, V across it. */
function createWalnutTextures(): { albedo: RgbaTexture; normal: RgbaTexture } {
  const w = 256;
  const h = 256;
  const rgba = new Uint8Array(w * h * 4);
  const height = new Float32Array(w * h);
  const streak = makeTiledFbm(4127, 2, 3);
  const pores = makeTiledFbm(4177, 8, 2);

  for (let y = 0; y < h; y++) {
    const v = y / h;
    for (let x = 0; x < w; x++) {
      const u = x / w;
      const tone = streak(u, v * 12) * 0.7 + pores(u * 2, v * 10) * 0.3;
      height[y * w + x] = tone;
      // Stretched about the middle so the figure reads at the size of a disc.
      const grainTone = clamp01(0.5 + (tone - 0.5) * 1.8);
      const o = (y * w + x) * 4;
      rgba[o] = Math.round(lerp(44, 100, grainTone));
      rgba[o + 1] = Math.round(lerp(28, 63, grainTone));
      rgba[o + 2] = Math.round(lerp(19, 41, grainTone));
      rgba[o + 3] = 255;
    }
  }
  return {
    albedo: { rgba, width: w, height: h },
    normal: heightToNormal(height, w, h, 0.5, true),
  };
}

/** Antique satin brass: even colour, with the fine concentric scratches a lathe leaves as roughness rings. */
function createBrassTextures(): { albedo: RgbaTexture; orm: RgbaTexture } {
  const w = 64;
  const h = 256;
  const rgba = new Uint8Array(w * h * 4);
  const orm = new Uint8Array(w * h * 4);
  const rng = createPRNG(4909);
  for (let y = 0; y < h; y++) {
    const ring = rng.next();
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      rgba[o] = Math.round(lerp(170, 184, ring));
      rgba[o + 1] = Math.round(lerp(136, 149, ring));
      rgba[o + 2] = Math.round(lerp(80, 92, ring));
      rgba[o + 3] = 255;
      orm[o] = 255;
      orm[o + 1] = Math.round(lerp(0.64, 0.82, ring) * 255);
      orm[o + 2] = 255;
      orm[o + 3] = 255;
    }
  }
  return {
    albedo: { rgba, width: w, height: h },
    orm: { rgba: orm, width: w, height: h },
  };
}

/**
 * Relief of the seal, laid once across its whole width (`u` to the right, `v` down the page): the
 * die's two thin rings just inside the rim, a dove above the word and a laurel under it, all a
 * little proud of the field, over the fine unevenness of poured wax. Painted as a height field;
 * shapes are in pixels of a 512 square whose centre is the seal's.
 */
function createWaxNormal(): RgbaTexture {
  const S = 512;
  const { ctx } = makeOffscreenCanvas(S, S);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, S, S);
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = '#fff';
  ctx.lineCap = 'round';

  // Dove flying left with both wings raised: outline in (x, up) about its own centre.
  const dove: Array<[number, number]> = [
    [-10.5, 0.8], [-8.6, 2.6], [-6.0, 3.0], [-4.2, 4.6], [-3.2, 9.0], [-0.5, 13.0], [1.4, 9.5], [1.6, 6.2],
    [2.8, 5.4], [4.6, 9.6], [7.6, 12.0], [7.4, 8.4], [6.0, 4.6], [6.2, 3.0], [9.0, 3.2], [12.0, 4.6],
    [11.0, 2.4], [12.4, 0.4], [8.0, -0.6], [3.5, -2.6], [-2.0, -3.0], [-6.5, -1.6], [-8.6, 0.2],
  ];
  ctx.beginPath();
  dove.forEach(([x, up], i) => (i === 0 ? ctx.moveTo(254 + x * 4.6, 208 - up * 4.6) : ctx.lineTo(254 + x * 4.6, 208 - up * 4.6)));
  ctx.closePath();
  ctx.fill();

  // Laurel: two sprigs rising from the bottom centre, each a stem with paired leaves.
  const stem = 96;
  for (const side of [-1, 1]) {
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.arc(256, 256, stem, Math.PI * 0.5 + side * 0.08, Math.PI * 0.5 + side * 1.12, side < 0);
    ctx.stroke();
    for (let k = 0; k < 4; k++) {
      const a = Math.PI * 0.5 + side * (0.2 + k * 0.27);
      const tangent = a + side * Math.PI * 0.5;
      for (const [out, lean, length] of [[12, -0.6, 22], [-10, 0.55, 17]] as const) {
        ctx.beginPath();
        ctx.ellipse(256 + Math.cos(a) * (stem + out), 256 + Math.sin(a) * (stem + out), length - k * 2, 7, tangent + side * lean, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // Rounded shoulders: two passes of a small box blur.
  const data = ctx.getImageData(0, 0, S, S).data;
  let relief = new Float32Array(S * S);
  for (let i = 0; i < S * S; i++) relief[i] = data[i * 4]! / 255;
  for (let pass = 0; pass < 2; pass++) {
    const next = new Float32Array(S * S);
    for (let y = 2; y < S - 2; y++) {
      for (let x = 2; x < S - 2; x++) {
        let sum = 0;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) sum += relief[(y + dy) * S + x + dx]!;
        next[y * S + x] = sum / 25;
      }
    }
    relief = next;
  }

  const fbm = makeTiledFbm(5591, 5, 3);
  const height = new Float32Array(S * S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const r = Math.hypot(x - 255.5, y - 255.5);
      const rings = Math.exp(-Math.pow((r - 134) / 3.2, 2)) + 0.8 * Math.exp(-Math.pow((r - 146) / 2.6, 2));
      height[y * S + x] = relief[y * S + x]! + 0.8 * rings + 0.12 * fbm((x / S) * 2, (y / S) * 2);
    }
  }
  return heightToNormal(height, S, S, 3.2, false);
}

/** Soft round blot for the seal's shadow on the sheet: densest under the seal, gone at the edge. */
function createSealShadowTexture(): RgbaTexture {
  const S = 128;
  const rgba = new Uint8Array(S * S * 4);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const d = Math.hypot((x + 0.5) / S - 0.5, (y + 0.5) / S - 0.5) * 2;
      const o = (y * S + x) * 4;
      rgba[o] = 62;
      rgba[o + 1] = 46;
      rgba[o + 2] = 32;
      rgba[o + 3] = Math.round(255 * (1 - smoothstep(0.45, 1, d)) ** 1.4);
    }
  }
  return { rgba, width: S, height: S };
}

/**
 * Crimson silk, U across the ribbon and V along it: a faint warp sheen, darker towards the middle
 * where the ribbon cups, and a fine row of gold stitching just inside each edge.
 */
function createSilkRibbonTextures(): { albedo: RgbaTexture; normal: RgbaTexture } {
  const w = 256;
  const h = 256;
  const rgba = new Uint8Array(w * h * 4);
  const height = new Float32Array(w * h);
  const warp = makeTiledFbm(5701, 32, 2);

  for (let y = 0; y < h; y++) {
    const v = y / h;
    // Stitches: 24 to a tile, each a short dash with a gap.
    const dash = smoothstep(0.08, 0.2, Math.abs(((v * 24) % 1) - 0.5) * 2);
    for (let x = 0; x < w; x++) {
      const u = x / (w - 1);
      const edgeDist = Math.min(u, 1 - u);
      const thread = smoothstep(0.05, 0.062, edgeDist) * (1 - smoothstep(0.082, 0.094, edgeDist)) * dash;
      const hem = 1 - smoothstep(0.0, 0.03, edgeDist);
      const cup = smoothstep(0.1, 0.5, edgeDist);
      const lustre = warp(u, v * 0.25);
      height[y * w + x] = thread * 0.9 + hem * 0.5 + lustre * 0.12;
      const shade = (1 - cup * 0.22) * (0.96 + lustre * 0.08);
      const o = (y * w + x) * 4;
      rgba[o] = Math.round(lerp(138 * shade, 206, thread));
      rgba[o + 1] = Math.round(lerp(22 * shade, 164, thread));
      rgba[o + 2] = Math.round(lerp(26 * shade, 88, thread));
      rgba[o + 3] = 255;
    }
  }
  return {
    albedo: { rgba, width: w, height: h },
    normal: heightToNormalXY(height, w, h, 0.8, false, true),
  };
}

// ---------------------------------------------------------------------------
// CARRIER PIGEON: FEATHER, EYE AND SKIN TEXTURES
// ---------------------------------------------------------------------------

function hash2(a: number, b: number): number {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

interface FeatherTextureSpec {
  width: number;
  height: number;
  seed: number;
  /** Barbs per side along the whole shaft. */
  barbs: number;
  /** How far (in v) a barb runs toward the tip between shaft and edge. */
  rake: number;
  /** Shaft half-width as a fraction of the half-width of the card. */
  shaft: number;
  /** Chance that a barb starts a split in the vane. */
  splitChance: number;
  /** How unevenly the barbs end along the edge of the vane, as a share of the half-width. */
  fray: number;
  /** Tone at the root, and how far along the feather (in v) it takes to lift to full. */
  rootTone: number;
  rootReach: number;
  /** How much darker the vane is beside the shaft than at its edge. */
  centre: number;
  /** Tone added along the outer edge of the vane: positive for a pale fringe, negative for a shaded lap. */
  edge: number;
}

/**
 * One feather on a card: `u` across the vane, `v` from root (0) to tip (1). The mesh supplies the
 * outline and the colour (vertex colours multiply this albedo); the texture supplies what makes
 * it a feather: a pale shaft, raked barbs in relief, a vane darker beside the shaft than at its
 * edge, a shaded root, a few splits and barbs that end unevenly.
 */
function createFeatherTextures(tiles: readonly FeatherTextureSpec[], normalStrength: number): { albedo: RgbaTexture; normal: RgbaTexture; orm: RgbaTexture } {
  const tileW = tiles[0]!.width;
  const h = tiles[0]!.height;
  const w = tileW * tiles.length;
  const albedo = new Uint8Array(w * h * 4);
  const orm = new Uint8Array(w * h * 4);
  const height = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const v = y / (h - 1);
    for (let x = 0; x < w; x++) {
      const spec = tiles[Math.floor(x / tileW)]!;
      const s = ((x % tileW) / (tileW - 1)) * 2 - 1;
      const a = Math.abs(s);
      const side = s < 0 ? 0 : 1;
      const b = (v - spec.rake * a) * spec.barbs + side * 0.5 + 64;
      const id = Math.floor(b);
      const f = b - id;
      const r = hash2(id + spec.seed, side);
      const ridge = 1 - Math.abs(2 * f - 1);
      const shaftMask = spec.shaft > 0 ? Math.exp(-((a / spec.shaft) ** 2)) * (1 - 0.55 * v) : 0;

      // Splits open from somewhere inside the vane out to the edge.
      let alpha = 1;
      if (hash2(id + spec.seed * 3, side + 7) < spec.splitChance) {
        const from = 0.25 + 0.5 * hash2(id, side + 13);
        const gap = 0.75 * smoothstep(from, 1, a);
        if (f < gap) alpha = 0;
      }
      if (shaftMask > 0.5 && v < 0.97) alpha = 1;
      // Each barb ends at its own length, and the two halves of a barb's width a little apart.
      const reach = 1 - spec.fray * (0.25 + 0.75 * r) * (f < 0.5 ? 1 : 0.6);
      if (a > reach) alpha = 0;

      const edge = smoothstep(0.5, 1, a);
      const rootShade = lerp(spec.rootTone, 1, smoothstep(0, spec.rootReach, v));
      let tone = (0.91 + 0.07 * (r - 0.5) + 0.05 * ridge + spec.edge * edge - spec.centre * (1 - smoothstep(0.08, 0.75, a))) * rootShade;
      tone = lerp(tone, 0.98, Math.min(1, shaftMask * 1.2) * 0.75);
      height[y * w + x] = 0.5 * Math.pow(ridge, 0.8) + 1.4 * shaftMask - (spec.shaft > 0 ? 0.25 * a * a : 0);

      const o = (y * w + x) * 4;
      const c = Math.round(clamp01(tone) * 255);
      albedo[o] = c;
      albedo[o + 1] = c;
      albedo[o + 2] = c;
      albedo[o + 3] = alpha * 255;
      orm[o] = Math.round((0.72 + 0.28 * ridge) * 255);
      orm[o + 1] = Math.round(lerp(0.93 - 0.1 * ridge, 0.62, Math.min(1, shaftMask * 1.5)) * 255);
      orm[o + 2] = 0;
      orm[o + 3] = 255;
    }
  }
  return {
    albedo: { rgba: albedo, width: w, height: h },
    normal: heightToNormalXY(height, w, h, normalStrength, false, false),
    orm: { rgba: orm, width: w, height: h },
  };
}

type Rgb = readonly [number, number, number];

const mixRgb = (a: Rgb, b: Rgb, t: number): Rgb => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const css = (c: Rgb, alpha = 1): string => `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${alpha})`;
/** What the two sides of the open wing run out into at the shoulder: the back and the flank, as they come out in paint. */
const UPPER_ROOT: Rgb = [150, 150, 150];
const UNDER_ROOT: Rgb = [118, 116, 118];

interface FeatherPaint {
  /** Colour along the shaft, root (0) to tip (1), sRGB 0..255; `chord` is how far that point lies behind the leading edge. */
  tone: (t: number, chord: number) => Rgb;
  /** The side whose edge lies free on top and takes the light: 1 leading, -1 trailing. The other runs under the neighbour. */
  lit: 1 | -1;
  /** Swing from light to shade across the vane. */
  relief: number;
  /** Strength of the soft shade the feather throws on those under it. */
  shadow: number;
  /** Strength of the pale rim. */
  rim: number;
  /** Strength of the shaft line. */
  shaft: number;
}

/**
 * Paints one feather over whatever is already on the canvas, in wing-plane metres. Nothing in it
 * is a line: a feather is told from its neighbour by the soft shade it throws on those under it
 * and by a gradient across its own width, from the free edge that takes the light to the side
 * that runs under the next one. Outlines and barb hatching read as an engraving at the size the
 * wing is seen. Call in stacking order, lowest feather first.
 */
function paintWingFeather(ctx: CanvasRenderingContext2D, f: WingFeather, paint: FeatherPaint, rng: { range(a: number, b: number): number }): void {
  const N = 22;
  const outline = new Path2D();
  for (let i = 0; i <= N; i++) {
    const [x, z] = wingFeatherPoint(f, i / N, -1);
    if (i === 0) outline.moveTo(x, z);
    else outline.lineTo(x, z);
  }
  for (let i = N; i >= 0; i--) {
    const [x, z] = wingFeatherPoint(f, i / N, 1);
    outline.lineTo(x, z);
  }
  outline.closePath();

  const root = wingFeatherPoint(f, 0, 0), tip = wingFeatherPoint(f, 1, 0);
  const vary = rng.range(0.985, 1.015);
  const fill = ctx.createLinearGradient(root[0], root[1], tip[0], tip[1]);
  for (let i = 0; i <= 24; i++) {
    const at = wingFeatherPoint(f, i / 24, 0);
    const c = paint.tone(i / 24, wingChordAt(at[0], at[1]));
    fill.addColorStop(i / 24, css([c[0] * vary, c[1] * vary, c[2] * vary]));
  }
  // The canvas shadow is blurred in pixels whatever the transform: a soft halo of shade.
  ctx.save();
  ctx.shadowColor = css([34, 28, 24], 0.55 * paint.shadow);
  ctx.shadowBlur = 5 + 160 * f.wid;
  ctx.fillStyle = fill;
  ctx.fill(outline);
  ctx.restore();

  ctx.save();
  ctx.clip(outline);
  // Across the vane, at right angles to the shaft.
  const mid = wingFeatherPoint(f, 0.5, 0);
  const px = Math.cos(f.ang), pz = Math.sin(f.ang);
  const wLit = f.wid * (paint.lit > 0 ? f.lead : 1 - f.lead), wDark = f.wid - wLit;
  const across = ctx.createLinearGradient(mid[0] + px * wLit * paint.lit, mid[1] + pz * wLit * paint.lit, mid[0] - px * wDark * paint.lit, mid[1] - pz * wDark * paint.lit);
  across.addColorStop(0, `rgba(255,252,246,${(0.2 * paint.relief).toFixed(3)})`);
  across.addColorStop(0.4, 'rgba(255,252,246,0)');
  across.addColorStop(0.55, 'rgba(30,24,20,0)');
  across.addColorStop(1, `rgba(30,24,20,${(0.26 * paint.relief).toFixed(3)})`);
  ctx.fillStyle = across;
  ctx.fill(outline);

  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  // Pale rim, wide and faint. Half of the stroke falls outside the clip.
  if (paint.rim > 0) {
    ctx.strokeStyle = `rgba(255,255,255,${(0.16 * paint.rim).toFixed(3)})`;
    for (const width of [0.006, 0.0028]) {
      ctx.lineWidth = width * Math.min(1, f.wid / 0.03 + 0.2);
      ctx.stroke(outline);
    }
  }
  if (paint.shaft > 0) {
    const centre = new Path2D();
    for (let i = 0; i <= N; i++) {
      const [x, z] = wingFeatherPoint(f, (i / N) * 0.94, 0);
      if (i === 0) centre.moveTo(x, z);
      else centre.lineTo(x, z);
    }
    ctx.strokeStyle = `rgba(255,250,242,${(0.2 * paint.shaft).toFixed(3)})`;
    ctx.lineWidth = Math.max(0.0007, f.wid * 0.035);
    ctx.stroke(centre);
  }
  ctx.restore();
}

/**
 * The two sides of the flight wing, each painted whole at the rest pose: `WING_SHEET_RECT` of the
 * wing plane fills the square, the span along u. Feathers go on in the order they lie on the bird,
 * each over the ones beneath it. At the root both sides run out into the colour of the body, so
 * the wing has no edge where it leaves the shoulder. The colours are the final ones; the meshes
 * are white.
 */
async function createWingSheetTextures(): Promise<{ upper: RgbaTexture; under: RgbaTexture }> {
  const S = 1024;
  const R = WING_SHEET_RECT;
  const { flight, upperCoverts, underCoverts } = WING_PLAN;

  const sheet = async (base: Rgb, body: Rgb, draw: (ctx: CanvasRenderingContext2D) => void | Promise<void>): Promise<RgbaTexture> => {
    await breathe();
    const canvas = document.createElement('canvas');
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.fillStyle = css(base);
    ctx.fillRect(0, 0, S, S);
    const sx = S / (R.x1 - R.x0), sz = S / (R.z1 - R.z0);
    ctx.setTransform(sx, 0, 0, -sz, -R.x0 * sx, R.z1 * sz);
    await draw(ctx);
    const fade = ctx.createLinearGradient(-0.012, 0, 0.1, 0);
    fade.addColorStop(0, css(body, 1));
    fade.addColorStop(0.3, css(body, 0.75));
    fade.addColorStop(0.65, css(body, 0.25));
    fade.addColorStop(1, css(body, 0));
    ctx.fillStyle = fade;
    ctx.fillRect(R.x0, R.z0, 0.1 - R.x0, R.z1 - R.z0);
    await breathe();
    const rgba = new Uint8Array(ctx.getImageData(0, 0, S, S).data.buffer);
    // A little grain: flat paint breaks into blotches when the texture is block-compressed.
    const grain = createPRNG(7151);
    for (let i = 0; i < rgba.length; i += 4) {
      const n = grain.range(-2.5, 2.5);
      for (let k = 0; k < 3; k++) rgba[i + k] = Math.max(0, Math.min(255, rgba[i + k]! + n));
      // The innermost of the sheet lies on the body as the camera sees it, and thins out to nothing
      // there: an opaque one ends on the flank in an edge and a rounded corner.
      rgba[i + 3] = 255 * smoothstep(-0.034, 0.05, R.x0 + ((((i >> 2) % S) + 0.5) / S) * (R.x1 - R.x0));
    }
    return { rgba, width: S, height: S };
  };

  // Upper side: neutral pale grey in broad soft feathers with thin pale rims, two dark bars
  // across the inner wing, primaries greying to dusky tips. Seen from above each feather lies
  // over its outer neighbour and each covert row over the one behind it.
  const GREY: Rgb = [194, 194, 194];
  // The dusky ends are warm in the paint: the room's fill is cool on the upper side and turned neutral ones slate blue.
  const PRIMARY: Rgb = [172, 170, 167];
  const DUSK: Rgb = [98, 87, 76];
  const upper = await sheet(GREY, UPPER_ROOT, (ctx) => {
    const rng = createPRNG(7103);
    for (let i = flight.length - 1; i >= 0; i--) {
      const q = flight[i]!;
      const tone = q.kind === 'primary'
        ? (t: number): Rgb => mixRgb(mixRgb(GREY, PRIMARY, smoothstep(0, 0.3, q.f)), DUSK, smoothstep(0.4, 0.98, t))
        : (t: number): Rgb => mixRgb(GREY, DUSK, 0.5 * smoothstep(0.86, 1, t));
      paintWingFeather(ctx, q, { tone, lit: 1, relief: 0.8, shadow: 0.55, rim: 0.8, shaft: 0.5 }, rng);
    }
    // The bars lie across the wing at a fixed distance behind its leading edge, whatever feather
    // they fall on: painted over the flight feathers as two soft bands, and again over the row
    // of coverts that covers the first of them.
    const bars = (from: number, to: number): void => {
      const along = ctx.createLinearGradient(-0.02, 0, 0.16, 0);
      along.addColorStop(0, 'rgba(48,47,50,0)');
      along.addColorStop(0.2, 'rgba(48,47,50,0.9)');
      along.addColorStop(0.8, 'rgba(48,47,50,0.9)');
      along.addColorStop(1, 'rgba(48,47,50,0)');
      ctx.strokeStyle = along;
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'round';
      for (const [chord, width] of [[0.094, 0.008], [0.144, 0.009]] as const) {
        if (chord < from || chord > to) continue;
        // Two passes, wide and faint then narrower, for a soft edge.
        for (const [k, alpha] of [[1.3, 0.45], [0.8, 1]] as const) {
          ctx.globalAlpha = alpha;
          ctx.lineWidth = width * k;
          ctx.beginPath();
          for (let i = 0; i <= 40; i++) {
            const x = lerp(-0.02, 0.16, i / 40);
            const z = wingChordAt(x, 0) - chord;
            if (i === 0) ctx.moveTo(x, z);
            else ctx.lineTo(x, z);
          }
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
    };
    bars(0.12, 1);
    upperCoverts.forEach((row, index) => {
      for (let i = row.length - 1; i >= 0; i--) {
        const c = row[i]!;
        const tone = (t: number): Rgb => mixRgb(GREY, [174, 174, 175], 0.5 * (1 - smoothstep(0, 0.6, t)));
        paintWingFeather(ctx, c, { tone, lit: 1, relief: 0.5, shadow: 0.4, rim: 0.7, shaft: 0 }, rng);
      }
      if (index === 0) bars(0, 0.12);
    });
  });

  // Under side: flight feathers of an even pale grey-brown with dark ends, the innermost ones
  // dark over most of their length, and a pale lining that is a wash and not a shape: it lies
  // over the roots of the flight feathers and thins out backwards, so the feathers come up
  // through it with no edge. Its rows of coverts go on thinly over that and barely show. From
  // below each feather lies over its inner neighbour.
  const LINING: Rgb = [156, 139, 124];
  const LINING_LIT: Rgb = [172, 157, 142];
  const VANE: Rgb = [168, 153, 138];
  const VANE_DUSK: Rgb = [70, 62, 56];
  const INNER_DUSK: Rgb = [98, 88, 80];
  // How far back the lining reaches at each span: the tips of its last row of coverts.
  const liningReach = underCoverts[0]!.map((c): [number, number] => {
    const tip = wingFeatherPoint(c, 1, 0);
    return [c.x, wingChordAt(tip[0], tip[1])];
  });
  const liningDepth = (x: number): number => {
    let a = liningReach[0]!, b = a;
    for (const r of liningReach) {
      if (r[0] <= x) a = r;
      b = r;
      if (r[0] >= x) break;
    }
    return b[0] > a[0] ? lerp(a[1], b[1], (x - a[0]) / (b[0] - a[0])) : a[1];
  };
  // Brightest along the leading edge and next to the body.
  const liningTone = (x: number, chord: number, depth: number): Rgb =>
    mixRgb(LINING, LINING_LIT, Math.max(1 - smoothstep(0, 0.6 * depth, chord), 0.8 * (1 - smoothstep(0.01, 0.15, x))));
  const under = await sheet(LINING, UNDER_ROOT, async (ctx) => {
    const rng = createPRNG(7129);
    for (const q of flight) {
      const inner = 1 - smoothstep(0.03, 0.12, q.x);
      const tone = q.kind === 'primary'
        ? (t: number): Rgb => mixRgb(mixRgb(LINING, VANE, smoothstep(0.1, 0.4, t)), VANE_DUSK, lerp(0.8, 1, q.f) * smoothstep(lerp(0.58, 0.72, q.f), 0.97, t))
        : (t: number): Rgb => mixRgb(mixRgb(mixRgb(LINING, VANE, smoothstep(0.3, 0.6, t)), INNER_DUSK, inner * smoothstep(0.3, 0.7, t)), VANE_DUSK, 0.85 * smoothstep(0.74, 1, t));
      paintWingFeather(ctx, q, { tone, lit: -1, relief: 1.1, shadow: 0.45, rim: 0, shaft: 0.6 }, rng);
    }
    const image = ctx.getImageData(0, 0, S, S);
    const px = image.data;
    for (let j = 0; j < S; j++) {
      if (j % 256 === 0) await breathe();
      const z = R.z1 - ((j + 0.5) / S) * (R.z1 - R.z0);
      for (let i = 0; i < S; i++) {
        const x = R.x0 + ((i + 0.5) / S) * (R.x1 - R.x0);
        const chord = wingChordAt(x, z);
        const depth = liningDepth(x);
        const cover = 1 - smoothstep(0.4 * depth, 1.3 * depth, chord);
        if (cover <= 0) continue;
        const c = liningTone(x, chord, depth);
        const o = (j * S + i) * 4;
        for (let k = 0; k < 3; k++) px[o + k] = lerp(px[o + k]!, c[k]!, cover);
      }
    }
    ctx.putImageData(image, 0, 0);
    ctx.globalAlpha = 0.4;
    for (const row of underCoverts) {
      for (const c of row) {
        const depth = liningDepth(c.x);
        const tone = (_t: number, chord: number): Rgb => liningTone(c.x, chord, depth);
        paintWingFeather(ctx, c, { tone, lit: -1, relief: 0.3, shadow: 0.2, rim: 0, shaft: 0 }, rng);
      }
    }
    ctx.globalAlpha = 1;
  });
  return { upper, under };
}

/**
 * Loose-barb card: a fan of separate hair-like strands from the root (v = 0) to the tip (v = 1),
 * all in the alpha. It is drawn blended, so the strands end softly against whatever is behind.
 */
function createStrandTexture(): RgbaTexture {
  const w = 128;
  const h = 256;
  const cover = new Float32Array(w * h);
  const rng = createPRNG(977);
  const STRANDS = 11;
  for (let i = 0; i < STRANDS; i++) {
    const rootU = lerp(0.36, 0.64, (i + rng.next()) / STRANDS);
    const tipU = lerp(0.08, 0.92, (i + rng.next()) / STRANDS);
    const bow = rng.range(-0.06, 0.06);
    const reach = rng.range(0.72, 1);
    const weight = rng.range(0.55, 1);
    for (let y = 0; y < h; y++) {
      const v = y / (h - 1);
      if (v > reach) break;
      const t = v / reach;
      const centre = (lerp(rootU, tipU, t) + bow * Math.sin(t * Math.PI)) * (w - 1);
      const radius = lerp(2.1, 0.8, t);
      const fade = smoothstep(0, 0.16, v) * (1 - smoothstep(0.7, 1, t)) * weight;
      for (let x = Math.max(0, Math.floor(centre - 4)); x <= Math.min(w - 1, Math.ceil(centre + 4)); x++) {
        const d = (x - centre) / radius;
        const o = y * w + x;
        cover[o] = Math.max(cover[o]!, Math.exp(-d * d) * fade);
      }
    }
  }
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = 255;
    rgba[i * 4 + 1] = 255;
    rgba[i * 4 + 2] = 255;
    rgba[i * 4 + 3] = Math.round(clamp01(cover[i]! * 0.6) * 255);
  }
  return { rgba, width: w, height: h };
}

/**
 * A plumage sheet being painted: colour (sRGB 0..255), relief and gloss per pixel, kept as floats
 * so that the low contrasts a coat needs do not band.
 */
interface PlumageSheet {
  w: number;
  h: number;
  /** The sheet closes on itself left to right. */
  wrap: boolean;
  rgb: Float32Array;
  height: Float32Array;
  gloss: Float32Array;
}


interface FeatherStroke {
  /** Tip, in pixels. */
  x: number;
  y: number;
  /** Unit direction from root to tip. */
  dx: number;
  dy: number;
  len: number;
  half: number;
  /** Length of the rounded end. */
  round: number;
  root: Rgb;
  tip: Rgb;
  /** A dark band: its colour, how far along the feather (0..1) it sets in, and where it ends (the tip, if not given). */
  band?: Rgb;
  bandFrom?: number;
  bandTo?: number;
  /** Tone added on the side of the vane that faces up the sheet and taken off the other. */
  light?: number;
  /** Keeps the colour already there and lays only the feather's tones and shade over it. */
  glaze?: boolean;
  /** Tone added along the rim, as a fraction, and the rim's width in pixels. */
  rim: number;
  rimWidth: number;
  /** How much the feather darkens what lies just outside its outline: its root under the neighbour. */
  shade: number;
  /** Tone swing of the barbs. */
  barb: number;
  /** Softness of the outline in pixels. */
  soft: number;
  /** Relief: how high the tip stands, in the sheet's height units. */
  lift: number;
  gloss: number;
}

function createPlumageSheet(w: number, h: number, wrap: boolean, base: Rgb): PlumageSheet {
  const rgb = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++) rgb.set(base, i * 3);
  return { w, h, wrap, rgb, height: new Float32Array(w * h), gloss: new Float32Array(w * h) };
}

/**
 * Paints one feather over whatever is there: a soft-edged vane with straight sides and a round
 * end that fades in from its root, graded from `root` to `tip`, a touch lighter along the rim,
 * with fine raked barbs, and a soft shade on what it lies over. Feathers are painted from the
 * tail forward, so each covers the root of the one behind it as on the bird.
 */
function paintFeather(s: PlumageSheet, f: FeatherStroke): void {
  const reach = f.half * 0.8 + 2;
  const rootX = f.x - f.dx * f.len, rootY = f.y - f.dy * f.len;
  const pad = f.half + reach;
  const x0 = Math.floor(Math.min(f.x, rootX) - pad), x1 = Math.ceil(Math.max(f.x, rootX) + pad);
  const y0 = Math.max(0, Math.floor(Math.min(f.y, rootY) - pad)), y1 = Math.min(s.h - 1, Math.ceil(Math.max(f.y, rootY) + pad));
  const barbPitch = Math.max(2.4, f.half * 0.2);
  for (let py = y0; py <= y1; py++) {
    for (let px = x0; px <= x1; px++) {
      let ix = px;
      if (s.wrap) ix = ((px % s.w) + s.w) % s.w;
      else if (px < 0 || px >= s.w) continue;
      const rx = px + 0.5 - f.x, ry = py + 0.5 - f.y;
      const a = rx * f.dx + ry * f.dy;
      if (a < -f.len) continue;
      const t = -rx * f.dy + ry * f.dx;
      // Roughly the distance in pixels outside the outline (negative inside).
      const d = (Math.hypot(t / f.half, Math.max(0, a + f.round) / f.round) - 1) * f.half;
      if (d > reach) continue;
      const u = 1 + a / f.len;
      const present = smoothstep(0, 0.4, u);
      const cover = (1 - smoothstep(-f.soft, f.soft, d)) * present;
      const shade = 1 - (d > 0 ? f.shade * Math.exp(-d / (f.half * 0.3 + 1)) * present : 0);
      const grade = smoothstep(0.15, 0.85, u);
      const dark = f.band ? smoothstep(f.bandFrom! - 0.05, f.bandFrom! + 0.05, u) * (1 - smoothstep((f.bandTo ?? 2) - 0.04, (f.bandTo ?? 2) + 0.04, u)) : 0;
      const across = Math.abs(t) / f.half;
      const tone = 1 + f.rim * smoothstep(-f.rimWidth, 0, d) - (f.light ?? 0) * f.dx * (t / f.half) + f.barb * Math.sin(((a - Math.abs(t) * 0.7) / barbPitch) * Math.PI * 2) * smoothstep(0.05, 0.2, across);
      const o = py * s.w + ix;
      for (let k = 0; k < 3; k++) {
        let c = f.glaze ? s.rgb[o * 3 + k]! : lerp(f.root[k]!, f.tip[k]!, grade);
        if (f.band) c = lerp(c, f.band[k]!, dark);
        s.rgb[o * 3 + k] = lerp(s.rgb[o * 3 + k]! * shade, c * tone, cover);
      }
      s.height[o] = lerp(s.height[o]!, f.lift * (0.25 + 0.75 * u) * (1 - 0.35 * across * across), cover);
      s.gloss[o] = lerp(s.gloss[o]!, f.gloss * u, cover);
    }
  }
}

/** Albedo, normal and ORM maps of a painted sheet. Gloss lowers the roughness; nothing is metal. */
function finishPlumageSheet(s: PlumageSheet, normalStrength: number): { albedo: RgbaTexture; normal: RgbaTexture; orm: RgbaTexture } {
  const n = s.w * s.h;
  const albedo = new Uint8Array(n * 4);
  const orm = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) albedo[i * 4 + k] = Math.round(clamp01(s.rgb[i * 3 + k]! / 255) * 255);
    albedo[i * 4 + 3] = 255;
    orm[i * 4] = 255;
    orm[i * 4 + 1] = Math.round(lerp(0.9, 0.5, clamp01(s.gloss[i]!)) * 255);
    orm[i * 4 + 3] = 255;
  }
  return {
    albedo: { rgba: albedo, width: s.w, height: s.h },
    normal: heightToNormalXY(s.height, s.w, s.h, normalStrength, s.wrap, false),
    orm: { rgba: orm, width: s.w, height: s.h },
  };
}

/**
 * Plumage of the one-piece body skin, in the skin's own coordinates: `u` once round the bird's
 * axis, `v` from bill (0) to tail (1). Grey only; the skin's vertex colours bring the palette.
 * Feather by feather from the tail forward. Head, breast, belly and back are close to smooth:
 * narrow feathers that show as a fine grain and leave the form to the light. Only on the collar
 * do they stand apart, as rows of small glossy hackles, each with a dark fleck of shade behind it.
 */
export function createCoatSheet(): PaintedSheet {
  const W = 1024;
  const H = 1024;
  const G = PLUMAGE_SHEET_GREY;
  const sheet = createPlumageSheet(W, H, true, [G, G, G]);
  const rng = createPRNG(6113);
  // Along the axis, in metres from the bill: feather width, the bird's girth there, how strongly
  // each feather reads, and how glossy it is.
  const ETA = [0.0, 0.05, 0.095, 0.16, 0.20, 0.26, 0.32, COAT_LENGTH];
  const width = [0.0022, 0.0026, 0.0040, 0.0044, 0.0036, 0.0040, 0.0043, 0.0040];
  const girth = [0.012, 0.030, 0.034, 0.052, 0.066, 0.064, 0.045, 0.030];
  for (let eta = COAT_LENGTH + 0.012; eta > 0.015; ) {
    const wid = pl(eta, ETA, width);
    const round = 2 * Math.PI * pl(eta, ETA, girth);
    const count = Math.max(8, Math.round(round / (wid * 0.9)));
    const shift = rng.next();
    for (let i = 0; i < count; i++) {
      const u = (i + shift + rng.range(-0.2, 0.2)) / count;
      const collar = collarAt(eta, Math.cos((u - 0.5) * 2 * Math.PI));
      const hackle = Math.max(collar.green, 0.7 * collar.violet);
      const lean = rng.range(-0.18, 0.18) * (1 - 0.6 * hackle);
      const norm = Math.hypot(lean, 1);
      // A few hackles catch the light; the rest differ by no more than the body feathers do.
      const tone = G * (1 + rng.range(-0.012, 0.01) + hackle * (rng.next() < 0.2 ? rng.range(0.02, 0.08) : rng.range(-0.06, 0.02)));
      paintFeather(sheet, {
        x: u * W,
        y: ((eta + rng.range(-0.25, 0.25) * wid * (1 - 0.6 * hackle)) / COAT_LENGTH) * H,
        dx: lean / norm,
        dy: 1 / norm,
        len: ((wid * lerp(3.4, 2.2, hackle)) / COAT_LENGTH) * H,
        half: ((wid * 0.5 * rng.range(0.85, 1.15)) / round) * W,
        round: ((wid * 0.7) / COAT_LENGTH) * H,
        root: [tone, tone, tone],
        tip: [tone, tone, tone],
        rim: lerp(0.006, 0.03, hackle),
        rimWidth: 2,
        shade: lerp(0.012, 0.2, hackle),
        barb: 0.008,
        soft: lerp(2.2, 1.3, hackle),
        lift: lerp(0.07, 0.5, hackle),
        gloss: hackle * rng.range(0.5, 1),
      });
    }
    eta -= wid * 0.6;
  }
  return finishPlumageSheet(sheet, 0.5);
}

/** Point and unit tangent at arc-length fraction `t` of a polyline. */
function alongCurve(pts: Curve, t: number): [number, number, number, number] {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
  let left = clamp01(t) * total;
  for (let i = 1; i < pts.length; i++) {
    const ex = pts[i]![0] - pts[i - 1]![0], ey = pts[i]![1] - pts[i - 1]![1];
    const l = Math.hypot(ex, ey);
    if (left <= l || i === pts.length - 1) return [pts[i - 1]![0] + (ex * left) / l, pts[i - 1]![1] + (ey * left) / l, ex / l, ey / l];
    left -= l;
  }
  return [pts[0]![0], pts[0]![1], 1, 0];
}

/**
 * Where a point lies against a curve: `s`, the arc-length fraction of the nearest point, and `d`,
 * the distance from it, positive on the left of the curve's direction of travel as the sheet is
 * seen (v down). Past either end the point has no place.
 */
function againstCurve(pts: Curve, x: number, y: number, out: { s: number; d: number }): boolean {
  let best = Infinity, bestAt = 0, side = 1, run = 0, total = 0;
  for (let i = 1; i < pts.length; i++) {
    const ax = pts[i - 1]![0], ay = pts[i - 1]![1];
    const ex = pts[i]![0] - ax, ey = pts[i]![1] - ay;
    const l2 = ex * ex + ey * ey;
    const h = ((x - ax) * ex + (y - ay) * ey) / l2;
    const l = Math.sqrt(l2);
    if ((h >= 0 || i > 1) && (h <= 1 || i < pts.length - 1)) {
      const hc = clamp01(h);
      const d2 = (x - ax - ex * hc) ** 2 + (y - ay - ey * hc) ** 2;
      if (d2 < best) {
        best = d2;
        bestAt = run + hc * l;
        side = ey * (x - ax) - ex * (y - ay) >= 0 ? 1 : -1;
      }
    }
    run += l;
    total = run;
  }
  if (best === Infinity) return false;
  out.s = bestAt / total;
  out.d = side * Math.sqrt(best);
  return true;
}

/**
 * The folded plumage as the idle view shows it (the rig lays the sheet on through that view):
 * `u` to the right of the frame, `v` down it, the bird's head to the left. The layout is read
 * off the mockup and written as curves. Three shapes share the sheet, each painted a little
 * past its outline. The near wing, from the back forward: the primaries as a stack of blades
 * with pale rims, the secondaries with the rear bar across them, the greater coverts whose dark
 * ends are the front bar, and the pale shield in two lobes with the shade of the upper one on
 * the lower. The far wing over the back: a pale lobe of coverts, its bar, a dark blade. The
 * closed tail: a strip of rump running out into three long feathers, each a step below the last.
 */
export function createFoldedWingSheet(): PaintedSheet {
  const S = 1024;
  const pale: Rgb = [146, 145, 147];
  const bar: Rgb = [66, 64, 61];
  const quill: Rgb = [84, 80, 77];
  const dusk: Rgb = [46, 45, 46];
  const slate: Rgb = [86, 84, 83];
  const rump: Rgb = [120, 123, 130];
  const sheet = createPlumageSheet(S, S, false, pale);
  sheet.height.fill(0.3);
  const rng = createPRNG(7321);
  const tint = (c: Rgb, k: number): Rgb => [c[0] * k, c[1] * k, c[2] * k];
  // Each shape is painted this far past its outline, so no edge shows its neighbour's paint.
  const onNear = (u: number, v: number): boolean => nearWingEdge(u, v) < 0.004;

  // Centre lines of the two bars, from the top of the wing down and forward.
  const frontBar = smoothCurve([[0.615, 0.366], [0.613, 0.410], [0.615, 0.450], [0.610, 0.475], [0.598, 0.500], [0.583, 0.525], [0.568, 0.550], [0.550, 0.573], [0.528, 0.590], [0.498, 0.604]]);
  const rearBar = smoothCurve([[0.655, 0.378], [0.654, 0.410], [0.659, 0.450], [0.658, 0.475], [0.652, 0.500], [0.641, 0.525], [0.626, 0.550], [0.604, 0.574], [0.581, 0.590], [0.556, 0.603]]);

  // Primaries: long blades along the wing's lower edge. Each lies a step above the one before and
  // ends a step short of it, so the stack shows as nested round ends along the top and as
  // parallel rims along the bottom.
  const tip = [0.829, 0.374] as const;
  const run = [0.749, -0.662] as const;
  const primaries = (): void => {
    for (let i = 0; i < 7; i++) {
      const half = 0.009 + 0.0055 * i;
      const above = 0.0095 * i + half;
      const back = (0.001 + run[0] * above) / -run[1];
      paintFeather(sheet, {
        x: (tip[0] + run[1] * above - run[0] * back) * S, y: (tip[1] - run[0] * above - run[1] * back) * S, dx: run[0], dy: run[1],
        len: 0.36 * S, half: half * S, round: half * S * 1.5,
        root: tint(quill, 0.98), tip: tint(quill, rng.range(0.96, 1.03)),
        rim: 0.42, rimWidth: 1.8, shade: 0.08, barb: 0.02, soft: 1.1, lift: 1, gloss: 0.25,
      });
    }
  };

  // Ground. The closed tail and the rump it grows from, then the far wing, then the near wing,
  // where everything behind the rear bar is primaries.
  const place = { s: 0, d: 0 };
  // The tail's feathers part along these lines; each lies a step under the one above it.
  const gaps = [
    smoothCurve([[0.700, 0.408], [0.780, 0.417], [0.835, 0.421], [0.879, 0.418]]),
    smoothCurve([[0.690, 0.448], [0.770, 0.452], [0.835, 0.453], [0.884, 0.449]]),
  ];
  for (let y = 0; y < S; y++) {
    const v = (y + 0.5) / S;
    for (let x = 0; x < S; x++) {
      const u = (x + 0.5) / S;
      const o = (y * S + x) * 3;
      if (onNear(u, v)) {
        if (againstCurve(rearBar, u, v, place) ? place.d > 0 : u > 0.6) sheet.rgb.set(quill, o);
      } else if (farWingEdge(u, v) < 0.003) {
        // Coverts: a pale lobe with a round end. Behind it the bar, parted once by a grey edge,
        // and the blade of the primaries with a fine pale rim below.
        const lobe = 1 - smoothstep(0.85, 1.1, Math.hypot((u - 0.478) / 0.058, (v - 0.302 - 0.12 * (u - 0.478)) / 0.019));
        const strip = (1 - smoothstep(0.003, 0.006, Math.abs(v - 0.3035 - 0.21 * (u - 0.535)))) * smoothstep(0.53, 0.55, u) * (1 - smoothstep(0.60, 0.64, u));
        const tick = (1 - smoothstep(0.002, 0.004, Math.abs(u - 0.549 - 0.45 * (v - 0.30)))) * (1 - smoothstep(0.006, 0.010, Math.abs(v - 0.304)));
        const rim = (1 - smoothstep(0.0015, 0.004, -farWingEdge(u, v))) * smoothstep(0.64, 0.68, u) * smoothstep(0.336, 0.340, v) * 0.6;
        for (let c = 0; c < 3; c++) {
          let t = lerp(dusk[c]!, pale[c]! * 0.74, strip);
          t = lerp(t, pale[c]! * 1.1, Math.max(0.6 * tick, rim));
          sheet.rgb[o + c] = lerp(t, pale[c]! * lerp(1.12, 0.96, smoothstep(0.29, 0.32, v)), lobe);
        }
        sheet.height[y * S + x] = 0.3 + 0.3 * lobe;
      } else {
        // Which feather, and how far down it: 0 at its upper edge, 1 at the gap below.
        const g0 = againstCurve(gaps[0]!, u, v, place) ? -place.d : v - 0.418;
        const g1 = againstCurve(gaps[1]!, u, v, place) ? -place.d : v - 0.450;
        const top = g0 < 0 ? 0.070 + g0 : g1 < 0 ? g0 : g1;
        const depth = g0 < 0 ? -g0 : g1 < 0 ? -g1 : 0.482 - v;
        const span = Math.max(top + depth, 1e-3);
        const w = clamp01(top / span);
        // Lit along its upper side, in the shade of the feather above just under the gap, a soft
        // pale edge at the gap below; all three darken to the tip.
        const tone = lerp(1.22, 0.74, smoothstep(0.05, 0.95, w)) * (1 - 0.55 * Math.exp(-Math.max(top, 0) / 0.006) * (g0 < 0 ? 0 : 1)) * (1 + 0.22 * Math.exp(-Math.max(depth, 0) / 0.003)) * lerp(1, 0.5, smoothstep(0.79, 0.885, u));
        const gap = Math.max(1 - smoothstep(0.0015, 0.004, Math.abs(g0 - 0.001)), 1 - smoothstep(0.0015, 0.004, Math.abs(g1 - 0.001)));
        const feathered = smoothstep(0.70, 0.79, u + 0.6 * (v - 0.40));
        // The rump is in the shade of the far wing that lies across it.
        const shadeUnderFar = lerp(1.0, 0.72, smoothstep(0.60, 0.76, u)) * lerp(0.75, 1, smoothstep(0.002, 0.022, farWingEdge(u, v)));
        for (let c = 0; c < 3; c++) {
          const tail = lerp(slate[c]! * tone, dusk[c]! * 0.6, gap * smoothstep(0.72, 0.78, u));
          sheet.rgb[o + c] = lerp(rump[c]! * shadeUnderFar, tail, feathered);
        }
        sheet.height[y * S + x] = 0.3 + 0.5 * feathered * (1 - w);
      }
    }
  }
  primaries();

  // A bar: a dark band along `line`, `front` and `rear` wide at the top of the wing and thinning
  // to its foot, across a row of `count` feathers. Each feather carries its own block of the
  // band, set a little forward or back of its neighbours, with a fine pale edge between them;
  // the band's rear edge is the row's round feather ends. `fringe` is the width of pale tip left
  // behind it at `s` along the line, which covers the primaries.
  const band = (line: Curve, count: number, front: number, rear: number, fringe: (s: number) => number): void => {
    for (let y = Math.floor(0.33 * S); y < 0.66 * S; y++) {
      for (let x = Math.floor(0.46 * S); x < 0.76 * S; x++) {
        const u = (x + 0.5) / S, v = (y + 0.5) / S;
        if (!onNear(u, v) || !againstCurve(line, u, v, place)) continue;
        const thin = lerp(1, 0.8, place.s) * (1 - 0.75 * smoothstep(0.72, 1, place.s));
        // Feathers cross the band on a slant, so the blocks are cut on one too.
        const f = place.s * count + place.d * 14;
        const feather = Math.floor(f);
        const within = f - feather;
        const end = Math.sqrt(1 - (2 * within - 1) ** 2);
        const jog = 0.006 * (hash2(feather, count) - 0.5) * thin;
        const d = place.d - jog;
        const edge = (rear + 0.006 * (end - 0.6)) * thin;
        const k = 1 + 0.1 * (hash2(feather, count + 7) - 0.5);
        const dark = smoothstep(-front * thin - 0.002, -front * thin + 0.002, d) * (1 - smoothstep(edge - 0.0018, edge + 0.0018, d));
        // Pale behind the band out to the end of the feather, and a fine light line where two feathers meet.
        const tipEnd = edge + fringe(place.s) * (0.5 + 0.5 * end);
        const behind = smoothstep(edge - 0.002, edge, d) * (1 - smoothstep(tipEnd - 0.0015, tipEnd + 0.0015, d));
        const seam = 1 - smoothstep(0.015, 0.05, Math.min(within, 1 - within));
        const o = (y * S + x) * 3;
        for (let c = 0; c < 3; c++) {
          let t = sheet.rgb[o + c]!;
          t = lerp(t, pale[c]! * (1.04 + 0.06 * seam), behind);
          sheet.rgb[o + c] = lerp(t, lerp(bar[c]! * k, pale[c]! * 0.8, 0.3 * seam), dark);
        }
        sheet.height[y * S + x] = lerp(sheet.height[y * S + x]!, 0.6 * end, Math.max(dark, behind));
      }
    }
  };
  // Ahead of the rear bar the wing is pale again, over the roots of the primaries: first the
  // secondaries between the bars, with a fine light line where two of them meet.
  for (let y = Math.floor(0.30 * S); y < 0.68 * S; y++) {
    for (let x = Math.floor(0.30 * S); x < 0.76 * S; x++) {
      const u = (x + 0.5) / S, v = (y + 0.5) / S;
      if (!onNear(u, v) || (againstCurve(rearBar, u, v, place) ? place.d > 0 : u > 0.6)) continue;
      const seam = 1 + 0.05 * (1 - smoothstep(0.0, 0.1, Math.abs(((place.s * 7 + 0.5) % 1) - 0.5))) * smoothstep(-0.06, -0.04, place.d);
      for (let c = 0; c < 3; c++) sheet.rgb[(y * S + x) * 3 + c] = pale[c]! * seam;
      sheet.height[y * S + x] = 0.3;
    }
  }
  // Behind the rear bar the pale tips of the tertials show as a crescent, widest a third of the way down.
  band(rearBar, 5, 0.019, 0.014, (s) => 0.003 + 0.022 * smoothstep(0.02, 0.28, s) * (1 - smoothstep(0.32, 0.62, s)));
  band(frontBar, 6, 0.018, 0.014, () => 0.003);

  // One row of feathers whose tips lie along `edge`, laid from the bottom of the wing up.
  const row = (edge: Curve, shift: number, count: number, len: number, f: Partial<FeatherStroke>): void => {
    for (let i = 0; i < count; i++) {
      const [px, py, tx, ty] = alongCurve(edge, 1 - (i + 0.5 + rng.range(-0.12, 0.12)) / count);
      // Feathers leave the row square to it, eased toward the line of the wing.
      const ang = Math.atan2(-tx, ty) * 0.5 + rng.range(-0.05, 0.05);
      const k = rng.range(0.985, 1.015);
      const half = ((alongCurve(edge, 1)[1] - alongCurve(edge, 0)[1]) / count) * 0.85 * S * rng.range(0.94, 1.08);
      paintFeather(sheet, {
        x: (px + shift) * S, y: py * S, dx: Math.cos(ang), dy: Math.sin(ang),
        len: len * S, half, round: half * 0.8,
        root: tint(pale, k), tip: tint(pale, k),
        rim: 0.03, rimWidth: 4, shade: 0.1, barb: 0.008, soft: 1.6, lift: 1, gloss: 0,
        ...f,
      });
    }
  };
  // The shield: two rows of scallops lap the front bar; ahead of them the coverts are too soft to tell apart.
  row(frontBar, -0.011, 8, 0.07, { soft: 1.6, shade: 0.12, light: 0.02, rim: 0.03, rimWidth: 5, lift: 0.6 });
  row(frontBar, -0.060, 6, 0.07, { soft: 3, shade: 0.04, light: 0.015, rim: 0.015, rimWidth: 7, lift: 0.4 });
  // Over all of it the small coverts in rows, each no more than a faint edge on the one behind.
  for (let u = 0.585; u > 0.34; u -= 0.021) {
    for (let v = 0.34; v < 0.64; v += 0.024) {
      const fu = u + rng.range(-0.006, 0.006), fv = v + rng.range(-0.008, 0.008) + (Math.round(u / 0.021) % 2) * 0.012;
      if (nearWingEdge(fu, fv) > -0.004 || !againstCurve(frontBar, fu, fv, place) || place.d > -0.036) continue;
      const ang = 0.15 + 1.6 * (fv - 0.45) + rng.range(-0.12, 0.12);
      const half = 0.0125 * S * rng.range(0.85, 1.2);
      paintFeather(sheet, {
        x: fu * S, y: fv * S, dx: Math.cos(ang), dy: Math.sin(ang),
        len: half * 3.4, half, round: half * 1.05,
        root: pale, tip: pale, glaze: true,
        rim: 0.02 * rng.range(0.5, 1.2), rimWidth: 3.5, shade: 0.03, barb: 0.006, soft: 2.6, lift: 0.4, light: 0.008, gloss: 0,
      });
    }
  }
  // Light. The upper lobe faces the window and is nearly white in its middle; it throws a soft
  // shade over the fold onto the lower lobe, which stands in half-light. The wing's free edge
  // down the flank shows as a fine pale rim with a dark line outside it.
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = (x + 0.5) / S, v = (y + 0.5) / S;
      if (!onNear(u, v)) continue;
      const below = v - shieldFold(u);
      const lower = smoothstep(-0.006, 0.010, below);
      const shieldward = 1 - smoothstep(0.585, 0.63, u);
      const lit = 1.06 + 0.07 * Math.exp(-(((u - 0.475) / 0.07) ** 2) - ((v - 0.400) / 0.04) ** 2);
      const half = lerp(0.86, 0.94, smoothstep(0.42, 0.58, u)) * (1 - (0.16 * Math.exp(-Math.max(below, 0) / 0.007) + 0.10 * Math.exp(-Math.max(below, 0) / 0.03)) * shieldward);
      const edge = -nearWingEdge(u, v);
      const free = smoothstep(0.47, 0.53, v) * (1 - smoothstep(0.50, 0.56, u));
      const rim = 1 + free * (0.07 * Math.exp(-(((edge - 0.008) / 0.003) ** 2)) - 0.2 * (1 - smoothstep(0.001, 0.005, edge)));
      const k = lerp(lit, half, lower) * rim;
      for (let c = 0; c < 3; c++) sheet.rgb[(y * S + x) * 3 + c] = sheet.rgb[(y * S + x) * 3 + c]! * k;
    }
  }
  return finishPlumageSheet(sheet, 0.25);
}

/**
 * Two shed body feathers side by side (`u` halves), tip at v = 0, drawn barb by barb for blending:
 * a slender shaft, a closed vane whose edge is the uneven ends of its barbs, a few splits, and
 * loose down only round the base. Shade lies beside the shaft, where the vane dips.
 */
function createDownFeatherTexture(): RgbaTexture {
  const W = 512, H = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = W * 2;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.lineCap = 'round';
  for (let variant = 0; variant < 2; variant++) {
    const rng = createPRNG(8231 + variant * 17);
    const cx = variant * W + W / 2;
    const yAt = (t: number): number => H * (0.985 - 0.955 * t);
    // Half-width of the vane along the shaft (t = 0 base, 1 tip): widest below the middle, round at the tip.
    const vane = (t: number): number => {
      const s = clamp01((t - 0.2) / 0.8);
      return W * 0.31 * Math.pow(Math.sin(Math.PI * Math.pow(s, 0.62)), 0.7) * (0.9 + 0.1 * variant);
    };
    const splits = [0, 1, 2].map(() => ({ at: rng.range(0.32, 0.9), side: rng.next() < 0.5 ? -1 : 1 }));
    const barb = (t: number, side: number, reach: number, rake: number, sag: number, width: number, style: string): void => {
      const x0 = cx, y0 = yAt(t);
      const x1 = cx + side * reach, y1 = y0 - reach * rake;
      ctx.strokeStyle = style;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.quadraticCurveTo(cx + side * reach * 0.55, y0 - reach * rake * 0.3 + sag, x1, y1);
      ctx.stroke();
    };
    // Down: long loose filaments from the lowest part of the shaft, sagging back toward the base.
    for (let i = 0; i < 260; i++) {
      const t = 0.03 + 0.24 * rng.next() ** 1.4;
      const side = i % 2 === 0 ? -1 : 1;
      barb(t, side, W * rng.range(0.14, 0.36) * (1 - 0.4 * smoothstep(0.16, 0.27, t)), rng.range(-0.1, 0.9), rng.range(-30, 46), rng.range(1.2, 2.2), `rgba(255,252,246,${rng.range(0.25, 0.6).toFixed(3)})`);
    }
    // Vane: barbs close enough to make one surface, each ending at its own length.
    const BARBS = 300;
    for (let i = 0; i < BARBS; i++) {
      const t = 0.2 + 0.8 * (i / BARBS);
      for (const side of [-1, 1] as const) {
        let reach = vane(t) * rng.range(0.9, 1.02);
        let rake = lerp(0.85, 1.5, smoothstep(0.55, 1, t));
        for (const s of splits) {
          const d = (t - s.at) * 70;
          // Barbs lean away from a split on either side of it.
          if (s.side === side && Math.abs(d) < 1) {
            rake += d > 0 ? 0.16 * (1 - d) : -0.16 * (1 + d);
            reach *= 0.93 + 0.07 * Math.abs(d);
          }
        }
        const tone = 214 + Math.round(41 * rng.next());
        barb(t, side, reach, rake, 0, 2.4, `rgba(${tone},${tone - 3},${tone - 9},${rng.range(0.4, 0.75).toFixed(3)})`);
      }
    }
    // The vane dips along the shaft.
    const dip = ctx.createLinearGradient(cx - W * 0.1, 0, cx + W * 0.1, 0);
    dip.addColorStop(0, 'rgba(150,140,126,0)');
    dip.addColorStop(0.5, 'rgba(150,140,126,0.22)');
    dip.addColorStop(1, 'rgba(150,140,126,0)');
    ctx.globalCompositeOperation = 'source-atop';
    ctx.fillStyle = dip;
    ctx.fillRect(cx - W * 0.1, yAt(0.99), W * 0.2, yAt(0.22) - yAt(0.99));
    ctx.globalCompositeOperation = 'source-over';
    // Shaft: bare at the base, hair-fine at the tip.
    for (let i = 0; i < 60; i++) {
      const t0 = i / 60 * 0.97, t1 = (i + 1) / 60 * 0.97;
      // A darker line under it on one side lifts the shaft off the white vane.
      for (const [dx, style, grow] of [[1.6, 'rgba(142,128,110,0.55)', 1.5], [0, 'rgba(255,253,248,1)', 0]] as const) {
        ctx.strokeStyle = style;
        ctx.lineWidth = lerp(7, 1.4, t0 ** 0.7) + grow;
        ctx.beginPath();
        ctx.moveTo(cx + dx, yAt(t0));
        ctx.lineTo(cx + dx, yAt(t1));
        ctx.stroke();
      }
    }
  }
  return { rgba: new Uint8Array(ctx.getImageData(0, 0, W * 2, H).data.buffer), width: W * 2, height: H };
}

/** Soft round blot for the shade under the feather that lands. */
function createFeatherShadowTexture(): RgbaTexture {
  const S = 128;
  const rgba = new Uint8Array(S * S * 4);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const d = Math.hypot((x + 0.5) / S - 0.5, (y + 0.5) / S - 0.5) * 2;
      const o = (y * S + x) * 4;
      rgba[o] = 70;
      rgba[o + 1] = 52;
      rgba[o + 2] = 36;
      rgba[o + 3] = Math.round(150 * (1 - smoothstep(0.1, 1, d)) ** 1.5);
    }
  }
  return { rgba, width: S, height: S };
}

/**
 * Eye: a narrow brown-orange iris with radial fibres between a large pupil and a thin dark rim.
 * The rim runs past the visible opening so the lid ring always closes on it. The catchlight is
 * painted in.
 */
function createPigeonEyeAlbedo(): RgbaTexture {
  const w = 256;
  const rgba = new Uint8Array(w * w * 4);
  for (let y = 0; y < w; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (x + 0.5) / w - 0.5;
      const dy = (y + 0.5) / w - 0.5;
      const rad = Math.hypot(dx, dy) / 0.43;
      const ang = Math.atan2(dy, dx);
      const fibreId = Math.floor((ang / (Math.PI * 2) + 0.5) * 120);
      const fibre = hash2(fibreId, 3) * 0.6 + hash2(Math.floor((ang / (Math.PI * 2) + 0.5) * 41), 5) * 0.4;
      const inner = smoothstep(0.60, 0.84, rad);
      // Orange-brown next to the pupil, deepening to umber at the rim.
      let cr = lerp(112, 86, inner) * (0.88 + 0.24 * fibre);
      let cg = lerp(62, 46, inner) * (0.84 + 0.32 * fibre);
      let cb = lerp(38, 30, inner) * (0.86 + 0.28 * fibre);
      const rim = smoothstep(0.84, 0.92, rad);
      cr = lerp(cr, 34, rim);
      cg = lerp(cg, 22, rim);
      cb = lerp(cb, 16, rim);
      const pupil = 1 - smoothstep(0.54, 0.585, rad);
      // The window in the eye: one small hard glint on the upper front of the cornea. Low u is
      // toward the bill on both eyes.
      const glint = 1 - smoothstep(0.022, 0.034, Math.hypot(dx + 0.085, dy + 0.105));
      const o = (y * w + x) * 4;
      rgba[o] = Math.round(clamp01(lerp(lerp(cr, 4, pupil), 255, glint) / 255) * 255);
      rgba[o + 1] = Math.round(clamp01(lerp(lerp(cg, 4, pupil), 252, glint) / 255) * 255);
      rgba[o + 2] = Math.round(clamp01(lerp(lerp(cb, 6, pupil), 244, glint) / 255) * 255);
      rgba[o + 3] = 255;
    }
  }
  return { rgba, width: w, height: w };
}

/**
 * Leg and toe skin: dull brick-pink scutes that overlap down the leg, fine enough to read as
 * skin texture. `v` runs down the leg, fourteen scutes to a tile; `u` 0.5 is the front, where
 * the plates are widest, and the back breaks into small scales.
 */
function createLegTextures(): { albedo: RgbaTexture; normal: RgbaTexture } {
  const w = 256;
  const h = 512;
  const rows = 14;
  const rgba = new Uint8Array(w * h * 4);
  const height = new Float32Array(w * h);
  const grain = makeTiledFbm(8011, 24, 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = x / w;
      const v = y / h;
      const front = 0.5 + 0.5 * Math.cos((u - 0.5) * Math.PI * 2);
      // Each scute's free lower edge bows down at the front, like a fingernail.
      const big = v * rows + 0.16 * front;
      const small = v * rows * 2.5 + (Math.floor(u * 10) % 2) * 0.5;
      const back = 1 - smoothstep(0.22, 0.4, front);
      const f = lerp(big - Math.floor(big), small - Math.floor(small), back);
      const id = Math.floor(lerp(big, small, back)) + Math.floor(u * 10) * 31 * (back > 0.5 ? 1 : 0);
      // Height climbs along the plate to its free edge and drops onto the next one.
      const plate = Math.pow(f, 0.6) * (1 - smoothstep(0.9, 1, f));
      const crevice = 1 - smoothstep(0, 0.12, f) + smoothstep(0.93, 1, f) * 0.6;
      const tone = hash2(id, 3) - 0.5;
      const g = grain(u * 2, v * 4);
      height[y * w + x] = plate + 0.08 * g;
      const lit = clamp01(0.25 + 0.75 * plate + 0.16 * (g - 0.5));
      const dark = clamp01(crevice);
      const o = (y * w + x) * 4;
      rgba[o] = Math.round(lerp(lerp(128, 148, lit), 96, dark * 0.5) + tone * 8);
      rgba[o + 1] = Math.round(lerp(lerp(70, 84, lit), 52, dark * 0.5) + tone * 5);
      rgba[o + 2] = Math.round(lerp(lerp(67, 80, lit), 50, dark * 0.5) + tone * 5);
      rgba[o + 3] = 255;
    }
  }
  return { albedo: { rgba, width: w, height: h }, normal: heightToNormalXY(height, w, h, 1.5, true, true) };
}

function createLeatherBandTextures(): { albedo: RgbaTexture; normal: RgbaTexture } {
  const w = 256;
  const h = 128;
  const rgba = new Uint8Array(w * h * 4);
  const height = new Float32Array(w * h);
  const fbm = makeTiledFbm(8111, 16, 3);

  for (let y = 0; y < h; y++) {
    const v = y / (h - 1);
    for (let x = 0; x < w; x++) {
      const u = x / (w - 1);
      const pebble = fbm(u * 2, v);
      const borderEdge = Math.min(v, 1 - v);
      const edgeDark = 1 - smoothstep(0.0, 0.14, borderEdge);
      const stitchRow =
        (1 - smoothstep(0.015, 0.04, Math.abs(v - 0.19))) +
        (1 - smoothstep(0.015, 0.04, Math.abs(v - 0.81)));
      const stitchDash = smoothstep(0.25, 0.45, Math.sin(u * 20 * Math.PI * 2) * 0.5 + 0.5);
      const stitch = clamp01(stitchRow * stitchDash);

      height[y * w + x] = pebble * 0.5 + stitch * 0.65 - edgeDark * 0.35;

      const baseR = lerp(154, 98, edgeDark) * (0.9 + pebble * 0.2);
      const baseG = lerp(98, 58, edgeDark) * (0.9 + pebble * 0.2);
      const baseB = lerp(50, 30, edgeDark) * (0.9 + pebble * 0.2);

      const o = (y * w + x) * 4;
      rgba[o] = Math.round(clamp01(lerp(baseR, 196, stitch * 0.5) / 255) * 255);
      rgba[o + 1] = Math.round(clamp01(lerp(baseG, 160, stitch * 0.5) / 255) * 255);
      rgba[o + 2] = Math.round(clamp01(lerp(baseB, 112, stitch * 0.5) / 255) * 255);
      rgba[o + 3] = 255;
    }
  }
  return {
    albedo: { rgba, width: w, height: h },
    normal: heightToNormal(height, w, h, 1.2, true),
  };
}

function createCereNormal(): RgbaTexture {
  const w = 128;
  const h = 128;
  const fbm = makeTiledFbm(8317, 12, 3);
  const height = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      height[y * w + x] = fbm(x / w, y / h);
    }
  }
  return heightToNormal(height, w, h, 0.55, true);
}

// ---------------------------------------------------------------------------
// PUBLIC MATERIAL FACTORY
// ---------------------------------------------------------------------------

/** One painted surface: its colour, its relief and how it shines. */
export interface PaintedSheet {
  albedo: RgbaTexture;
  normal: RgbaTexture;
  orm: RgbaTexture;
}

/** The sheets that take seconds to paint. The scene has them painted in the background (see heavy.ts). */
export interface HeavySheets {
  parchmentBack: RgbaTexture;
  coat: PaintedSheet;
  foldedWing: PaintedSheet;
}

/** The windows' patterns, for the lamps that throw them. */
export function createWindowCookies(): WindowCookies {
  return {
    wallWashCookie: createWallWashCookie(),
    cornerWashCookie: createCornerWashCookie(),
    deskSunCookie: createDeskSunCookie(),
    idleBeamCookie: createIdleBeamCookie(),
  };
}

/** Every sheet that is painted quickly: about a second for all of them, with a gap after each. */
export async function paintLightSheets() {
  const paint = <T>(sheet: () => T | Promise<T>): Promise<T> => breathe().then(sheet);
  return {
    wallNormal: await paint(createWallNormal),
    parchmentNormal: await paint(createParchmentNormal),
    endCapTex: await paint(createParchmentEndCapTextures),
    walnutTex: await paint(createWalnutTextures),
    brassTex: await paint(createBrassTextures),
    waxNormal: await paint(createWaxNormal),
    bolsterAlbedo: await paint(createBolsterAlbedo),
    bolsterNormal: await paint(createBolsterNormal),
    silkTex: await paint(createSilkRibbonTextures),
    strandTex: await paint(createStrandTexture),
    // Tail quills: one feather tile.
    flightTex: await paint(() => createFeatherTextures([{ width: 256, height: 1024, seed: 37, barbs: 150, rake: 0.16, shaft: 0.04, splitChance: 0.012, fray: 0.035, rootTone: 0.72, rootReach: 0.3, centre: 0.06, edge: 0.13 }], 2.0)),
    wingTex: await createWingSheetTextures(),
    downTex: await paint(createDownFeatherTexture),
    eyeTex: await paint(createPigeonEyeAlbedo),
    legTex: await paint(createLegTextures),
    leatherTex: await paint(createLeatherBandTextures),
    cereNormal: await paint(createCereNormal),
    sealShadowTex: await paint(createSealShadowTexture),
    featherShadowTex: await paint(createFeatherShadowTexture),
  };
}

export type PigeonSheets = Awaited<ReturnType<typeof paintLightSheets>> & HeavySheets;

/** One white pixel for every sheet. Materials made with these ask for the same shaders as the real ones. */
export function blankSheets(): PigeonSheets {
  const pixel: RgbaTexture = { rgba: new Uint8Array(4).fill(255), width: 1, height: 1 };
  const sheet = { albedo: pixel, normal: pixel, orm: pixel };
  return {
    wallNormal: pixel,
    parchmentNormal: pixel,
    parchmentBack: pixel,
    endCapTex: sheet,
    walnutTex: sheet,
    brassTex: sheet,
    waxNormal: pixel,
    bolsterAlbedo: pixel,
    bolsterNormal: pixel,
    silkTex: sheet,
    coat: sheet,
    foldedWing: sheet,
    strandTex: pixel,
    flightTex: sheet,
    wingTex: { upper: pixel, under: pixel },
    downTex: pixel,
    eyeTex: pixel,
    legTex: sheet,
    leatherTex: sheet,
    cereNormal: pixel,
    sealShadowTex: pixel,
    featherShadowTex: pixel,
  };
}

export function createPigeonMaterials(sheets: PigeonSheets): PigeonMaterials {
  const blankPaperCanvas = createBlankPaperCanvas('parchment', 1120, 1024);

  return {
    blankPaperCanvas,
    wispProfile: createWispProfile(),
    desk: createDeskMaterial(),
    wall: {
      id: 'pigeon-studio-wall',
      color: '#eadcc8',
      normalTexture: sheets.wallNormal as TextureInput,
      normalStrength: 0.06,
      roughness: 0.92,
      metallic: 0,
    },
    // The right wall is the warm side of the corner: the same plaster with the window's gold on it.
    wallRight: {
      id: 'pigeon-studio-wall-right',
      color: '#e6d5ba',
      normalTexture: sheets.wallNormal as TextureInput,
      normalStrength: 0.06,
      roughness: 0.92,
      metallic: 0,
    },
    floor: createFloorMaterial(),
    // Both faces are cut out along the torn deckle painted into their alpha. The scene sets the
    // colour factor of the three paper materials with its light balance, and their glow in the air.
    parchmentFront: {
      id: 'pigeon-parchment-front',
      emissive: '#f2dcb4',
      emissiveIntensity: 0,
      color: '#ffffff',
      baseColorTexture: blankPaperCanvas as TextureInput,
      normalTexture: sheets.parchmentNormal as TextureInput,
      normalStrength: 0.18,
      roughness: 0.84,
      metallic: 0,
      sheenColor: '#fff7e6',
      sheenRoughness: 0.82,
      alphaCutoff: 0.5,
      doubleSided: false,
    },
    parchmentBack: {
      id: 'pigeon-parchment-back',
      emissive: '#f2dcb4',
      emissiveIntensity: 0,
      color: '#ffffff',
      baseColorTexture: sheets.parchmentBack as TextureInput,
      normalTexture: sheets.parchmentNormal as TextureInput,
      normalStrength: 0.22,
      roughness: 0.84,
      metallic: 0,
      sheenColor: '#fff7e6',
      sheenRoughness: 0.82,
      alphaCutoff: 0.5,
      doubleSided: true,
    },
    parchmentBolster: {
      id: 'pigeon-parchment-bolster',
      emissive: '#f2dcb4',
      emissiveIntensity: 0,
      color: '#ffffff',
      baseColorTexture: sheets.bolsterAlbedo as TextureInput,
      normalTexture: sheets.bolsterNormal as TextureInput,
      uvScale: [4, 1],
      normalStrength: 0.3,
      roughness: 0.84,
      metallic: 0,
      sheenColor: '#fff7e6',
      sheenRoughness: 0.82,
    },
    parchmentEndCap: {
      id: 'pigeon-parchment-endcap',
      color: '#ffffff',
      baseColorTexture: sheets.endCapTex.albedo as TextureInput,
      normalTexture: sheets.endCapTex.normal as TextureInput,
      normalStrength: 0.55,
      roughness: 0.86,
      metallic: 0,
    },
    walnut: {
      id: 'pigeon-walnut',
      color: '#ffffff',
      baseColorTexture: sheets.walnutTex.albedo as TextureInput,
      normalTexture: sheets.walnutTex.normal as TextureInput,
      uvScale: [3, 1],
      normalStrength: 0.45,
      roughness: 0.58,
      metallic: 0,
      clearcoat: 0.08,
      clearcoatRoughness: 0.5,
    },
    brass: {
      id: 'pigeon-brass',
      color: '#ffffff',
      baseColorTexture: sheets.brassTex.albedo as TextureInput,
      metallicRoughnessTexture: sheets.brassTex.orm as TextureInput,
      uvScale: [1, 3],
      // Part dielectric, so the finials take the room's diffuse light instead of mirroring its dark floor.
      metallic: 0.6,
      roughness: 0.9,
    },
    // Sealing wax: a deep brick crimson with a soft satin shine. The scene sets its colour with the
    // light balance, and the hover glow.
    waxSealBase: {
      id: 'wax-seal',
      color: '#7c2520',
      emissive: '#5a0806',
      emissiveIntensity: 0,
      normalTexture: sheets.waxNormal as TextureInput,
      normalStrength: 1,
      roughness: 0.46,
      metallic: 0,
      specularFactor: 0.5,
      clearcoat: 0.3,
      clearcoatRoughness: 0.34,
      clearcoatIor: 1.5,
    },
    // Letters rubbed with gilt wax: a muted gold that sits in the red.
    waxSealText: {
      id: 'wax-seal-text',
      color: '#d9a36c',
      emissive: '#6b4a16',
      emissiveIntensity: 0,
      roughness: 0.45,
      metallic: 0.25,
    },
    // Takes the place of the seal's sun shadow, which is as hard as the seal's own edge.
    sealShadow: {
      id: 'seal-shadow',
      color: '#ffffff',
      baseColorTexture: sheets.sealShadowTex as TextureInput,
      alphaMode: 'BLEND',
      roughness: 1,
      metallic: 0,
      specularFactor: 0,
    },
    silkRibbon: {
      id: 'pigeon-silk-ribbon',
      color: '#ffffff',
      baseColorTexture: sheets.silkTex.albedo as TextureInput,
      normalTexture: sheets.silkTex.normal as TextureInput,
      normalStrength: 0.5,
      roughness: 0.62,
      metallic: 0,
      specularFactor: 0.35,
      sheenColor: '#b85548',
      sheenRoughness: 0.6,
      doubleSided: true,
    },
    // Both painted sheets are matte feather with a soft sheen; the skin's sheet repeats round the bird.
    pigeonCoat: {
      id: 'pigeon-coat',
      color: '#ffffff',
      baseColorTexture: sheets.coat.albedo as TextureInput,
      normalTexture: sheets.coat.normal as TextureInput,
      metallicRoughnessTexture: sheets.coat.orm as TextureInput,
      normalStrength: 0.5,
      wrapS: 'repeat',
      wrapT: 'clamp',
      roughness: 1,
      metallic: 0,
      specularFactor: 0.5,
      sheenColor: '#777677',
      sheenRoughness: 0.5,
    },
    pigeonShield: {
      id: 'pigeon-shield',
      color: '#ffffff',
      baseColorTexture: sheets.foldedWing.albedo as TextureInput,
      normalTexture: sheets.foldedWing.normal as TextureInput,
      metallicRoughnessTexture: sheets.foldedWing.orm as TextureInput,
      normalStrength: 0.5,
      wrapS: 'clamp',
      wrapT: 'clamp',
      roughness: 1,
      metallic: 0,
      specularFactor: 0.5,
      sheenColor: '#777677',
      sheenRoughness: 0.5,
    },
    // Drawn blended and shaded like the skin under them: see `buildThighDown` in pigeon-rig.ts.
    pigeonDown: {
      id: 'pigeon-down',
      color: '#ffffff',
      baseColorTexture: sheets.strandTex as TextureInput,
      alphaMode: 'BLEND',
      roughness: 0.86,
      metallic: 0,
      doubleSided: true,
    },
    pigeonWing: {
      id: 'pigeon-wing',
      color: '#ffffff',
      baseColorTexture: sheets.wingTex.upper as TextureInput,
      roughness: 0.9,
      metallic: 0,
      specularFactor: 0.4,
      sheenColor: '#8e8e8e',
      sheenRoughness: 0.55,
      // Blended for the sake of its root alone (see `createWingSheetTextures`); everywhere else it is solid and keeps its depth.
      alphaMode: 'BLEND',
      depthWrite: true,
    },
    // Shaded with the upper side's normals and never shadowed (see the rig): what it shows is the
    // light coming through the vanes, so it stays matte. Most of that light is carried as glow
    // of the painting itself, so the lining keeps its tone whichever way the wing is turned to
    // the sun; lit by the sun alone it went from cream to brown within one stroke.
    pigeonUnderwing: {
      id: 'pigeon-underwing',
      color: '#7c7c7c',
      baseColorTexture: sheets.wingTex.under as TextureInput,
      emissive: '#ffffff',
      emissiveTexture: sheets.wingTex.under as TextureInput,
      emissiveIntensity: 0.5,
      roughness: 0.95,
      metallic: 0,
      specularFactor: 0.2,
      alphaMode: 'BLEND',
      depthWrite: true,
    },
    // The feathered tail of the flying bird (the perched one's closed tail is painted on the
    // shield's sheet). It wears the flight-feather atlas without its sheen, which turned the dark
    // end pale at flat angles. The emissive stands in for the warm
    // light the sunlit desk throws up under the spread fan; the scene raises it with the fan and
    // keeps it at nothing while the tail is closed (see index.ts).
    pigeonTail: {
      id: 'pigeon-tail',
      color: '#ffffff',
      baseColorTexture: sheets.flightTex.albedo as TextureInput,
      normalTexture: sheets.flightTex.normal as TextureInput,
      metallicRoughnessTexture: sheets.flightTex.orm as TextureInput,
      normalStrength: 0.7,
      alphaMode: 'MASK',
      alphaCutoff: 0.5,
      roughness: 1,
      metallic: 0,
      emissive: '#d9c3a4',
      emissiveIntensity: 0,
    },
    // Horn: a soft broad sheen, not a polish.
    pigeonBill: {
      id: 'pigeon-bill',
      color: '#ffffff',
      roughness: 0.46,
      metallic: 0,
      clearcoat: 0.22,
      clearcoatRoughness: 0.4,
    },
    pigeonCere: {
      id: 'pigeon-cere',
      color: '#ebe6dc',
      normalTexture: sheets.cereNormal as TextureInput,
      normalStrength: 1.0,
      uvScale: 4,
      roughness: 0.96,
      metallic: 0,
    },
    pigeonEyeRing: {
      id: 'pigeon-eyering',
      color: '#d2c8b8',
      roughness: 0.62,
      metallic: 0,
    },
    pigeonEye: {
      id: 'pigeon-eye',
      color: '#ffffff',
      baseColorTexture: sheets.eyeTex as TextureInput,
      roughness: 0.3,
      metallic: 0,
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
    },
    pigeonLeg: {
      id: 'pigeon-leg',
      color: '#ffffff',
      baseColorTexture: sheets.legTex.albedo as TextureInput,
      normalTexture: sheets.legTex.normal as TextureInput,
      normalStrength: 1.0,
      roughness: 0.62,
      metallic: 0,
    },
    leatherBand: {
      id: 'pigeon-leather-band',
      color: '#ffffff',
      baseColorTexture: sheets.leatherTex.albedo as TextureInput,
      normalTexture: sheets.leatherTex.normal as TextureInput,
      normalStrength: 0.48,
      roughness: 0.72,
      metallic: 0,
    },
    downyFeather: {
      id: 'pigeon-downy-feather',
      color: '#ffffff',
      baseColorTexture: sheets.downTex as TextureInput,
      alphaMode: 'BLEND',
      roughness: 0.8,
      metallic: 0,
      sheenColor: '#ffffff',
      sheenRoughness: 0.5,
      sss: 0.8,
      // Light scattered through the vane and the down, which is what makes a feather glow against the sun.
      emissive: '#f6f4f0',
      emissiveIntensity: 0.2,
      doubleSided: true,
    },
    featherShadow: {
      id: 'pigeon-feather-shadow',
      color: '#ffffff',
      baseColorTexture: sheets.featherShadowTex as TextureInput,
      alphaMode: 'BLEND',
      roughness: 1,
      metallic: 0,
      specularFactor: 0,
    },
  };
}
