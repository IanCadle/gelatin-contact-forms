#!/usr/bin/env node
/**
 * One form on its own, the way a site uses it, opened by a visitor who does not wait.
 *
 * In a new browser with nothing cached, each form has to be there at once and take typing for as
 * long as its scene loads, without a long wait for any key, a lost letter, lost focus or a jump when
 * the scene takes over. Then once more in a phone-sized window with Send pressed straight away, and
 * at last in a browser that has no 3D at all.
 *
 *   npm run build && node scripts/check-loading.mjs [--dist=dist] [--demos=scroll,bottle,origami]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openChrome, serve, sleep } from '@gelatin/engine/testing';
import { connect } from './devtools.mjs';

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.resolve(root, arg('dist', 'dist'));
const demos = arg('demos', 'scroll,bottle,origami').split(',');
/**
 * Longest a visitor may wait: for the form, and for a typed letter to show, in milliseconds. The
 * second is set by the engine's wave simulation, which compiles its eight shaders in one go.
 */
const LIMIT = { form: 1000, key: 700 };
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, mobile: false };

const failures = [];
const check = (what, ok, detail) => {
  console.log(`${ok ? '  ok  ' : 'FAIL  '}${what}${detail === undefined ? '' : `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
  if (!ok) failures.push(what);
};

/** Runs in the page from its first moment. */
const probe = () => {
  const log = { form: 0, live: 0, keys: [], jump: 0, place: null };
  window.__loading = log;
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) if (e.name === 'keydown') log.keys.push(e.duration);
  }).observe({ type: 'event', durationThreshold: 16, buffered: true });
  const watch = (now) => {
    const form = document.querySelector('.form-plane.is-visible.is-projected');
    if (form) {
      log.form ||= now;
      const box = form.getBoundingClientRect();
      const place = [innerWidth, box.left, box.top, box.right, box.bottom];
      // A change of the window moves the form. Nothing else may.
      if (log.place?.[0] === innerWidth) log.jump = Math.max(log.jump, ...place.map((v, i) => Math.abs(v - log.place[i])));
      log.place = place;
    }
    if (window.__gelatinContact) log.live ||= now;
    requestAnimationFrame(watch);
  };
  requestAnimationFrame(watch);
};

const FORM = `Boolean(document.querySelector('.form-plane.is-visible.is-projected input'))`;
const LIVE = 'Boolean(window.__gelatinContact)';
const server = await serve({ folders: { '/': dist }, pages: { '/': fs.readFileSync(path.join(dist, 'index.html')) } });
const address = (demo) => `${server.url}?demo=${demo}&chrome=0`;

async function open({ before = '', ...options }) {
  const chrome = await openChrome({ width: 1280, height: 720, lockLabel: 'check-loading', ...options });
  await chrome.goto(server.url.replace(/\/?$/, '/LICENSE'), 'true').catch(() => {});
  const page = await connect(chrome.userDir);
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `${before};(${probe})()` });
  chrome.logs.length = 0;
  const click = async (selector) => {
    const [x, y] = await chrome.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  };
  const until = async (code, ms = 30000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(30)) if (await chrome.evaluate(`Boolean(${code})`)) return true;
    return false;
  };
  return { chrome, page, click, until, close: async () => { page.close(); await chrome.close().catch(() => {}); } };
}
const sendButton = (demo) => (demo === 'bottle' ? '.ocean-send-btn' : '.send-hit-target');
const phase = `window.__gelatinContact?.getState().phase.kind`;
const confirmed = `document.querySelector('.dispatched-overlay.is-visible') && !document.querySelector('.form-plane.is-visible')`;

try {
  for (const demo of demos) {
    const { chrome, page, click, until, close } = await open({ requireHardware: true });
    try {
      await chrome.goto(address(demo), FORM, 20000);
      await click('.form-plane textarea');
      await chrome.evaluate(`document.activeElement.value = ''`);
      const text = 'the quick brown fox jumps over the lazy dog ';
      let typed = '';
      for (let more = 12; more > 0; ) {
        const ch = text[typed.length % text.length];
        await page.send('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, key: ch });
        await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
        typed += ch;
        await sleep(70);
        // A few more letters once the scene is there, over the change from picture to scene.
        if (await chrome.evaluate(LIVE)) more--;
      }
      const r = await chrome.evaluate(`({ ...window.__loading, value: document.activeElement.value, field: document.activeElement.name })`);
      const keys = r.keys.sort((a, b) => b - a);
      check(`${demo}: form is there at once`, r.form < LIMIT.form, `${Math.round(r.form)} ms, its scene after ${(r.live / 1000).toFixed(1)} s`);
      check(`${demo}: all ${typed.length} letters typed while it loads are kept`, r.value === typed && r.field === 'message', r.value === typed ? undefined : r.value);
      check(`${demo}: no key waits long`, (keys[0] ?? 0) < LIMIT.key, `longest ${keys.slice(0, 5).join(', ')} ms`);
      check(`${demo}: form stays put when the scene takes over`, r.jump < 1, `${r.jump.toFixed(2)} px`);
      await click(sendButton(demo));
      check(`${demo}: Send plays and is confirmed`, await until(`${phase} === 'dispatched' && ${confirmed}`));

      await page.send('Emulation.setDeviceMetricsOverride', PHONE);
      await chrome.goto(address(demo), `!window.__gelatinContact && ${FORM}`, 20000);
      await click(sendButton(demo));
      check(`${demo}, phone: Send before the scene is ready waits`, await chrome.evaluate(`Boolean(document.querySelector('.overlay-root--waiting .form-plane[inert]')) && !${LIVE}`));
      check(`${demo}, phone: and plays by itself`, (await until(`${phase} === 'animating'`)) && (await until(`${phase} === 'dispatched' && ${confirmed}`)));
      const { jump } = await chrome.evaluate('window.__loading');
      check(`${demo}, phone: form stays put`, jump < 1, `${jump.toFixed(2)} px`);
      check(`${demo}: no console messages`, chrome.logs.length === 0, chrome.logs.length ? chrome.logs : undefined);
    } finally {
      await close();
    }
  }

  const { chrome, click, until, close } = await open({
    gpuLock: false,
    // The switch takes away WebGL only.
    extraArgs: ['--disable-3d-apis'],
    before: `Object.defineProperty(Navigator.prototype, 'gpu', { value: undefined })`,
  });
  try {
    await chrome.goto(address('bottle'), FORM, 20000);
    await click(sendButton('bottle'));
    check('no 3D: Send is confirmed', await until(confirmed));
    check('no 3D: no scene', !(await chrome.evaluate(LIVE)));
    await click('.dispatched-reset');
    check('no 3D: the form comes back', await until(FORM));
    // The engine adds notes of its own on what it falls back to.
    const said = chrome.logs.filter((l) => !l.text.startsWith('[Gelatin] '));
    check('no 3D: it says why once', said.length === 1 && said[0].text.startsWith('[GelatinContact] '), said);
  } finally {
    await close();
  }
} finally {
  server.close();
}
if (failures.length) {
  console.error(`${failures.length} check(s) failed`);
  process.exitCode = 1;
} else console.log('all checks passed');
