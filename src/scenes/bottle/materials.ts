import { defineMaterial } from '@gelatin/engine';
import type { MaterialDesc, MaterialInput } from '@gelatin/engine';
import { breathe } from '../../core/viewer-util';

export interface ProceduralTextureRgba {
  readonly rgba: Uint8Array;
  readonly width: number;
  readonly height: number;
}

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2D(ix: number, iy: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function tileableValueNoise(u: number, v: number, periodX: number, periodY: number, seed: number): number {
  const x = u * periodX;
  const y = v * periodY;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const ix0 = ((x0 % periodX) + periodX) % periodX;
  const iy0 = ((y0 % periodY) + periodY) % periodY;
  const ix1 = (ix0 + 1) % periodX;
  const iy1 = (iy0 + 1) % periodY;
  const n00 = hash2D(ix0, iy0, seed);
  const n10 = hash2D(ix1, iy0, seed);
  const n01 = hash2D(ix0, iy1, seed);
  const n11 = hash2D(ix1, iy1, seed);
  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

function tileableFbm(u: number, v: number, basePeriodX: number, basePeriodY: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let px = basePeriodX;
  let py = basePeriodY;
  for (let i = 0; i < octaves; i++) {
    sum += tileableValueNoise(u, v, px, py, seed + i * 131) * amp;
    norm += amp;
    amp *= 0.5;
    px *= 2;
    py *= 2;
  }
  return norm > 0 ? sum / norm : 0.5;
}

function smoothstepJs(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function smoothstep01(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
}

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

function heightFieldToNormalRgba(height: Float32Array, width: number, heightPx: number, strength: number): ProceduralTextureRgba {
  const rgba = new Uint8Array(width * heightPx * 4);
  for (let y = 0; y < heightPx; y++) {
    const ym = (y - 1 + heightPx) % heightPx;
    const yp = (y + 1) % heightPx;
    for (let x = 0; x < width; x++) {
      const xm = (x - 1 + width) % width;
      const xp = (x + 1) % width;
      const hL = height[y * width + xm] ?? 0;
      const hR = height[y * width + xp] ?? 0;
      const hU = height[ym * width + x] ?? 0;
      const hD = height[yp * width + x] ?? 0;
      const dx = (hL - hR) * strength;
      const dy = (hU - hD) * strength;
      const invLen = 1 / Math.hypot(dx, dy, 1);
      const o = (y * width + x) * 4;
      rgba[o] = clampByte((dx * invLen * 0.5 + 0.5) * 255);
      rgba[o + 1] = clampByte((dy * invLen * 0.5 + 0.5) * 255);
      rgba[o + 2] = clampByte((invLen * 0.5 + 0.5) * 255);
      rgba[o + 3] = 255;
    }
  }
  return { rgba, width, height: heightPx };
}

/** The engine's own clear glass, for backends that cannot run the pass in `glass.ts`. */
export function createSeaGlassMaterial(): MaterialInput {
  return {
    id: 'sea-glass',
    color: '#ffffff',
    // Any roughness blurs what is inside the bottle.
    roughness: 0,
    metallic: 0,
    transmission: 0.996,
    ior: 1.5,
    thickness: 0.04,
    dispersion: 0.012,
    absorption: [4.5, 1.1, 1.9],
    doubleSided: false,
    depthWrite: true,
  };
}

/**
 * Natural cork: pressed granules a few millimetres across, each a shade of its own, with small dark
 * pits of no one shape or direction between them, and no gloss. The texture tiles, and `uvScale`
 * is a whole number round the cork so there is no seam.
 */
export async function createCorkMaterial(): Promise<MaterialInput> {
  const size = 1024;
  const albedo = new Uint8Array(size * size * 4);
  const orm = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size);
  const rng = createRng(48271);

  // One tile is about 20 cm round the cork, so 84 granules across it are a little over 2 mm each.
  const GRANULES = 84;
  for (let y = 0; y < size; y++) {
    if (y % 64 === 0) await breathe();
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // The nearest granule: its distance and which one it is.
      const gx = u * GRANULES;
      const gy = v * GRANULES;
      let near = 9;
      let tone = 0.5;
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          const cx = Math.floor(gx) + i;
          const cy = Math.floor(gy) + j;
          const wx = ((cx % GRANULES) + GRANULES) % GRANULES;
          const wy = ((cy % GRANULES) + GRANULES) % GRANULES;
          const dx = cx + 0.15 + 0.7 * hash2D(wx, wy, 31) - gx;
          const dy = cy + 0.15 + 0.7 * hash2D(wx, wy, 57) - gy;
          const d = dx * dx + dy * dy;
          if (d < near) {
            near = d;
            tone = hash2D(wx, wy, 83);
          }
        }
      }
      const dome = Math.max(0, 1 - near * 1.6);
      const macro = tileableFbm(u, v, 5, 6, 4, 17);
      const fine = tileableFbm(u, v, 70, 90, 2, 211);
      const speck = tileableValueNoise(u, v, 190, 230, 419);
      height[y * size + x] = 0.5 + dome * 0.11 + (macro - 0.5) * 0.1 + (fine - 0.5) * 0.16 + (speck - 0.5) * 0.08;

      // Darker in the seams between granules.
      const shade = 0.84 + 0.13 * tone + 0.05 * dome + (macro - 0.5) * 0.14 + (fine - 0.5) * 0.06 + (speck - 0.5) * 0.05;
      const o = (y * size + x) * 4;
      albedo[o] = clampByte(240 * shade);
      albedo[o + 1] = clampByte(198 * shade);
      albedo[o + 2] = clampByte(148 * shade);
      albedo[o + 3] = 255;

      orm[o] = clampByte((0.82 + 0.18 * dome) * 255);
      orm[o + 1] = clampByte((0.9 + (1 - fine) * 0.09) * 255);
      orm[o + 2] = 0;
      orm[o + 3] = 255;
    }
  }

  interface CorkPit {
    readonly x: number;
    readonly y: number;
    readonly rx: number;
    readonly ry: number;
    readonly angle: number;
    readonly dark: number;
    readonly seed: number;
  }
  const pits: CorkPit[] = [];
  const addPits = (count: number, len: [number, number], wid: [number, number], lean: number, dark: [number, number]): void => {
    for (let i = 0; i < count; i++) {
      pits.push({
        x: rng(),
        y: rng(),
        rx: len[0] + Math.pow(rng(), 1.8) * (len[1] - len[0]),
        ry: wid[0] + rng() * (wid[1] - wid[0]),
        angle: (rng() - 0.5) * lean,
        dark: dark[0] + rng() * (dark[1] - dark[0]),
        seed: rng() * 1000,
      });
    }
  };
  // Half sizes, as shares of the tile. The stopper is a hand across, and its pits are to scale: they
  // have to show from three metres off. Rounded pits 4 to 9 mm across, turned any way
  addPits(80, [0.011, 0.024], [0.009, 0.017], 3.14, [0.4, 0.62]);
  // A few short ones lying round the cork
  addPits(20, [0.02, 0.036], [0.007, 0.011], 0.7, [0.4, 0.6]);
  // Specks
  addPits(320, [0.0035, 0.0075], [0.003, 0.006], 3.14, [0.3, 0.6]);

  for (const pit of pits) {
    const cosA = Math.cos(pit.angle);
    const sinA = Math.sin(pit.angle);
    const bound = Math.max(pit.rx, pit.ry) * 1.5;
    const minPx = Math.floor((pit.x - bound) * size);
    const maxPx = Math.ceil((pit.x + bound) * size);
    const minPy = Math.floor((pit.y - bound) * size);
    const maxPy = Math.ceil((pit.y + bound) * size);
    for (let py = minPy; py <= maxPy; py++) {
      const wy = ((py % size) + size) % size;
      const dy = py / size - pit.y;
      for (let px = minPx; px <= maxPx; px++) {
        const wx = ((px % size) + size) % size;
        const dx = px / size - pit.x;
        const lx = (dx * cosA + dy * sinA) / pit.rx;
        const ly = (-dx * sinA + dy * cosA) / pit.ry;
        // A crumbled outline: the rim bulges and bites in as one goes round it.
        const round = Math.atan2(ly, lx);
        const ragged =
          0.74 + 0.2 * Math.sin(round * 2 + pit.seed) + 0.16 * Math.sin(round * 3 + pit.seed * 1.7) + 0.1 * Math.sin(round * 5 + pit.seed * 2.3);
        const d2 = (lx * lx + ly * ly) / (ragged * ragged);
        if (d2 >= 1) continue;
        // Hard-edged: a pit is a hole with a floor, not a dimple.
        const cover = 1 - smoothstep01((d2 - 0.5) / 0.5);
        const idx = wy * size + wx;
        const o = idx * 4;
        height[idx] = (height[idx] ?? 0.5) - 0.3 * cover;
        const keep = 1 - pit.dark * cover;
        albedo[o] = clampByte((albedo[o] ?? 0) * keep);
        albedo[o + 1] = clampByte((albedo[o + 1] ?? 0) * keep * 0.9);
        albedo[o + 2] = clampByte((albedo[o + 2] ?? 0) * keep * 0.8);
        orm[o] = clampByte((orm[o] ?? 0) * (1 - 0.4 * cover));
      }
    }
  }

  const albedoTex = { rgba: albedo, width: size, height: size };
  await breathe();

  return {
    id: 'natural-cork',
    color: '#ffffff',
    roughness: 0.96,
    metallic: 0,
    specularFactor: 0.25,
    baseColorTexture: albedoTex,
    // Cork is translucent enough to glow a little from within. Without this its shaded
    // side is lit only by the teal ground bounce and turns green-black.
    emissive: '#e8d4bc',
    emissiveTexture: albedoTex,
    emissiveIntensity: 0.28,
    normalTexture: heightFieldToNormalRgba(height, size, size, 3.6),
    normalStrength: 0.8,
    metallicRoughnessTexture: { rgba: orm, width: size, height: size },
    aoStrength: 0.4,
    uvScale: [2, 1.2],
  };
}

