import type { ContactFormData, DemoId } from './types';

export type PaperTheme = 'parchment' | 'ocean' | 'origami';

export const DEFAULT_PAPER_DIMENSIONS: Record<PaperTheme, readonly [number, number]> = {
  parchment: [1400, 1280],
  ocean: [1536, 1152],
  origami: [1536, 1152],
};

export const DEFAULT_FORM_DATA_BY_DEMO: Record<DemoId, ContactFormData> = {
  scroll: {
    name: 'Robin Hale',
    email: 'robin@example.com',
    message: 'Loved your 3D WebGPU demos — would love to collaborate on an interactive site.',
  },
  bottle: {
    name: 'Robin Hale',
    email: 'robin@example.com',
    message: 'Would love to collaborate on a WebGPU experience.',
  },
  origami: {
    name: 'Robin Hale',
    email: 'robin@example.com',
    message: "Let's build something unforgettable in WebGPU.",
  },
};

const blankCanvasCache = new Map<string, HTMLCanvasElement>();

function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function createGrainTile(seed: number, warmTint: [number, number, number], strength: number): HTMLCanvasElement {
  const size = 256;
  const tile = makeCanvas(size, size);
  const ctx = tile.getContext('2d');
  if (!ctx) return tile;

  const img = ctx.createImageData(size, size);
  const data = img.data;
  const rand = createMulberry32(seed);

  for (let i = 0; i < size * size; i++) {
    const n1 = rand();
    const n2 = rand();
    const centered = (n1 + n2 - 1.0) * 0.5;
    const bright = centered > 0;
    const mag = Math.min(1, Math.abs(centered) * 2.2);
    const idx = i * 4;
    if (bright) {
      data[idx] = 255;
      data[idx + 1] = 253;
      data[idx + 2] = 247;
      data[idx + 3] = Math.round(mag * strength * 0.72);
    } else {
      data[idx] = warmTint[0];
      data[idx + 1] = warmTint[1];
      data[idx + 2] = warmTint[2];
      data[idx + 3] = Math.round(mag * strength);
    }
  }
  ctx.putImageData(img, 0, 0);
  return tile;
}

function drawPaperFibers(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  seed: number,
  count: number,
  darkColor: string,
  lightColor: string,
  maxLengthPx: number,
): void {
  const rand = createMulberry32(seed);
  ctx.save();
  ctx.lineCap = 'round';
  for (let i = 0; i < count; i++) {
    const x = rand() * width;
    const y = rand() * height;
    const angle = rand() * Math.PI * 2;
    const len = (0.25 + rand() * 0.75) * maxLengthPx;
    const bend = (rand() - 0.5) * len * 0.45;
    const x2 = x + Math.cos(angle) * len;
    const y2 = y + Math.sin(angle) * len;
    const cx = (x + x2) * 0.5 - Math.sin(angle) * bend;
    const cy = (y + y2) * 0.5 + Math.cos(angle) * bend;

    ctx.strokeStyle = rand() > 0.38 ? darkColor : lightColor;
    ctx.lineWidth = 0.6 + rand() * 1.1;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(cx, cy, x2, y2);
    ctx.stroke();
  }
  ctx.restore();
}

