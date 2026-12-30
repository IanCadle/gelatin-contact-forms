#!/usr/bin/env node
/**
 * Films the three demos in one take: a person fills in each form, sends it, and moves on.
 *
 * The page is the real build, driven by real mouse and key events. Its clock is stepped by hand,
 * 1/60 s for every frame, so the film is smooth however long a frame takes to save. The sound is the
 * page's own, played into an offline audio context on the same clock. Loading a demo takes no time
 * on that clock, so it is not in the film.
 *
 *   npm run build && node scripts/record-demo.mjs [--out=shots/demo.mkv] [--every=1]
 *
 * Needs Chrome and ffmpeg, and about a quarter of an hour. `--every=30` keeps only every 30th frame,
 * for a quick look. The result is a large, near-lossless file; compress it before you share it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { openChrome, serve, sleep } from '@gelatin/engine/testing';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const option = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const dist = path.resolve(root, option('dist', 'dist'));
const out = path.resolve(root, option('out', 'shots/demo.mkv'));
fs.mkdirSync(path.dirname(out), { recursive: true });
const every = Number(option('every', '1'));
const FPS = 60;
const SIZE = { width: 1280, height: 720, dpr: 2 };

const SENDER = ['Robin Hale', 'robin@example.com'];
const TAKES = [
  { demo: 'scroll', message: 'Three demos to show you. Sending this one by pigeon.', again: true },
  { demo: 'bottle', message: 'If this washes up at your studio, please write back.' },
  { demo: 'origami', message: 'First draft enclosed. It folds itself.' },
];

/** Runs in the page before its own scripts. */
function installClock() {
  const clock = { on: false, holdTimers: false, now: 0, audio: null };
  window.__clock = clock;

  // Animations and transitions: each one is paused at birth and moved on by `step`.
  const born = new Map();
  const adopt = (a) => {
    if (!clock.on || born.has(a)) return;
    born.set(a, clock.now);
    a.pause();
    a.currentTime = 0;
  };
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (...args) {
    const a = animate.apply(this, args);
    adopt(a);
    return a;
  };
  const adoptAll = () => document.getAnimations().forEach(adopt);
  for (const type of ['transitionrun', 'animationstart']) document.addEventListener(type, adoptAll, true);

  // Sounds later in a sequence are timed with setTimeout.
  const timers = new Map();
  const { setTimeout: realSet, clearTimeout: realClear } = window;
  let nextId = 1e9;
  window.setTimeout = (fn, ms = 0, ...args) => {
    if (!clock.holdTimers) return realSet(fn, ms, ...args);
    timers.set(++nextId, { at: clock.now + ms / 1000, fn });
    return nextId;
  };
  window.clearTimeout = (id) => { if (!timers.delete(id)) realClear(id); };

  window.AudioContext = class extends OfflineAudioContext {
    constructor() { super(1, 48000 * 120, 48000); clock.audio = this; }
    get state() { return 'running'; }
    get currentTime() { return clock.now; }
    resume() { return Promise.resolve(); }
  };

  const frame = () => new Promise((done) => requestAnimationFrame(done));
  clock.start = () => {
    clock.on = true;
    const viewer = window.__gelatinContact.getViewer();
    clock.advance = viewer.advance.bind(viewer);
    viewer.advance = (s, o) => clock.advance(s, { ...o, resumeRealtime: false });
    document.documentElement.insertAdjacentHTML('beforeend', `
      <style>input, textarea { caret-animation: manual }</style>
      <svg id="pointer" viewBox="0 0 24 24" width="26" height="26" style="position:fixed;left:0;top:0;z-index:99999;pointer-events:none;filter:drop-shadow(0 1px 1.5px rgb(0 0 0/.35))">
        <path data-for="default" d="M4 2v17l4.4-4.1 2.9 6.6 2.9-1.3-2.9-6.4h6z" fill="#111" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/>
        <path data-for="text" d="M8.5 3.5c1.6 0 2.7.5 3.5 1.4.8-.9 1.9-1.4 3.5-1.4M8.5 20.5c1.6 0 2.7-.5 3.5-1.4.8.9 1.9 1.4 3.5 1.4M12 5v14" fill="none" stroke="#111" stroke-width="1.6" stroke-linecap="round"/>
        <path data-for="pointer" d="M8.6 11.7V4.2a1.5 1.5 0 0 1 3 0v5.3l.2-.9a1.35 1.35 0 0 1 2.65.3l.1.8a1.3 1.3 0 0 1 2.5.4l.05.9a1.2 1.2 0 0 1 2.3.5v4.3c0 3.5-2 5.7-5.3 5.7-2.7 0-4.1-1-5.3-3.2l-2.9-5c-.9-1.6 1-2.8 2.1-1.5z" fill="#fff" stroke="#111" stroke-width="1.3" stroke-linejoin="round"/>
      </svg>`);
  };
  clock.point = (x, y) => {
    const kind = getComputedStyle(document.elementFromPoint(x, y) ?? document.body).cursor;
    const [name, hx, hy] = kind === 'pointer' ? ['pointer', 10.9, 3] : kind === 'text' ? ['text', 13, 13] : ['default', 4.3, 2.2];
    const el = document.getElementById('pointer');
    el.style.transform = `translate(${x - hx}px, ${y - hy}px)`;
    for (const p of el.children) p.style.display = p.dataset.for === name ? '' : 'none';
  };
  clock.step = async (dt) => {
    clock.now += dt;
    for (const [id, t] of [...timers].sort((a, b) => a[1].at - b[1].at)) if (t.at <= clock.now) { timers.delete(id); t.fn(); }
    adoptAll();
    for (const [a, start] of born) {
      const at = (clock.now - start) * 1000;
      if (a.playState === 'idle' || a.playState === 'finished') born.delete(a);
      else if (at >= a.effect.getComputedTiming().endTime) { born.delete(a); a.finish(); }
      else a.currentTime = at;
    }
    await clock.advance(dt);
    await frame();
    await frame();
    return window.__gelatinContact.getState().phase.kind;
  };
  clock.renderAudio = async () => {
    const pcm = (await clock.audio.startRendering()).getChannelData(0).subarray(0, Math.ceil(clock.now * 48000));
    const bytes = new Uint8Array(Int16Array.from(pcm, (v) => Math.max(-1, Math.min(1, v)) * 32767).buffer);
    let text = '';
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(text);
  };
}