/**
 * Sand under shallow water, with an animated honeycomb of caustics. Only used where the sea
 * passes in `sea.ts` cannot run.
 */
export function createSeabedMaterial(): MaterialDesc {
  return defineMaterial(
    ({ pos, time, fbm, vec2, vec3, sin, mix, smoothstep, color }) => {
      // Sand ripples
      const p = pos.xz;
      const warp = fbm(p.mul(0.55), 3).sub(0.5).mul(1.2);
      const rip = sin(p.x.mul(3.4).add(p.y.mul(2.1)).add(warp)).mul(0.5).add(0.5);
      const grain = fbm(p.mul(4.5), 3);

      // Warm sand close by, deep teal further out
      const shallowMask = smoothstep(-9.5, -0.4, pos.z);
      const nearBay = smoothstep(-5.2, 1.8, pos.z);

      const sandBase = mix(color('#aa9f84'), color('#d8c8a2'), rip.mul(0.55).add(grain.mul(0.45)));
      const shallowSand = mix(color('#3b98a1'), sandBase, 0.62);
      const offshoreSea = mix(color('#0f5b6c'), color('#258291'), grain.mul(0.45).add(rip.mul(0.35)));
      const floorCol = mix(offshoreSea, shallowSand, shallowMask);

      // Two Voronoi nets drifting against each other
      const drift1 = vec2(time.mul(0.22), time.mul(-0.16));
      const drift2 = vec2(time.mul(-0.17), time.mul(0.20));
      const cWarp = vec2(
        fbm(p.mul(1.05).add(drift1.mul(0.5)), 2).sub(0.5).mul(0.28),
        fbm(p.mul(1.05).add(vec2(7.3, 4.1)).add(drift2.mul(0.5)), 2).sub(0.5).mul(0.28),
      );
      const v1 = vec3(p.x.mul(1.75).add(drift1.x).add(cWarp.x), p.y.mul(1.75).add(drift1.y).add(cWarp.y), time.mul(0.2)).voronoiEdge();
      const v2 = vec3(p.x.mul(2.85).add(drift2.x).sub(cWarp.y), p.y.mul(2.85).add(drift2.y).add(cWarp.x), time.mul(-0.16).add(3.7)).voronoiEdge();

      // Thin lines, brightest where the two nets cross
      const web1 = smoothstep(0.105, 0.0, v1);
      const web2 = smoothstep(0.085, 0.0, v2);
      const web = web1.mul(0.85).add(web2.mul(0.42)).add(web1.mul(web2).mul(1.1)).clamp(0.0, 1.5);
      const causticMask = nearBay.mul(0.92).add(shallowMask.mul(0.18)).clamp(0.0, 1.0);
      const causticGlow = web.mul(causticMask);

      const litColor = mix(floorCol, color('#fff4d0'), causticGlow.mul(0.62).clamp(0.0, 0.92));
      const emissive = color('#ffe8b3').mul(causticGlow.mul(0.82)).add(color('#1a6f7f').mul(shallowMask.neg().add(1.0)).mul(0.14));

      return {
        color: litColor,
        roughness: mix(0.84, 0.92, shallowMask),
        metallic: 0.0,
        height: rip.mul(0.38).add(grain.mul(0.18)),
        emissive,
      };
    },
    { id: 'seabed-sand', bandLimit: true },
  );
}