function hash1(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

function valueNoise1(x: number): number {
  const i = Math.floor(x);
  const f = x - i;
  return hash1(i) + (hash1(i + 1) - hash1(i)) * f * f * (3 - 2 * f);
}

/**
 * How far the torn deckle of the parchment sheet bites in from an edge, as a fraction of the sheet
 * width. `edge` is 0 left, 1 right, 2 top, 3 bottom; `t` runs 0..1 along that edge.
 * The paper canvas and the texture on the back of the sheet both cut their alpha with this, so the
 * two faces tear along the same line.
 */
export function parchmentTearDepth(edge: number, t: number): number {
  const o = edge * 17.31;
  const fibres = 0.0048 * valueNoise1(t * 41 + o) + 0.0034 * valueNoise1(t * 127 + o * 2) + 0.002 * valueNoise1(t * 389 + o * 3);
  // Bites where a strip came away, and on the two long sides the slow, uneven line of a tear by hand.
  const nick = 0.011 * Math.pow(valueNoise1(t * 23 + o * 5), 5);
  const hand = edge < 2 ? 0.007 * valueNoise1(t * 9 + o * 7) + 0.004 * Math.pow(valueNoise1(t * 15 + o * 11), 3) : 0;
  // The bottom edge is the free end of the finished roll, where the tear shows along its whole
  // length: it wanders in long waves. In idle that edge lies hidden under the lower roller.
  const wander = edge === 3 ? 0.013 * valueNoise1(t * 7 + 3.3) + 0.006 * valueNoise1(t * 23 + 8.1) : 0;
  return 0.002 + fibres + nick + hand + wander;
}

/**
 * Signed distance inside the torn outline at sheet coordinate (u, v), in sheet widths: positive on
 * the paper, negative where it has been torn away. `aspect` is sheet height over width.
 */
export function parchmentInset(u: number, v: number, aspect: number): number {
  return Math.min(
    u - parchmentTearDepth(0, v),
    1 - u - parchmentTearDepth(1, v),
    v * aspect - parchmentTearDepth(2, u),
    (1 - v) * aspect - parchmentTearDepth(3, u),
  );
}

/** Tone, then cut, the four torn edges of the parchment sheet. Alpha 0 outside the tear line. */
function tearParchmentEdges(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  const steps = 700;
  // Tear line of each edge in pixels, walking clockwise so the four join into one outline.
  const line = (edge: number, inset = 0): Array<[number, number]> => {
    const pts: Array<[number, number]> = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const d = parchmentTearDepth(edge, edge === 0 || edge === 3 ? 1 - t : t) * width + inset;
      if (edge === 2) pts.push([t * width, d]);
      else if (edge === 1) pts.push([width - d, t * height]);
      else if (edge === 3) pts.push([(1 - t) * width, height - d]);
      else pts.push([d, (1 - t) * height]);
    }
    return pts;
  };
  const outline = [...line(2), ...line(1), ...line(3), ...line(0)];
  const trace = (points: Array<[number, number]>): void => {
    ctx.beginPath();
    points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
  };

  // Handled edges darken, but only close to the tear. Thin washes of shrinking width build a narrow
  // tone that deepens towards the tear without an inner outline, and small blotches along the two
  // side edges make its reach uneven.
  // The top and bottom get none: they lie in the rollers' shadows, where a blotch reads as a ragged
  // shadow edge.
  ctx.save();
  ctx.lineJoin = 'round';
  trace(outline);
  const washes = 12;
  ctx.strokeStyle = 'rgba(150, 112, 62, 0.04)';
  for (let i = 0; i < washes; i++) {
    ctx.lineWidth = width * 0.022 * Math.pow(1 - i / washes, 1.6) + 2;
    ctx.stroke();
  }
  const rand = createMulberry32(60493);
  for (let i = 0; i < 70; i++) {
    const [bx, by] = outline[Math.floor(rand() * outline.length)]!;
    const r = width * (0.008 + rand() * 0.022);
    if (by < height * 0.14 || by > height * 0.86) continue;
    const g = ctx.createRadialGradient(bx, by, 0, bx, by, r);
    g.addColorStop(0, `rgba(150, 110, 60, ${(0.05 + rand() * 0.08).toFixed(3)})`);
    g.addColorStop(1, 'rgba(146, 106, 56, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(bx - r, by - r, r * 2, r * 2);
  }
  // The thickness of the sheet: a thin darker line right on the tear, on the two long sides.
  ctx.strokeStyle = 'rgba(128, 94, 52, 0.3)';
  ctx.lineWidth = 3;
  for (const edge of [1, 0]) {
    ctx.beginPath();
    line(edge).forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.stroke();
  }
  // Keep only what lies inside the tear line: between the two long edges, then between the two short
  // ones. The joined outline would leave a spur at each corner. A hair inside it, so that the front never
  // peeps out from behind the back of the sheet, which is cut along the same line.
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = '#000';
  trace([...line(1, 2), ...line(0, 2)]);
  ctx.fill();
  trace([...line(2, 2), ...line(3, 2)]);
  ctx.fill();
  ctx.restore();
}

function renderBlankPaperInternal(theme: PaperTheme, width: number, height: number): HTMLCanvasElement {
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  if (theme === 'parchment') {
    // Pale cotton-rag sheet, nearly even: only a breath deeper towards the edges.
    const baseGrad = ctx.createRadialGradient(
      width * 0.48,
      height * 0.46,
      width * 0.08,
      width * 0.5,
      height * 0.5,
      Math.max(width, height) * 0.74,
    );
    baseGrad.addColorStop(0, '#f7f0e0');
    baseGrad.addColorStop(0.56, '#f4ecda');
    baseGrad.addColorStop(0.84, '#f0e6d0');
    baseGrad.addColorStop(1, '#e9dcc0');
    ctx.fillStyle = baseGrad;
    ctx.fillRect(0, 0, width, height);

    // Uneven ageing
    const rand = createMulberry32(104729);
    for (let i = 0; i < 28; i++) {
      const cx = rand() * width;
      const cy = rand() * height;
      const r = (0.14 + rand() * 0.28) * Math.max(width, height);
      const isWarm = rand() > 0.35;
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      g.addColorStop(0, isWarm ? 'rgba(181, 150, 104, 0.03)' : 'rgba(255, 251, 242, 0.05)');
      g.addColorStop(1, 'rgba(181, 145, 92, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, width, height);
    }

    const grain = createGrainTile(7711, [146, 118, 82], 22);
    const pat = ctx.createPattern(grain, 'repeat');
    if (pat) {
      ctx.fillStyle = pat;
      ctx.fillRect(0, 0, width, height);
    }

    drawPaperFibers(
      ctx,
      width,
      height,
      90125,
      950,
      'rgba(136, 108, 72, 0.06)',
      'rgba(255, 252, 244, 0.085)',
      width * 0.015,
    );

    // Contact shade where the sheet runs under the two rollers.
    // The upper roller stands between the sheet and the window, so its shade reaches further.
    const topShadow = ctx.createLinearGradient(0, 0, 0, height * 0.14);
    topShadow.addColorStop(0, 'rgba(104, 79, 49, 0.48)');
    topShadow.addColorStop(0.45, 'rgba(116, 89, 56, 0.32)');
    topShadow.addColorStop(0.75, 'rgba(128, 99, 64, 0.09)');
    topShadow.addColorStop(1, 'rgba(128, 99, 64, 0)');
    ctx.fillStyle = topShadow;
    ctx.fillRect(0, 0, width, height * 0.14);

    const botShadow = ctx.createLinearGradient(0, height, 0, height * 0.91);
    botShadow.addColorStop(0, 'rgba(104, 79, 49, 0.24)');
    botShadow.addColorStop(0.55, 'rgba(128, 99, 64, 0.07)');
    botShadow.addColorStop(1, 'rgba(128, 99, 64, 0)');
    ctx.fillStyle = botShadow;
    ctx.fillRect(0, height * 0.91, width, height * 0.09);

    tearParchmentEdges(ctx, width, height);
  } else if (theme === 'ocean') {
    // Even warm ivory. The scene shows this canvas almost unlit, so the tone set here is
    // the tone on screen: keep it flat and only just warm.
    const baseGrad = ctx.createRadialGradient(
      width * 0.5,
      height * 0.5,
      width * 0.2,
      width * 0.5,
      height * 0.5,
      Math.max(width, height) * 0.78,
    );
    baseGrad.addColorStop(0, '#faf7ee');
    baseGrad.addColorStop(1, '#f6f2e7');
    ctx.fillStyle = baseGrad;
    ctx.fillRect(0, 0, width, height);

    const grain = createGrainTile(3319, [168, 160, 142], 11);
    const pat = ctx.createPattern(grain, 'repeat');
    if (pat) {
      ctx.fillStyle = pat;
      ctx.fillRect(0, 0, width, height);
    }

    drawPaperFibers(
      ctx,
      width,
      height,
      44201,
      480,
      'rgba(160, 144, 118, 0.04)',
      'rgba(255, 255, 255, 0.08)',
      width * 0.012,
    );

  } else {
    // 'origami': neutral cotton white. The material multiplies this down to a real paper albedo,
    // so the canvas itself stays near white and carries only tooth. The fold lines are relief, in
    // the scene's normal map.
    const baseGrad = ctx.createLinearGradient(0, 0, width, height);
    baseGrad.addColorStop(0, '#ffffff');
    baseGrad.addColorStop(1, '#fbfbfa');
    ctx.fillStyle = baseGrad;
    ctx.fillRect(0, 0, width, height);

    const grain = createGrainTile(5521, [150, 150, 150], 10);
    const pat = ctx.createPattern(grain, 'repeat');
    if (pat) {
      ctx.fillStyle = pat;
      ctx.fillRect(0, 0, width, height);
    }

    drawPaperFibers(
      ctx,
      width,
      height,
      66412,
      480,
      'rgba(128, 130, 134, 0.035)',
      'rgba(255, 255, 255, 0.06)',
      width * 0.011,
    );
  }

  return canvas;
}

export function createBlankPaperCanvas(
  theme: PaperTheme,
  width?: number,
  height?: number,
): HTMLCanvasElement {
  const [defaultW, defaultH] = DEFAULT_PAPER_DIMENSIONS[theme];
  const w = Math.max(64, Math.round(width ?? defaultW));
  const h = Math.max(64, Math.round(height ?? defaultH));
  const key = `${theme}:${w}x${h}`;

  let cached = blankCanvasCache.get(key);
  if (!cached) {
    cached = renderBlankPaperInternal(theme, w, h);
    blankCanvasCache.set(key, cached);
  }

  const out = makeCanvas(w, h);
  const ctx = out.getContext('2d');
  if (ctx) {
    ctx.drawImage(cached, 0, 0);
  }
  return out;
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const rawParagraphs = text.replace(/\r\n/g, '\n').split('\n');
  const lines: string[] = [];

  for (const para of rawParagraphs) {
    if (lines.length >= maxLines) break;
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }

    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth || !current) {
        current = candidate;
      } else {
        lines.push(current);
        if (lines.length >= maxLines) break;
        current = word;
      }
    }
    if (current && lines.length < maxLines) {
      lines.push(current);
    }
  }

  return lines.slice(0, maxLines);
}