/** A second DevTools connection to the same page, for input and screenshots. */
async function connect(userDir) {
  const [port, address] = fs.readFileSync(path.join(userDir, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
  const ws = new WebSocket(`ws://127.0.0.1:${port}${address}`);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  const waiting = new Map();
  let id = 0;
  let sessionId;
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    const p = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.error) p?.reject(new Error(m.error.message)); else p?.resolve(m.result);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    waiting.set(++id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const { targetInfos } = await send('Target.getTargets');
  const page = targetInfos.filter((t) => t.type === 'page').at(-1);
  ({ sessionId } = await send('Target.attachToTarget', { targetId: page.targetId, flatten: true }));
  await send('Page.enable');
  return { send, close: () => ws.close() };
}

const server = await serve({ folders: { '/': dist }, pages: { '/': fs.readFileSync(path.join(dist, 'index.html')) } });
const chrome = await openChrome({ ...SIZE, requireHardware: true, lockLabel: 'record-demo' });
const js = (code) => chrome.evaluate(`(async()=>{const api=window.__gelatinContact,clock=window.__clock;${code}})()`);

try {
  await chrome.goto(server.url, 'document.readyState === "complete"', 180000);
  const page = await connect(chrome.userDir);
  await page.send('Emulation.setDeviceMetricsOverride', { width: SIZE.width, height: SIZE.height, deviceScaleFactor: SIZE.dpr, mobile: false });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${installClock})()` });
  await chrome.goto(`${server.url}?demo=scroll`, 'Boolean(window.__gelatinContact)', 180000);
  await js(`await document.fonts.ready;api.setFormData({name:'',email:'',message:''});clock.start()`);

  const video = `${out}.silent.mkv`;
  const ffmpeg = spawn('ffmpeg', ['-y', '-v', 'error', '-f', 'image2pipe', '-c:v', 'png', '-r', String(FPS / every), '-i', '-',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '6', '-pix_fmt', 'yuv444p', '-color_range', 'tv', '-colorspace', 'bt709',
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv', video], { stdio: ['pipe', 'inherit', 'inherit'] });
  let frames = 0;
  let phase = 'idle';
  const mark = (name) => console.log(`${(frames / FPS).toFixed(2)} s  ${name}`);

  // On a busy graphics card Chrome now and then refuses a picture. The clock stands still, so ask again.
  const shoot = async (tries = 5) => {
    try {
      return await page.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true });
    } catch (error) {
      if (tries <= 1) throw error;
      console.warn(`picture ${frames}: ${error.message}, trying again`);
      await sleep(1000);
      return shoot(tries - 1);
    }
  };

  const film = async (count) => {
    for (let i = 0; i < count; i++) {
      phase = await js(`return clock.step(${1 / FPS})`);
      if (frames++ % every) continue;
      const { data } = await shoot();
      const png = Buffer.from(data, 'base64');
      if (png.readUInt32BE(16) !== SIZE.width * SIZE.dpr) throw new Error(`the picture is only ${png.readUInt32BE(16)} pixels wide`);
      if (!ffmpeg.stdin.write(png)) await once(ffmpeg.stdin, 'drain');
    }
  };
  let at = { x: 700, y: 620 };
  const moveTo = async (to, seconds) => {
    await js(`document.getElementById('pointer').style.opacity=1`);
    const from = at;
    const n = Math.round(seconds * FPS);
    const bend = Math.hypot(to.x - from.x, to.y - from.y) * 0.06;
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const e = t * t * t * (t * (6 * t - 15) + 10);
      at = { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e - Math.sin(Math.PI * e) * bend };
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
      await js(`clock.point(${at.x},${at.y})`);
      await film(1);
    }
  };
  const click = async () => {
    const button = { ...at, button: 'left', clickCount: 1 };
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...button });
    await film(4);
    await js('clock.holdTimers=true');
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...button });
    await js('clock.holdTimers=false');
    await sleep(150); // the typed text is on its way to the graphics card
  };
  const centre = (selector, dx = 0.5) => js(`const e=[...document.querySelectorAll(${JSON.stringify(selector)})].find((e)=>e.getClientRects().length);
    const r=e.getBoundingClientRect();return {x:r.x+r.width*${dx},y:r.y+r.height/2}`);
  let beat = 0;
  const type = async (text) => {
    await js(`document.getElementById('pointer').style.opacity=0`); // as most systems do while one types
    for (const ch of text) {
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, unmodifiedText: ch, key: ch });
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
      await film([3, 3, 4, 2, 3, 4, 3, 2][beat++ % 8]);
    }
  };
  const tab = async () => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await film(10);
  };

  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
  await js(`clock.point(${at.x},${at.y})`);

  for (const [i, take] of TAKES.entries()) {
    if (i > 0) {
      await moveTo(await centre(`.showcase-tab[data-demo="${take.demo}"]`), 0.6);
      await film(6);
      await click();
      await film(13); // the cover closes
      await js(`api.setFormData({name:'',email:'',message:''})`);
      const until = Date.now() + 180000;
      while (await js(`return document.getElementById('overlay-root').inert`)) {
        if (Date.now() > until) throw new Error(`${take.demo} did not load`);
        await sleep(100);
      }
    }
    mark(`${take.demo} open`);
    await film(i ? 42 : 36);
    await moveTo(await centre('.form-plane input[name=name]', 0.35), 0.6);
    await click();
    await film(8);
    await type(SENDER[0]);
    await tab();
    await type(SENDER[1]);
    await tab();
    await type(take.message);
    await film(14);
    const send = take.demo === 'bottle' ? '.ocean-send-btn' : '.send-hit-target';
    await moveTo(await centre(send), 0.6);
    await film(12);
    await click();
    mark(`${take.demo} sent`);
    await film(10);
    await moveTo({ x: 1236, y: 668 }, 0.8); // out of the picture's way
    await js(`document.getElementById('pointer').style.opacity=0`);
    for (let n = 0; phase !== 'dispatched'; n++) {
      if (n > FPS * 10) throw new Error(`${take.demo} never arrived`);
      await film(1);
    }
    mark(`${take.demo} delivered`);
    await film(i === TAKES.length - 1 ? 150 : 84);
    if (take.again) {
      await moveTo(await centre('.dispatched-reset'), 0.6);
      await film(8);
      await click();
      await film(54);
      mark(`${take.demo} reset`);
    }
  }
  mark('end');

  ffmpeg.stdin.end();
  const [filmed] = await once(ffmpeg, 'close');
  if (filmed !== 0) throw new Error('ffmpeg could not save the picture');
  const pcm = `${out}.pcm`;
  fs.writeFileSync(pcm, Buffer.from(await js('return clock.renderAudio()'), 'base64'));
  const mux = spawn('ffmpeg', ['-y', '-v', 'error', '-i', video, '-f', 's16le', '-ar', '48000', '-ac', '1', '-i', pcm,
    '-c:v', 'copy', '-c:a', 'flac', out], { stdio: 'inherit' });
  const [code] = await once(mux, 'close');
  if (code !== 0) throw new Error('ffmpeg could not join picture and sound');
  fs.rmSync(video);
  fs.rmSync(pcm);
  const { warnings } = await js('return api.getState()');
  console.log(`${frames} frames, console messages: ${JSON.stringify(chrome.logs)}, engine warnings: ${JSON.stringify(warnings)}`);
  page.close();
} finally {
  await chrome.close();
  server.close();
}