/**
 * Jute: dry, brown-grey fibres with no gloss. The twist is geometry (see `twistedCord`), so
 * the texture only carries the fibres that lie along each ply.
 */
export function createHempTwineMaterial(): MaterialInput {
  const size = 128;
  const albedo = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const fiber = tileableFbm(u, v, 6, 40, 3, 709);
      const fleck = tileableValueNoise(u, v, 24, 64, 1213);
      height[y * size + x] = fiber * 0.7 + fleck * 0.3;

      const shade = 0.86 + (fiber - 0.5) * 0.36 + (fleck - 0.5) * 0.14;
      const o = (y * size + x) * 4;
      albedo[o] = clampByte(182 * shade);
      albedo[o + 1] = clampByte(144 * shade);
      albedo[o + 2] = clampByte(100 * shade);
      albedo[o + 3] = 255;
    }
  }

  return {
    id: 'hemp-twine',
    color: '#ffffff',
    roughness: 0.95,
    metallic: 0,
    specularFactor: 0.2,
    sheenColor: '#cdbb9c',
    sheenRoughness: 0.6,
    // Thin dry fibres pass light; without this the shaded side goes olive under the sea's bounce.
    emissive: '#a88a64',
    emissiveIntensity: 0.42,
    baseColorTexture: { rgba: albedo, width: size, height: size },
    normalTexture: heightFieldToNormalRgba(height, size, size, 5.0),
    normalStrength: 1.0,
  };
}