function drawSpacedCenteredText(
  ctx: CanvasRenderingContext2D,
  text: string,
  centerX: number,
  y: number,
  letterSpacing: number,
): void {
  const chars = Array.from(text);
  let totalWidth = 0;
  for (let i = 0; i < chars.length; i++) {
    totalWidth += ctx.measureText(chars[i]!).width;
    if (i < chars.length - 1) totalWidth += letterSpacing;
  }

  let cursor = centerX - totalWidth * 0.5;
  ctx.textAlign = 'left';
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    ctx.fillText(ch, cursor, y);
    cursor += ctx.measureText(ch).width + letterSpacing;
  }
}

function drawParchmentOrnament(ctx: CanvasRenderingContext2D, cx: number, y: number, span: number): void {
  ctx.save();
  ctx.strokeStyle = 'rgba(134, 108, 82, 0.72)';
  ctx.fillStyle = 'rgba(134, 108, 82, 0.72)';
  ctx.lineWidth = Math.max(1.5, span * 0.0055);
  ctx.lineCap = 'round';

  const half = span * 0.5;
  const gap = span * 0.09;

  // Left and right tapered rules
  ctx.beginPath();
  ctx.moveTo(cx - half, y);
  ctx.lineTo(cx - gap, y);
  ctx.moveTo(cx + gap, y);
  ctx.lineTo(cx + half, y);
  ctx.stroke();

  // Delicate central scroll filigree
  const s = span * 0.036;
  ctx.beginPath();
  ctx.arc(cx, y + s * 0.35, s * 0.55, 0, Math.PI * 2);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(cx - gap * 0.9, y);
  ctx.bezierCurveTo(cx - gap * 0.55, y - s * 1.1, cx - s * 1.1, y + s * 1.2, cx - s * 0.55, y + s * 0.35);
  ctx.moveTo(cx + gap * 0.9, y);
  ctx.bezierCurveTo(cx + gap * 0.55, y - s * 1.1, cx + s * 1.1, y + s * 1.2, cx + s * 0.55, y + s * 0.35);
  ctx.stroke();

  ctx.restore();
}

