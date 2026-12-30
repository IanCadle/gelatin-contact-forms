#!/usr/bin/env node
/**
 * The full visual and interaction check.
 *
 * 1. Runs `npm run typecheck` and `npm run build`.
 * 2. Serves `dist/` and opens it in headless Chrome with hardware WebGPU, at 1280 x 720 and twice
 *    the pixel density.
 * 3. Saves 16 pictures: four moments and the live confirmation of each demo, and the showcase bar.
 * 4. Clicks through every demo: Send, form fields hidden, `dispatched`, confirmation shown, Reset,
 *    back to an open form.
 * 5. Fails on any console error or warning, engine warning or missing control.
 *
 *   node scripts/verify-visuals.mjs [--skip-build] [--skip-interactive]
 *                                   [--demos=scroll,bottle,origami] [--out=shots]
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openChrome, serve, sleep } from '@gelatin/engine/testing';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKSPACE_ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(WORKSPACE_ROOT, 'dist');

function parseArgs(argv) {
  const args = {
    skipBuild: false,
    skipInteractive: false,
    demos: ['scroll', 'bottle', 'origami'],
    outDir: path.join(WORKSPACE_ROOT, 'shots'),
  };
  for (const arg of argv) {
    if (arg === '--skip-build') args.skipBuild = true;
    else if (arg === '--skip-interactive') args.skipInteractive = true;
    else if (arg.startsWith('--demos=')) {
      args.demos = arg.slice('--demos='.length).split(',').map((s) => s.trim()).filter(Boolean);
    } else if (arg.startsWith('--out=')) {
      args.outDir = path.resolve(arg.slice('--out='.length));
    }
  }
  return args;
}

const DEMO_SPECS = {
  scroll: {
    id: 'scroll',
    label: 'V1 · Scroll & Pigeon',
    dispatchedTitle: 'Message Dispatched',
    shots: [
      { key: 'idle', file: 'v1-idle.png', seek: null, caption: 'V1 idle scroll and perched carrier pigeon' },
      { key: 'roll', file: 'v1-roll.png', seek: 0.26, caption: 'V1 scroll rolled with ribbon and wax seal' },
      { key: 'pickup', file: 'v1-pickup.png', seek: 0.52, caption: 'V1 pigeon swooping to pick up sealed scroll' },
      { key: 'dispatched', file: 'v1-dispatched.png', seek: 0.90, caption: 'V1 pigeon flying off after message dispatched' },
    ],
    timeoutMs: 12000,
  },
  bottle: {
    id: 'bottle',
    label: 'V2 · Message in a Bottle',
    dispatchedTitle: 'Cast Adrift',
    shots: [
      { key: 'idle', file: 'v2-idle.png', seek: null, caption: 'V2 idle cotton card over turquoise ocean and glass bottle' },
      { key: 'roll', file: 'v2-roll.png', seek: 0.24, caption: 'V2 twine-tied scroll sliding into glass bottle' },
      { key: 'cork', file: 'v2-cork.png', seek: 0.48, caption: 'V2 cork sealing bottle neck with mist spray' },
      { key: 'cast', file: 'v2-cast.png', seek: 0.86, caption: 'V2 sealed bottle adrift on sunlit ocean ripples' },
    ],
    timeoutMs: 12000,
  },
  origami: {
    id: 'origami',
    label: 'V3 · Origami Plane',
    dispatchedTitle: 'Message in Flight',
    shots: [
      { key: 'idle', file: 'v3-idle.png', seek: null, caption: 'V3 idle architectural paper card with cobalt send button' },
      { key: 'fold', file: 'v3-fold.png', seek: 0.26, caption: 'V3 crisp hinged origami creases folding inward' },
      { key: 'windup', file: 'v3-windup.png', seek: 0.60, caption: 'V3 folded origami paper plane hovering in windup' },
      { key: 'launch', file: 'v3-launch.png', seek: 0.90, caption: 'V3 origami plane launching with cobalt and gold ribbons' },
    ],
    timeoutMs: 10000,
  },
};

function runNpmStep(scriptName) {
  console.log(`\n=== [STEP] npm run ${scriptName} ===`);
  const res = spawnSync(`npm run ${scriptName}`, {
    cwd: WORKSPACE_ROOT,
    shell: true,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  if (res.status !== 0) {
    throw new Error(`npm run ${scriptName} failed with exit code ${res.status ?? 'unknown'}`);
  }
  console.log(`=== [PASS] npm run ${scriptName} ===`);
}

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 24 || buf.toString('ascii', 1, 4) !== 'PNG') {
    throw new Error(`Invalid PNG file: ${filePath} (${buf.length} bytes)`);
  }
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bytes: buf.length,
  };
}

async function waitFrames(chrome, count = 4) {
  await chrome.evaluate(`new Promise((resolve) => {
    let n = ${count};
    const step = () => { if (--n <= 0) resolve(true); else requestAnimationFrame(step); };
    requestAnimationFrame(step);
  })`);
}

async function waitFonts(chrome, maxMs = 3000) {
  await chrome.evaluate(`Promise.race([
    document.fonts ? document.fonts.ready : Promise.resolve(),
    new Promise((r) => setTimeout(r, ${maxMs}))
  ])`);
}

async function inspectDomAndOverlay(chrome) {
  return chrome.evaluate(`(() => {
    const isEffectivelyVisible = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) return { visible: false, opacity: 0, pointerEvents: 'none' };
      let cur = el;
      let effOpacity = 1;
      let pe = getComputedStyle(el).pointerEvents;
      while (cur && cur.nodeType === 1) {
        const s = getComputedStyle(cur);
        if (s.display === 'none' || s.visibility === 'hidden') {
          return { visible: false, opacity: 0, pointerEvents: 'none' };
        }
        effOpacity *= parseFloat(s.opacity);
        cur = cur.parentElement;
      }
      return { visible: effOpacity > 0.05, opacity: effOpacity, pointerEvents: pe };
    };

    const hook = window.__gelatinContact;
    const state = hook?.getState ? hook.getState() : null;
    const canvas = document.querySelector('canvas');
    const canvasRect = canvas ? canvas.getBoundingClientRect() : null;
    const formPlane = document.querySelector('.form-plane');
    const formRect = formPlane ? formPlane.getBoundingClientRect() : null;

    const inputs = [...document.querySelectorAll('input, textarea')].map((el) => {
      const r = el.getBoundingClientRect();
      const vis = isEffectivelyVisible(el);
      return {
        tag: el.tagName.toLowerCase(),
        name: el.getAttribute('name') || el.getAttribute('id') || el.getAttribute('placeholder') || '',
        value: el.value,
        visible: vis.visible,
        opacity: Number(vis.opacity.toFixed(3)),
        rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      };
    });
    const buttons = [...document.querySelectorAll('button')].map((el) => {
      const r = el.getBoundingClientRect();
      const vis = isEffectivelyVisible(el);
      return {
        text: (el.textContent || '').trim().replace(/\\s+/g, ' '),
        ariaLabel: el.getAttribute('aria-label') || '',
        className: el.className || '',
        disabled: Boolean(el.disabled),
        visible: vis.visible && !el.disabled && vis.pointerEvents !== 'none',
        opacity: Number(vis.opacity.toFixed(3)),
        pointerEvents: vis.pointerEvents,
        rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      };
    });
    return {
      state,
      canvas: canvas ? {
        width: canvas.width,
        height: canvas.height,
        cssWidth: Math.round(canvasRect.width),
        cssHeight: Math.round(canvasRect.height),
      } : null,
      formPlane: formRect ? {
        x: Math.round(formRect.x),
        y: Math.round(formRect.y),
        w: Math.round(formRect.width),
        h: Math.round(formRect.height),
        classes: formPlane.className,
        transform: getComputedStyle(formPlane).transform,
      } : null,
      inputs,
      buttons,
    };
  })()`);
}

function findSendButton(domInfo) {
  return domInfo.buttons.find((b) =>
    b.visible && (
      b.className.includes('send-hit-target') ||
      b.className.includes('ocean-send-btn') ||
      /send/i.test(b.text) ||
      /send/i.test(b.ariaLabel)
    ) && !/another|reset/i.test(b.text)
  );
}

async function clickSendLive(chrome) {
  return chrome.evaluate(`(() => {
    const isClickable = (el) => {
      if (el.disabled) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) return false;
      let cur = el;
      let effOpacity = 1;
      while (cur && cur.nodeType === 1) {
        const s = getComputedStyle(cur);
        if (s.display === 'none' || s.visibility === 'hidden') return false;
        effOpacity *= parseFloat(s.opacity);
        cur = cur.parentElement;
      }
      return effOpacity > 0.05 && getComputedStyle(el).pointerEvents !== 'none';
    };
    const candidates = [...document.querySelectorAll('button')].filter((el) => {
      if (!isClickable(el)) return false;
      const label = ((el.textContent || '') + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.className || '')).toLowerCase();
      return (label.includes('send-hit-target') || label.includes('ocean-send-btn') || label.includes('send')) && !label.includes('another') && !label.includes('reset');
    });
    const btn = candidates[0];
    if (!btn) return { clicked: false, reason: 'No visible clickable Send button found' };
    btn.click();
    return {
      clicked: true,
      className: btn.className,
      text: (btn.textContent || '').trim(),
      ariaLabel: btn.getAttribute('aria-label') || '',
    };
  })()`);
}

async function clickResetLive(chrome) {
  return chrome.evaluate(`(() => {
    const isClickable = (el) => {
      if (el.disabled) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) return false;
      let cur = el;
      let effOpacity = 1;
      while (cur && cur.nodeType === 1) {
        const s = getComputedStyle(cur);
        if (s.display === 'none' || s.visibility === 'hidden') return false;
        effOpacity *= parseFloat(s.opacity);
        cur = cur.parentElement;
      }
      return effOpacity > 0.05 && getComputedStyle(el).pointerEvents !== 'none';
    };
    const candidates = [...document.querySelectorAll('button, a')].filter((el) => {
      if (!isClickable(el)) return false;
      const label = ((el.textContent || '') + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.className || '')).toLowerCase();
      return label.includes('dispatched-reset') || label.includes('another') || label.includes('reset') || label.includes('write');
    });
    const btn = candidates[0];
    if (!btn) return { clicked: false, reason: 'No visible clickable Reset/Send another button found' };
    btn.click();
    return {
      clicked: true,
      className: btn.className,
      text: (btn.textContent || '').trim(),
    };
  })()`);
}

async function checkVisibleDispatchedText(chrome, expectedSubstr) {
  return chrome.evaluate(`(() => {
    const isVis = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      let cur = el;
      let effOpacity = 1;
      while (cur && cur.nodeType === 1) {
        const s = getComputedStyle(cur);
        if (s.display === 'none' || s.visibility === 'hidden') return false;
        effOpacity *= parseFloat(s.opacity);
        cur = cur.parentElement;
      }
      return effOpacity > 0.1;
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const visibleTexts = [];
    let node;
    while ((node = walker.nextNode())) {
      const txt = (node.nodeValue || '').trim();
      if (!txt) continue;
      const el = node.parentElement;
      if (!el) continue;
      if (isVis(el)) visibleTexts.push(txt);
    }
    const joined = visibleTexts.join(' | ');
    return {
      found: joined.toLowerCase().includes(${JSON.stringify(expectedSubstr.toLowerCase())}),
      visibleTexts,
    };
  })()`);
}

async function saveShot(chrome, outDir, filename) {
  const file = path.join(outDir, filename);
  await chrome.screenshot(file);
  return { file, dims: readPngDimensions(file) };
}

async function verifyDemo(chrome, serverUrl, spec, args) {
  const report = {
    demo: spec.id,
    label: spec.label,
    backend: 'unknown',
    shots: [],
    consoleLogs: [],
    engineWarnings: [],
    failures: [],
  };

  console.log(`\n------------------------------------------------------------`);
  console.log(`Verifying ${spec.label} (?demo=${spec.id}&chrome=0)`);
  console.log(`------------------------------------------------------------`);

  chrome.logs.length = 0;
  const url = `${serverUrl}?demo=${spec.id}&chrome=0`;
  const readyExpr = `Boolean(window.__gelatinContact && window.__gelatinContact.getViewer && window.__gelatinContact.getViewer() && window.__gelatinContact.getState && window.__gelatinContact.getState().demo === '${spec.id}')`;

  await chrome.goto(url, readyExpr, 45000);
  await waitFonts(chrome, 3000);
  // Allow shader compilation, ocean iFFT warmup, and TAA convergence
  await waitFrames(chrome, 16);

  const idleDom = await inspectDomAndOverlay(chrome);
  report.backend = idleDom.state?.backend ?? 'unknown';
  console.log(`  Backend: ${report.backend} | Canvas: ${idleDom.canvas ? `${idleDom.canvas.width}x${idleDom.canvas.height} (CSS ${idleDom.canvas.cssWidth}x${idleDom.canvas.cssHeight})` : 'MISSING'}`);
  console.log(`  Idle phase: ${JSON.stringify(idleDom.state?.phase)}`);
  if (idleDom.formPlane) {
    console.log(`  FormPlane: (${idleDom.formPlane.x},${idleDom.formPlane.y}) ${idleDom.formPlane.w}x${idleDom.formPlane.h} | transform=${idleDom.formPlane.transform}`);
  }
  console.log(`  Inputs (${idleDom.inputs.length}):`, idleDom.inputs.map((i) => `${i.tag}[${i.name}] vis=${i.visible} (${i.rect.x},${i.rect.y} ${i.rect.w}x${i.rect.h})`).join('; '));
  const sendBtn = findSendButton(idleDom);
  console.log(`  Send button:`, sendBtn ? `"${sendBtn.text || sendBtn.ariaLabel}" (${sendBtn.rect.x},${sendBtn.rect.y} ${sendBtn.rect.w}x${sendBtn.rect.h})` : 'NOT FOUND');

  if (report.backend !== 'webgpu') {
    report.failures.push(`Expected hardware WebGPU backend, got '${report.backend}'`);
  }
  if (!idleDom.canvas || idleDom.canvas.width < 100 || idleDom.canvas.height < 100) {
    report.failures.push(`Canvas missing or collapsed: ${JSON.stringify(idleDom.canvas)}`);
  }
  if (idleDom.inputs.filter((i) => i.visible).length < 3) {
    report.failures.push(`Expected 3 visible form inputs in idle (Name, Email, Message), found ${idleDom.inputs.filter((i) => i.visible).length}`);
  }
  if (!sendBtn) {
    report.failures.push('No visible Send button found in idle');
  }

  // Capture the 4 milestone shots
  for (const shot of spec.shots) {
    if (shot.seek === null) {
      await waitFrames(chrome, 4);
    } else {
      await chrome.evaluate(`window.__gelatinContact.seekSend(${shot.seek})`);
      await waitFrames(chrome, 6);
      const afterSeek = await chrome.evaluate(`window.__gelatinContact.getState()`);
      console.log(`  seekSend(${shot.seek}) -> phase=${JSON.stringify(afterSeek?.phase)}`);
    }
    const saved = await saveShot(chrome, args.outDir, shot.file);
    console.log(`  Captured ${shot.file}: ${saved.dims.width}x${saved.dims.height} (${(saved.dims.bytes / 1024).toFixed(1)} KB) -> ${saved.file}`);
    report.shots.push({ ...shot, ...saved });
  }

  // Interactive Send -> Dispatched -> Reset verification
  if (!args.skipInteractive) {
    console.log(`  Running live interactive Send -> Dispatched -> Reset check...`);
    await chrome.evaluate(`window.__gelatinContact.reset()`);
    await waitFrames(chrome, 6);

    const clickRes = await clickSendLive(chrome);
    console.log(`  Live click Send:`, clickRes);
    if (!clickRes.clicked) {
      report.failures.push(`Live click Send failed: ${clickRes.reason}`);
    } else {
      await sleep(300);
      await waitFrames(chrome, 3);
      const duringAnim = await inspectDomAndOverlay(chrome);
      const visibleInputsDuringAnim = duringAnim.inputs.filter((i) => i.visible);
      console.log(`  During animation: phase=${JSON.stringify(duringAnim.state?.phase)}, visibleInputs=${visibleInputsDuringAnim.length}`);
      if (visibleInputsDuringAnim.length > 0) {
        report.failures.push(`Form inputs did not hide after Send click (still ${visibleInputsDuringAnim.length} visible)`);
      }

      // Poll until phase reaches dispatched
      const deadline = Date.now() + spec.timeoutMs;
      let phase = duringAnim.state?.phase;
      while (phase?.kind !== 'dispatched' && Date.now() < deadline) {
        await sleep(150);
        phase = await chrome.evaluate(`window.__gelatinContact.getState()?.phase`);
      }
      console.log(`  Post-animation phase: ${JSON.stringify(phase)}`);
      if (phase?.kind !== 'dispatched') {
        report.failures.push(`Did not reach 'dispatched' within ${spec.timeoutMs}ms (stuck at ${JSON.stringify(phase)})`);
      } else {
        await sleep(450); // allow confirmation fade-in transition
        const dispText = await checkVisibleDispatchedText(chrome, spec.dispatchedTitle);
        console.log(`  Dispatched UI text found ("${spec.dispatchedTitle}"): ${dispText.found}`);
        if (!dispText.found) {
          report.failures.push(`Dispatched confirmation "${spec.dispatchedTitle}" not visible (seen: ${dispText.visibleTexts.join(' | ').slice(0, 200)})`);
        }

        // Capture live dispatched confirmation overlay screenshot for art review
        const liveDispName = `${spec.shots[0].file.slice(0, 2)}-live-dispatched.png`;
        const liveSaved = await saveShot(chrome, args.outDir, liveDispName);
        console.log(`  Captured live dispatched confirmation: ${liveSaved.file}`);
        report.shots.push({ key: 'live-dispatched', file: liveDispName, seek: 1, caption: `${spec.label} live dispatched confirmation`, ...liveSaved });

        // Click Reset / Send another
        const resetRes = await clickResetLive(chrome);
        console.log(`  Live click Reset:`, resetRes);
        if (!resetRes.clicked) {
          report.failures.push(`Live click Reset failed: ${resetRes.reason}`);
        } else {
          await sleep(450);
          await waitFrames(chrome, 6);
          const afterReset = await inspectDomAndOverlay(chrome);
          const visInputsAfterReset = afterReset.inputs.filter((i) => i.visible).length;
          console.log(`  After Reset: phase=${JSON.stringify(afterReset.state?.phase)}, visibleInputs=${visInputsAfterReset}`);
          if (afterReset.state?.phase?.kind !== 'idle') {
            report.failures.push(`After Reset, expected phase 'idle', got ${JSON.stringify(afterReset.state?.phase)}`);
          }
          if (visInputsAfterReset < 3) {
            report.failures.push(`After Reset, expected 3 visible inputs, found ${visInputsAfterReset}`);
          }
        }
      }
    }
  }

  const finalState = await chrome.evaluate(`window.__gelatinContact.getState()`).catch(() => null);
  report.engineWarnings = Array.isArray(finalState?.warnings) ? [...finalState.warnings] : [];
  report.consoleLogs = [...chrome.logs];

  if (report.consoleLogs.length > 0) {
    console.log(`  [CONSOLE ERRORS/WARNINGS (${report.consoleLogs.length})]:`);
    for (const l of report.consoleLogs) {
      console.log(`    [${l.type}] ${l.text}`);
    }
    report.failures.push(`Console reported ${report.consoleLogs.length} error/warning entries`);
  }
  if (report.engineWarnings.length > 0) {
    console.log(`  [ENGINE WARNINGS (${report.engineWarnings.length})]:`);
    for (const w of report.engineWarnings) {
      console.log(`    ${w}`);
    }
    report.failures.push(`Engine reported ${report.engineWarnings.length} warnings`);
  }

  return report;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  console.log('Verification options:', args);

  if (!args.skipBuild) {
    runNpmStep('typecheck');
    runNpmStep('build');
  }

  const indexHtmlPath = path.join(DIST_DIR, 'index.html');
  if (!fs.existsSync(indexHtmlPath)) {
    throw new Error(`dist/index.html not found at ${indexHtmlPath}. Did vite build succeed?`);
  }

  fs.mkdirSync(args.outDir, { recursive: true });

  const server = await serve({
    folders: { '/': DIST_DIR },
    pages: { '/': fs.readFileSync(indexHtmlPath) },
  });
  console.log(`Static server serving dist/ at ${server.url}`);

  let chrome = null;
  const reports = [];
  let chromeUiShot = null;

  try {
    chrome = await openChrome({
      width: 1280,
      height: 720,
      dpr: 2,
      requireHardware: true,
      lockLabel: 'gelatin-contact-verify',
    });

    for (const demoId of args.demos) {
      const spec = DEMO_SPECS[demoId];
      if (!spec) throw new Error(`Unknown demo id: ${demoId}`);
      const r = await verifyDemo(chrome, server.url, spec, args);
      reports.push(r);
    }

    // Also verify default showcase chrome toolbar & live demo switching if running all demos
    if (args.demos.length === 3 && !args.skipInteractive) {
      console.log(`\n------------------------------------------------------------`);
      console.log(`Verifying Showcase Chrome & Demo Switcher (?demo=scroll)`);
      console.log(`------------------------------------------------------------`);
      chrome.logs.length = 0;
      const readyExpr = `Boolean(window.__gelatinContact && window.__gelatinContact.getViewer && window.__gelatinContact.getViewer())`;
      await chrome.goto(`${server.url}?demo=scroll`, readyExpr, 45000);
      await waitFonts(chrome, 2500);
      await waitFrames(chrome, 12);
      chromeUiShot = await saveShot(chrome, args.outDir, 'showcase-chrome.png');
      console.log(`  Captured showcase-chrome.png -> ${chromeUiShot.file}`);

      // Test programmatic switchDemo across all 3 demos
      for (const nextId of ['bottle', 'origami', 'scroll']) {
        await chrome.evaluate(`window.__gelatinContact.switchDemo('${nextId}')`);
        await waitFrames(chrome, 10);
        const st = await chrome.evaluate(`window.__gelatinContact.getState()`);
        console.log(`  switchDemo('${nextId}') -> demo=${st?.demo}, phase=${JSON.stringify(st?.phase)}, warnings=${st?.warnings?.length ?? 0}`);
        if (st?.demo !== nextId) {
          reports[0].failures.push(`switchDemo('${nextId}') failed: active demo is ${st?.demo}`);
        }
      }
      if (chrome.logs.length > 0) {
        console.log(`  [CHROME/SWITCHER CONSOLE LOGS (${chrome.logs.length})]:`);
        for (const l of chrome.logs) console.log(`    [${l.type}] ${l.text}`);
        reports[0].failures.push(`Demo switching logged ${chrome.logs.length} console errors/warnings`);
      }
    }

    console.log(`\n============================================================`);
    console.log(`ADAPTERS:`, JSON.stringify(chrome.adapters));
    console.log(`============================================================`);
    let totalFailures = 0;
    for (const r of reports) {
      const status = r.failures.length === 0 ? 'PASS' : 'FAIL';
      totalFailures += r.failures.length;
      console.log(`[${status}] ${r.label} (backend=${r.backend}, console=${r.consoleLogs.length}, warnings=${r.engineWarnings.length})`);
      for (const f of r.failures) {
        console.log(`  - FAILURE: ${f}`);
      }
    }
    console.log(`\nSCREENSHOT MANIFEST:`);
    for (const r of reports) {
      for (const s of r.shots) {
        console.log(`Screenshot: ${s.file} | ${s.caption}`);
      }
    }
    if (chromeUiShot) {
      console.log(`Screenshot: ${chromeUiShot.file} | Showcase toolbar chrome over V1 scroll demo`);
    }

    if (totalFailures > 0) {
      console.error(`\nVerification completed with ${totalFailures} engineering failure(s).`);
      process.exitCode = 1;
    } else {
      console.log(`\nAll automated engineering checks PASSED! Proceed to visual inspection.`);
    }
  } finally {
    if (chrome) await chrome.close().catch(() => {});
    server.close();
  }
}

main().catch((err) => {
  console.error('\n[FATAL VERIFICATION ERROR]');
  console.error(err?.stack || String(err));
  process.exit(1);
});