/**
 * The written face in idle and once rolled, as [emissive strength, linear base colour].
 * Idle is nearly all emissive over a dark base, so scene light cannot tint or grade the card
 * and it shows at about (248, 245, 234). Rolled is real paper albedo with a trace of glow.
 */
export const CARD_FACE_IDLE = { emissive: 2.2, color: [0.16, 0.15, 0.125] } as const;
export const CARD_FACE_ROLLED = { emissive: 0.1, color: [0.80, 0.76, 0.66] } as const;

/**
 * Written face of the stationery. The sun is behind the idle card, so the form canvas is
 * also the emissive map: the card shows at the canvas's own tone, evenly, and the ink stays
 * dark. The scene fades the emissive out as the sheet rolls so the scroll takes real shading.
 */
export function createStationeryMaterial(initialCanvas: HTMLCanvasElement): MaterialInput {
  const size = 256;
  const height = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      height[y * size + x] = tileableFbm(u, v, 28, 28, 3, 1993);
    }
  }
  const normalMap = heightFieldToNormalRgba(height, size, size, 0.45);

  return {
    id: 'stationery-paper',
    color: [...CARD_FACE_IDLE.color],
    roughness: 0.98,
    metallic: 0,
    specularFactor: 0.0,
    doubleSided: false,
    baseColorTexture: initialCanvas,
    emissive: '#ffffff',
    emissiveTexture: initialCanvas,
    emissiveIntensity: CARD_FACE_IDLE.emissive,
    normalTexture: { ...normalMap, uvScale: [5, 4] },
    normalStrength: 0.12,
  };
}