export function renderFormCanvas(theme: PaperTheme, data: ContactFormData): HTMLCanvasElement {
  const [w, h] = DEFAULT_PAPER_DIMENSIONS[theme];

  const canvas = createBlankPaperCanvas(theme, w, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const sans = 'Inter, "Segoe UI", system-ui, -apple-system, sans-serif';

  if (theme === 'parchment') {
    // The same layout as the live form (`.parchment-*` in styles.css), as fractions of the sheet.
    const padX = w * 0.11;
    const contentW = w - padX * 2;
    const colGap = w * 0.043;
    const colW = (contentW - colGap) * 0.5;
    const rightColX = padX + colW + colGap;

    ctx.fillStyle = '#3d2c1d';
    ctx.font = `500 ${Math.round(w * 0.03)}px ${sans}`;
    ctx.textBaseline = 'middle';
    drawSpacedCenteredText(ctx, 'SEND A DISPATCH', w * 0.5, h * 0.163, w * 0.0044);

    drawParchmentOrnament(ctx, w * 0.5, h * 0.199, w * 0.25);

    // Field labels (Name, Email)
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#5b4733';
    ctx.font = `400 ${Math.round(w * 0.0262)}px ${sans}`;
    ctx.fillText('Name', padX, h * 0.288);
    ctx.fillText('Email', rightColX, h * 0.288);

    // Field values
    ctx.fillStyle = '#1a130d';
    ctx.font = `400 ${Math.round(w * 0.0314)}px ${sans}`;
    ctx.fillText(data.name || '', padX, h * 0.345, colW);
    ctx.fillText(data.email || '', rightColX, h * 0.345, colW);

    // Hairline underlines for Name & Email
    ctx.strokeStyle = 'rgba(126, 105, 82, 0.74)';
    ctx.lineWidth = Math.max(1.5, w * 0.0018);
    ctx.beginPath();
    ctx.moveTo(padX, h * 0.366);
    ctx.lineTo(padX + colW, h * 0.366);
    ctx.moveTo(rightColX, h * 0.366);
    ctx.lineTo(rightColX + colW, h * 0.366);
    ctx.stroke();

    // Message label
    ctx.fillStyle = '#5b4733';
    ctx.font = `400 ${Math.round(w * 0.0262)}px ${sans}`;
    ctx.fillText('Message', padX, h * 0.443);

    // Four ruled lines, the text sitting just above them
    const firstRuleY = h * 0.5095;
    const lineStep = h * 0.0514;
    ctx.strokeStyle = 'rgba(150, 129, 102, 0.56)';
    ctx.lineWidth = Math.max(1.2, w * 0.0014);
    for (let i = 0; i < 4; i++) {
      const ly = firstRuleY + i * lineStep;
      ctx.beginPath();
      ctx.moveTo(padX, ly);
      ctx.lineTo(w - padX, ly);
      ctx.stroke();
    }

    ctx.fillStyle = '#1a130d';
    ctx.font = `400 ${Math.round(w * 0.0314)}px ${sans}`;
    const msgLines = wrapTextLines(ctx, data.message || '', contentW, 4);
    for (let i = 0; i < msgLines.length; i++) {
      ctx.fillText(msgLines[i]!, padX, firstRuleY + i * lineStep - h * 0.0135, contentW);
    }
  } else if (theme === 'ocean') {
    // Row positions match the DOM form (measured on the idle frame), as for the origami sheet below.
    const labelX = w * 0.085;
    const valueX = w * 0.275;
    const rightX = w * 0.915;
    const valueW = rightX - valueX;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';

    // Labels
    ctx.fillStyle = '#1b2228';
    ctx.font = `600 ${Math.round(w * 0.032)}px ${sans}`;
    ctx.fillText('Name:', labelX, h * 0.196);
    ctx.fillText('Email:', labelX, h * 0.3283);
    ctx.fillText('Message:', labelX, h * 0.467);

    // Values
    ctx.fillStyle = '#1e252b';
    ctx.font = `400 ${Math.round(w * 0.032)}px ${sans}`;
    ctx.fillText(data.name || '', valueX, h * 0.196, valueW);
    ctx.fillText(data.email || '', valueX, h * 0.3283, valueW);

    const msgLines = wrapTextLines(ctx, data.message || '', valueW, 3);
    const lineStep = h * 0.064;
    for (let i = 0; i < msgLines.length; i++) {
      ctx.fillText(msgLines[i]!, valueX, h * 0.4627 + i * lineStep, valueW);
    }

    // Hairlines
    ctx.strokeStyle = 'rgba(96, 86, 72, 0.8)';
    ctx.lineWidth = Math.max(1.5, w * 0.0019);
    ctx.beginPath();
    ctx.moveTo(valueX, h * 0.2342);
    ctx.lineTo(rightX, h * 0.2342);
    ctx.moveTo(valueX, h * 0.3652);
    ctx.lineTo(rightX, h * 0.3652);
    ctx.moveTo(valueX, h * 0.6333);
    ctx.lineTo(rightX, h * 0.6333);
    ctx.stroke();

    // Subtle textarea corner grip hatch
    ctx.strokeStyle = 'rgba(130, 124, 114, 0.55)';
    ctx.lineWidth = Math.max(1.2, w * 0.0011);
    ctx.beginPath();
    ctx.moveTo(rightX - w * 0.012, h * 0.6243);
    ctx.lineTo(rightX - w * 0.003, h * 0.6123);
    ctx.moveTo(rightX - w * 0.006, h * 0.6243);
    ctx.lineTo(rightX - w * 0.003, h * 0.6203);
    ctx.stroke();
  } else {
    // 'origami'. Row positions match the DOM form the visitor typed into (measured on the idle
    // frame), so the text does not shift when the canvas replaces it on Send. The message row
    // starts below the middle of the card: the fold the plane is made on runs there.
    const labelX = w * 0.115;
    const valueX = w * 0.275;
    const rightX = w * 0.885;
    const valueW = rightX - valueX;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';

    // Labels
    ctx.fillStyle = '#1b2638';
    ctx.font = `500 ${Math.round(w * 0.0295)}px ${sans}`;
    ctx.fillText('Name:', labelX, h * 0.273);
    ctx.fillText('Email:', labelX, h * 0.394);
    ctx.fillText('Message:', labelX, h * 0.548);

    // Values print darker than labels so they stay legible on the folding mesh.
    ctx.fillStyle = '#080e1a';
    ctx.font = `500 ${Math.round(w * 0.0308)}px ${sans}`;
    ctx.fillText(data.name || '', valueX, h * 0.273, valueW);
    ctx.fillText(data.email || '', valueX, h * 0.394, valueW);

    const msgLines = wrapTextLines(ctx, data.message || '', valueW, 3);
    const lineStep = h * 0.068;
    for (let i = 0; i < msgLines.length; i++) {
      ctx.fillText(msgLines[i]!, valueX, h * 0.548 + i * lineStep, valueW);
    }

    // Crisp high-contrast editorial slate hairlines
    ctx.strokeStyle = 'rgba(22, 36, 58, 0.52)';
    ctx.lineWidth = Math.max(2.0, w * 0.0019);
    ctx.beginPath();
    ctx.moveTo(valueX, h * 0.309);
    ctx.lineTo(rightX, h * 0.309);
    ctx.moveTo(valueX, h * 0.43);
    ctx.lineTo(rightX, h * 0.43);
    ctx.moveTo(valueX, h * 0.704);
    ctx.lineTo(rightX, h * 0.704);
    ctx.stroke();
  }

  return canvas;
}
