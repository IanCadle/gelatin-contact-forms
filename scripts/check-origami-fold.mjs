#!/usr/bin/env node
/* Checks that the origami rig stays a real fold of one sheet at every progress value.
 *   node --experimental-strip-types scripts/check-origami-fold.mjs [path/to/origami-geom.ts]
 * It only reads the public rig (meshes, UVs, evaluate), so it survives a change of crease pattern.
 * Facets are recovered from the meshes: UVs give the flat sheet, shared vertices give the facets.
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.resolve(process.argv[2] ?? path.join(root, 'src/scenes/origami/origami-geom.ts'));
const G = await import(pathToFileURL(file).href);

const MM = 1e-3;
const LIMIT = {
  rigid: 0.8 * MM,        // facet edge length error; a facet may never stretch by more
  bend: 30 * MM,          // how much shorter a chord across a facet may get while the corner curl is up (paper bends; its mesh edges still keep their length)
  crease: 1.6 * MM,       // gap between neighbouring midplanes along their shared crease (one sheet thickness, 1.4 mm, and a little slack)
  tip: [0.3 * MM, 0.65 * MM], // whole stack at the nose
  tail: 2 * MM,
  zGap: 0.12 * MM,        // closest two overlapping surfaces that face the same way may come
};
const STEPS = 200;
const FOLDED_FROM = 0.57;
const CURL_UNTIL = 0.42; // the curled corner is pressed flat before the keel and wings fold; from here every facet is rigid

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(...a);
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const unit = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

const rig = G.createOrigamiPaperRig();
const rest = (mesh, i) => [(mesh.uvs[i * 2] - 0.5) * G.PAPER_WIDTH, (mesh.uvs[i * 2 + 1] - 0.5) * G.PAPER_HEIGHT];

/** Facets = triangles with real area on the flat sheet, joined by shared vertices. */
function facetsOf(mesh) {
  const parent = new Map();
  const find = (i) => { while (parent.get(i) !== i) i = parent.get(i); return i; };
  const tris = [];
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const ids = [...mesh.indices.slice(t, t + 3)];
    const [a, b, c] = ids.map((i) => rest(mesh, i));
    if (Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) < 1e-6) continue;
    tris.push(ids);
    for (const i of ids) if (!parent.has(i)) parent.set(i, i);
    parent.set(find(ids[1]), find(ids[0]));
    parent.set(find(ids[2]), find(ids[0]));
  }
  const byRoot = new Map();
  for (const ids of tris) {
    const r = find(ids[0]);
    if (!byRoot.has(r)) byRoot.set(r, { tris: [], verts: new Set() });
    const f = byRoot.get(r);
    f.tris.push(ids);
    ids.forEach((i) => f.verts.add(i));
  }
  return [...byRoot.values()].map((f) => {
    const verts = [...f.verts].map((i) => ({ i, xz: rest(mesh, i) }));
    const c = verts.reduce((s, v) => [s[0] + v.xz[0] / verts.length, s[1] + v.xz[1] / verts.length], [0, 0]);
    return { tris: f.tris, verts, c };
  });
}
const key = (xz) => `${xz[0].toFixed(4)},${xz[1].toFixed(4)}`;
const same = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-4;
const front = facetsOf(rig.frontMesh);
const back = facetsOf(rig.backMesh);
const facets = front.map((f) => ({ front: f, back: back.find((b) => same(b.c, f.c)) }));
if (facets.some((f) => !f.back) || back.length !== front.length) throw new Error('front and back facets do not match');

const at = (arr, i) => [arr[i * 3], arr[i * 3 + 1], arr[i * 3 + 2]];
const isApex = (xz) => same(xz, [0, -G.PAPER_HALF_H]);
const isRear = (xz) => Math.abs(xz[1] - G.PAPER_HALF_H) < 1e-4;

const worst = {};
const fails = [];
const note = (name, value, p, bad, better = Math.max) => {
  const w = worst[name];
  if (!w || better(w.value, value) !== w.value) worst[name] = { value, p };
  if (bad) fails.push({ name, value, p });
};

/** Point where segment a-b passes through triangle t, away from the triangle's own border. */
function pierces(a, b, [t0, t1, t2]) {
  const e1 = sub(t1, t0), e2 = sub(t2, t0), n = cross(e1, e2), d = sub(b, a);
  const den = dot(n, d);
  if (Math.abs(den) < 1e-12) return false;
  const s = dot(n, sub(t0, a)) / den;
  if (s <= 0 || s >= 1) return false;
  const q = sub(mix(a, b, s), t0), nn = dot(n, n);
  const v = dot(cross(q, e2), n) / nn, w = dot(cross(e1, q), n) / nn;
  return v > 0.004 && w > 0.004 && v + w < 0.996;
}