/**
 * Outer face of the rolled sheet: warm white cotton paper. Its colour is flat, because block
 * compression breaks a near-white texture into blotches; the mesh's vertex colours carry the
 * shade under the seam and the twine, and the normal map the grain.
 */
export function createStationeryBackMaterial(): MaterialInput {
  const size = 256;
  const height = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      height[y * size + x] = tileableFbm(u, v, 24, 24, 3, 2713) * 0.7 + tileableFbm(u, v, 8, 28, 2, 3109) * 0.3;
    }
  }

  return {
    id: 'stationery-paper-back',
    color: [0.8, 0.76, 0.68],
    // Matte: any gloss draws a bright line down the roll and it reads as a pipe.
    roughness: 1,
    metallic: 0,
    specularFactor: 0,
    doubleSided: false,
    // A trace of glow stands in for light scattered inside the roll.
    emissive: '#f6ead2',
    emissiveIntensity: 0.5,
    normalTexture: { ...heightFieldToNormalRgba(height, size, size, 0.65), uvScale: [5, 4] },
    normalStrength: 0.6,
  };
}

/** The dark between the turns of paper, seen at the ends of the roll. */
export function createScrollCoreMaterial(): MaterialInput {
  return {
    id: 'scroll-core',
    color: '#75654f',
    roughness: 1,
    metallic: 0,
    specularFactor: 0,
  };
}

/**
 * Soft shadow the idle card drops on the scene behind it. Unlit black; the mesh carries the
 * falloff as vertex alpha, and the scene fades `opacity` out when the card starts to roll.
 */
export function createCardShadowMaterial(): MaterialInput {
  return {
    id: 'card-shadow',
    color: '#06222a',
    unlit: true,
    roughness: 1,
    metallic: 0,
    specularFactor: 0,
    opacity: 1,
    alphaMode: 'BLEND',
  };
}

/**
 * A mist bead as the lens sees it: out of focus, so a soft bright disc with a slightly
 * brighter rim, added over the scene. Drawn on a quad the scene turns to face the camera.
 */
export function createSeaMistDropletMaterial(): MaterialInput {
  const size = 64;
  const rgba = new Uint8Array(size * size * 4);
  const half = (size - 1) * 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const r = Math.hypot((x - half) / half, (y - half) / half);
      const disc = 1 - smoothstepJs(0.62, 0.98, r);
      const rim = Math.exp(-Math.pow((r - 0.66) / 0.16, 2));
      const core = Math.exp(-Math.pow(r / 0.3, 2));
      const v = Math.min(1, disc * (0.42 + 0.3 * rim + 0.5 * core));
      const o = (y * size + x) * 4;
      rgba[o] = 255;
      rgba[o + 1] = 250;
      rgba[o + 2] = 238;
      rgba[o + 3] = clampByte(v * 255);
    }
  }
  const tex = { rgba, width: size, height: size };
  return {
    id: 'sea-mist-droplet',
    color: '#000000',
    roughness: 1,
    metallic: 0,
    specularFactor: 0,
    opacity: 1,
    alphaMode: 'BLEND',
    blending: 'additive',
    doubleSided: true,
    depthWrite: false,
    baseColorTexture: tex,
    emissive: '#fff6e0',
    emissiveTexture: tex,
    emissiveIntensity: 2.2,
  };
}
