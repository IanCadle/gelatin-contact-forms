#!/usr/bin/env node
/**
 * Takes the pictures that lie under a form while its scene loads, from the scenes themselves, and
 * notes where the sheet and the Send button are in them. Run it again after any change to how a
 * scene looks at rest; `npm run check:loading` fails if a form would jump when its scene takes over.
 *
 *   npm run build && node scripts/make-stills.mjs [--dist=dist]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openChrome, serve, sleep } from '@gelatin/engine/testing';
import { connect } from './devtools.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, process.argv.find((a) => a.startsWith('--dist='))?.slice(7) ?? 'dist');
const out = path.join(root, 'src/stills');
/** The wide picture covers windows up to 2.4 times as wide as high, the tall one those from 0.45. */
const SIZES = { wide: [2592, 1080], tall: [780, 1733] };
const QUALITY = 80;

const server = await serve({ folders: { '/': dist }, pages: { '/': fs.readFileSync(path.join(dist, 'index.html')) } });
const chrome = await openChrome({ width: SIZES.wide[0], height: SIZES.wide[1], requireHardware: true, lockLabel: 'make-stills' });

/** Corners of the sheet and rim of the button, in CSS pixels from the middle of the window. */
const measure = () => chrome.evaluate(`(() => {
  const form = document.querySelector('.form-plane'), hit = document.querySelector('.send-hit-target');
  const m = new DOMMatrix(form.style.transform), w = form.offsetWidth, h = form.offsetHeight;
  const from = (x, y) => [x - innerWidth / 2, y - innerHeight / 2];
  const corners = [[0, 0], [w, 0], [0, h], [w, h]].map(([x, y]) => { const p = m.transformPoint(new DOMPoint(x, y)); return from(p.x / p.w, p.y / p.w); });
  const px = (k) => parseFloat(hit.style[k]) || 0;
  return { corners, send: from(px('left') + px('width') / 2, px('top') + px('height') / 2), sendRadius: [px('width') / 2.15, px('height') / 2.15] };
})()`);

const placement = {};
try {
  await chrome.goto(server.url, 'document.readyState === "complete"', 180000);
  const page = await connect(chrome.userDir);
  for (const demo of ['scroll', 'bottle', 'origami']) {
    await chrome.goto(`${server.url}?demo=${demo}&chrome=0`, 'Boolean(window.__gelatinContact)', 180000);
    const seen = {};
    for (const [shape, [width, height]] of Object.entries(SIZES)) {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await sleep(1500);
      seen[shape] = await measure();
      await chrome.evaluate(`document.querySelector('.overlay-root').style.visibility = 'hidden'`);
      await sleep(200);
      const { data } = await page.send('Page.captureScreenshot', { format: 'webp', quality: QUALITY });
      await chrome.evaluate(`document.querySelector('.overlay-root').style.visibility = ''`);
      const file = path.join(out, `${demo}-${shape}.webp`);
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
      console.log(`${path.basename(file)}  ${(fs.statSync(file).size / 1024).toFixed(0)} KB`);
    }
    const unit = SIZES.wide[1];
    const across = ({ corners: [a, b] }) => b[0] - a[0];
    // A narrow window is as many units wide as the narrowest one that still shows the view at full height.
    const minAspect = +((SIZES.tall[0] * across(seen.wide)) / unit / across(seen.tall)).toFixed(2);
    const units = (v) => +(v / unit).toFixed(5);
    placement[demo] = {
      minAspect,
      tallHeight: +((minAspect * SIZES.tall[1]) / SIZES.tall[0]).toFixed(4),
      corners: seen.wide.corners.map((c) => c.map(units)),
      send: seen.wide.send.map(units),
      sendRadius: seen.wide.sendRadius.map(units),
    };
  }
  page.close();
  fs.writeFileSync(path.join(out, 'placement.json'), `${JSON.stringify(placement, null, 2)}\n`);
  console.log(JSON.stringify(placement));
} finally {
  await chrome.close().catch(() => {});
  server.close();
}
