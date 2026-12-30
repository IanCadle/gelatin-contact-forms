#!/usr/bin/env node
/**
 * Impatient-visitor check: fast demo switching, Send twice, Reset in mid-flight and a jump to a late
 * frame. After each one the page has to settle on the right demo with the cover gone, the form
 * usable and no console or engine warnings.
 *
 *   npm run build && node scripts/check-switching.mjs [--dist=dist]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openChrome, serve, sleep } from '@gelatin/engine/testing';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, process.argv.find((a) => a.startsWith('--dist='))?.slice(7) ?? 'dist');
const failures = [];
const check = (what, ok, detail) => {
  console.log(`${ok ? '  ok  ' : 'FAIL  '}${what}${ok ? '' : `  ${JSON.stringify(detail)}`}`);
  if (!ok) failures.push(what);
};

const server = await serve({ folders: { '/': dist }, pages: { '/': fs.readFileSync(path.join(dist, 'index.html')) } });
const chrome = await openChrome({ width: 1280, height: 720, dpr: 1, requireHardware: true, lockLabel: 'check-switching' });
const js = (code) => chrome.evaluate(`(async()=>{const api=window.__gelatinContact;${code}})()`);
const look = () => js(`
  const root=document.querySelector('.overlay-root');
  const cover=root.querySelector('.stage-cover');
  const inputs=root.querySelectorAll('.form-plane.is-visible.is-projected :is(input,textarea)');
  const {demo,phase,warnings}=api.getState();
  return {demo,phase:phase.kind,warnings,cover:+getComputedStyle(cover).opacity,inert:root.inert,inputs:inputs.length};`);
const idle = (s, demo) => s.demo === demo && s.phase === 'idle' && s.cover === 0 && !s.inert && s.inputs === 3;

try {
  // The form takes input from the start, over a picture that hides the half-built scene.
  const open = `(()=>{const r=document.querySelector('.overlay-root'),c=r?.querySelector('.stage-cover');
    return Boolean(c)&&!window.__gelatinContact&&!r.inert&&+getComputedStyle(c).opacity>0.95&&Boolean(r.querySelector('.form-plane.is-visible.is-projected input'))})()`;
  await chrome.goto(`${server.url}?demo=scroll&chrome=0`, open, 20000);
  check('form is open over a picture while the scene loads', true);
  await chrome.goto(`${server.url}?demo=scroll&chrome=0`, `Boolean(window.__gelatinContact)`, 180000);
  let s = await look();
  check('first load ends on an open, idle form', idle(s, 'scroll'), s);

  await js(`const all=['bottle','origami','scroll','bottle','origami'].map((d)=>api.switchDemo(d));await Promise.all(all)`);
  s = await look();
  check('five switches at once end on the last demo', idle(s, 'origami'), s);

  await js(`const a=api.switchDemo('bottle');await new Promise((r)=>setTimeout(r,250));await Promise.all([a,api.switchDemo('scroll')])`);
  s = await look();
  check('a switch during another one wins', idle(s, 'scroll'), s);

  // Interrupt a load at its two weak moments: in its last covered frame, and while the cover lifts.
  // From then on the cover has to stay shut until the newer demo is there.
  const interrupted = (moment) => js(`
    const cover=document.querySelector('.stage-cover');
    const v=api.getViewer(),advance=v.advance,opacity=()=>+getComputedStyle(cover).opacity;
    let next,shut=false,lowest=1,watching=true;
    const interrupt=()=>{if(next)return;next=api.switchDemo('scroll');
      const watch=()=>{if(!watching)return;const o=opacity();if(o>0.95)shut=true;else if(shut&&next.open!==true)lowest=Math.min(lowest,o);requestAnimationFrame(watch)};watch()};
    let resumed=0;
    v.advance=(dt,opts)=>{const r=advance.call(v,dt,opts);
      if(opts?.resumeRealtime&&!next&&'${moment}'==='last frame'&&++resumed===2)interrupt();
      else if(opts?.resumeRealtime&&next)r.then(()=>{next.open=true});
      return r};
    const first=api.switchDemo('origami');
    if('${moment}'==='reveal'){const until=async(ok)=>{while(!ok(opacity()))await new Promise(requestAnimationFrame)};
      await until((o)=>o>0.95);await until((o)=>o<0.9);interrupt()}
    await first;await next;watching=false;delete v.advance;v.advance=advance;
    return {lowest,shut}`);
  for (const moment of ['last frame', 'reveal']) {
    const r = await interrupted(moment);
    s = await look();
    check(`switch in the ${moment} of a load keeps the cover shut`, r.shut && r.lowest > 0.95 && idle(s, 'scroll'), { ...r, ...s });
  }

  for (const demo of ['scroll', 'bottle', 'origami']) {
    await js(`await api.switchDemo('${demo}')`);
    await js(`api.triggerSend();api.triggerSend()`);
    await sleep(700);
    s = await look();
    check(`${demo}: Send twice plays once`, s.phase === 'animating' && s.inputs === 0, s);
    await js(`api.reset()`);
    await sleep(700);
    s = await look();
    check(`${demo}: Reset in mid-flight gives the form back`, idle(s, demo), s);
    await js(`await api.seekSend(0.9);await api.seekSend(0)`);
    await sleep(300);
    s = await look();
    check(`${demo}: jump to the end and back`, idle(s, demo), s);
  }

  await js(`api.triggerSend();await new Promise((r)=>setTimeout(r,300));await api.switchDemo('bottle')`);
  s = await look();
  check('switch in mid-flight', idle(s, 'bottle'), s);

  check('no console messages', chrome.logs.length === 0, chrome.logs);
  check('no engine warnings', s.warnings.length === 0, s.warnings);
} finally {
  await chrome.close().catch(() => {});
  server.close();
}
if (failures.length) {
  console.error(`${failures.length} check(s) failed`);
  process.exitCode = 1;
} else console.log('all checks passed');