const layerSide = new Map();
for (let step = 0; step <= STEPS; step++) {
  const p = step / STEPS;
  rig.evaluate(G.evaluateFoldAngles(p));

  let bad = 0;
  for (const a of [rig.frontPositions, rig.backPositions, rig.frontNormals, rig.backNormals]) for (const x of a) if (!Number.isFinite(x)) bad++;
  for (const n of [rig.frontNormals, rig.backNormals]) for (let i = 0; i < n.length / 3; i++) if (Math.abs(len(at(n, i)) - 1) > 1e-3) bad++;
  note('bad numbers or normals', bad, p, bad > 0);

  // Midplane of every facet: mean of its front and back surface at the same point of the sheet.
  const mids = facets.map((f) => {
    const m = new Map();
    for (const v of f.front.verts) m.set(key(v.xz), { xz: v.xz, pos: mix(at(rig.frontPositions, v.i), at(rig.backPositions, f.back.verts.find((b) => same(b.xz, v.xz)).i), 0.5) });
    return m;
  });

  for (const m of mids) {
    const v = [...m.values()];
    for (let i = 0; i < v.length; i++) for (let j = i + 1; j < v.length; j++) {
      const e = len(sub(v[i].pos, v[j].pos)) - Math.hypot(v[i].xz[0] - v[j].xz[0], v[i].xz[1] - v[j].xz[1]);
      note('stretch mm', e / MM, p, e > LIMIT.rigid);
      note('shrink mm', -e / MM, p, -e > (p > 0 && p < CURL_UNTIL ? LIMIT.bend : LIMIT.rigid));
    }
  }
  // Bending is allowed, stretching is not: every mesh edge keeps its flat length at all times.
  facets.forEach((f, i) => {
    for (const t of f.front.tris) for (let k = 0; k < 3; k++) {
      const [a, b] = [t[k], t[(k + 1) % 3]].map((id) => mids[i].get(key(rest(rig.frontMesh, id))));
      const e = Math.abs(len(sub(a.pos, b.pos)) - Math.hypot(a.xz[0] - b.xz[0], a.xz[1] - b.xz[1]));
      note('mesh edge length error mm', e / MM, p, e > LIMIT.rigid);
    }
  });
  for (let i = 0; i < mids.length; i++) for (let j = i + 1; j < mids.length; j++) {
    const shared = [...mids[i].keys()].filter((k) => mids[j].has(k));
    if (shared.length < 2) continue; // only the nose point in common
    for (const k of shared) {
      const e = len(sub(mids[i].get(k).pos, mids[j].get(k).pos));
      note('crease gap mm', e / MM, p, e > LIMIT.crease);
    }
  }

  // Layers must not pass through each other: no facet outline, pulled in 0.5 %, may pierce another facet.
  const triPos = facets.map((f, i) => f.front.tris.map((t) => t.map((id) => mids[i].get(key(rest(rig.frontMesh, id))).pos)));
  let crossings = 0;
  for (let i = 0; i < facets.length; i++) {
    const v = [...mids[i].values()].map((x) => x.pos);
    const c = [0, 1, 2].map((k) => v.reduce((s, x) => s + x[k], 0) / v.length);
    const out = triPos[i].flatMap((t) => [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]]).map(([a, b]) => [mix(a, c, 0.005), mix(b, c, 0.005)]);
    for (let j = 0; j < facets.length; j++) if (i !== j) for (const t of triPos[j]) for (const [a, b] of out) if (pierces(a, b, t)) crossings++;
  }
  note('layer crossings', crossings, p, crossings > 0);

  // Nor may they do it between two steps: once one facet lies over another it stays on that side of it.
  let swaps = 0;
  for (let i = 0; i < facets.length; i++) for (let j = 0; j < facets.length; j++) {
    if (i === j) continue;
    let above = 0, below = 0;
    for (const t of triPos[j]) {
      const n = cross(sub(t[1], t[0]), sub(t[2], t[0])), nn = dot(n, n);
      for (const s of triPos[i]) {
        if (Math.abs(dot(unit(n), unit(cross(sub(s[1], s[0]), sub(s[2], s[0]))))) < 0.7) continue;
        for (let u = 1; u < 8; u++) for (let v = 1; u + v < 8; v++) {
          const q = sub(mix(mix(s[0], s[1], u / (u + v)), s[2], 1 - (u + v) / 8), t[0]);
          const bv = dot(cross(q, sub(t[2], t[0])), n) / nn, bw = dot(cross(sub(t[1], t[0]), q), n) / nn;
          if (bv > 0 && bw > 0 && bv + bw < 1) { if (dot(q, n) > 0) above++; else below++; }
        }
      }
    }
    const now = Math.sign(above - below), was = layerSide.get(`${i},${j}`);
    if (now && was && now !== was) swaps++;
    layerSide.set(`${i},${j}`, now);
  }
  note('layers that swapped sides', swaps, p, swaps > 0);

  // Z-fighting: two overlapping surfaces facing the same way must keep a real distance.
  const surf = [];
  facets.forEach((f) => {
    for (const [side, pos] of [[f.front, rig.frontPositions], [f.back, rig.backPositions]]) {
      side.tris.forEach((t) => { const q = t.map((i) => at(pos, i)); surf.push({ q, n: unit(cross(sub(q[1], q[0]), sub(q[2], q[0]))), side }); });
    }
  });
  for (const a of surf) for (const b of surf) {
    if (a.side === b.side || dot(a.n, b.n) < 0.999) continue;
    const e1 = sub(b.q[1], b.q[0]), e2 = sub(b.q[2], b.q[0]), n = cross(e1, e2), nn = dot(n, n);
    for (let u = 1; u < 12; u++) for (let v = 1; u + v < 12; v++) {
      const w = [1 - (u + v) / 12, u / 12, v / 12];
      const q = [0, 1, 2].map((k) => a.q[0][k] * w[0] + a.q[1][k] * w[1] + a.q[2][k] * w[2] - b.q[0][k]);
      const bv = dot(cross(q, e2), n) / nn, bw = dot(cross(e1, q), n) / nn;
      if (bv < 0 || bw < 0 || bv + bw > 1) continue;
      const g = Math.abs(dot(q, b.n));
      note('same-facing surface gap mm', g / MM, p, g < LIMIT.zGap, Math.min);
    }
  }

  if (p === 0) {
    let e = 0;
    for (const [mesh, pos, y] of [[rig.frontMesh, rig.frontPositions, 0.7 * MM], [rig.backMesh, rig.backPositions, -0.7 * MM]]) {
      for (const f of mesh === rig.frontMesh ? front : back) for (const v of f.verts) { const q = at(pos, v.i); e = Math.max(e, Math.abs(q[0] - v.xz[0]), Math.abs(q[1] - y), Math.abs(q[2] - v.xz[1])); }
    }
    note('idle sheet moved mm', e / MM, p, e > 1e-3 * MM);
  }

  if (p >= FOLDED_FROM) {
    const apex = facets.flatMap((f) => [[f.front, rig.frontPositions], [f.back, rig.backPositions]].flatMap(([s, pos]) => s.verts.filter((v) => isApex(v.xz)).map((v) => at(pos, v.i))));
    let tip = 0;
    for (const a of apex) for (const b of apex) tip = Math.max(tip, len(sub(a, b)));
    note('nose stack mm', tip / MM, p, tip < LIMIT.tip[0] || tip > LIMIT.tip[1]);

    // The tail is the sheet's own rear edge, running outward from keel to wing tip without doubling back,
    // and nothing folded over may stick out behind it. Either one breaks the tail outline with a notch.
    for (const side of [-1, 1]) {
      const own = mids.flatMap((m) => [...m.values()]).filter((v) => v.xz[0] * side > -1e-6);
      const edge = own.filter((v) => isRear(v.xz)).sort((a, b) => Math.abs(a.xz[0]) - Math.abs(b.xz[0])).map((v) => [v.pos[0] * side, v.pos[2]]);
      let doubled = 0, over = 0;
      for (let i = 1; i < edge.length; i++) doubled = Math.max(doubled, edge[i - 1][0] - edge[i][0]);
      for (const v of own.filter((x) => !isRear(x.xz))) for (let i = 1; i < edge.length; i++) {
        const [[x0, z0], [x1, z1]] = [edge[i - 1], edge[i]], t = (v.pos[0] * side - x0) / (x1 - x0);
        if (Math.abs(x1 - x0) > 1e-3 && t >= 0 && t <= 1) over = Math.max(over, v.pos[2] - mix([z0, 0, 0], [z1, 0, 0], t)[0]);
      }
      note('tail edge doubling back mm', doubled / MM, p, doubled > LIMIT.tail);
      note('paper behind the tail mm', over / MM, p, over > LIMIT.tail);
    }
  }
}

console.log(`${path.basename(file)}: ${facets.length} facets, ${STEPS + 1} progress values`);
for (const [name, w] of Object.entries(worst)) {
  const f = fails.filter((x) => x.name === name);
  const range = f.length ? `  FAIL p ${f[0].p} .. ${f.at(-1).p}` : '';
  console.log(`  ${range ? 'x ' : 'ok'} ${name.padEnd(30)} ${w.value.toFixed(3).padStart(9)}  at p=${w.p}${range}`);
}
if (fails.length) { console.error(`${new Set(fails.map((f) => f.name)).size} checks failed`); process.exitCode = 1; } else console.log('all checks passed');
