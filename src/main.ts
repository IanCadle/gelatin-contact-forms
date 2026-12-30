import { mountViewer, type PickHit, type ToneMappingMode, type ViewerHandle } from '@gelatin/engine';
import { DomOverlayController } from './core/dom-overlay';
import {
  DEFAULT_FORM_DATA_BY_DEMO,
  createBlankPaperCanvas,
  renderFormCanvas,
} from './core/paper-texture';
import { SoundEngine } from './core/sound';
import type {
  ContactFormData,
  ContactSceneController,
  DemoId,
  FormPhase,
} from './core/types';
import { createBottleScene } from './scenes/bottle';
import { createOrigamiScene } from './scenes/origami';
import { createPigeonScene } from './scenes/pigeon';

export interface GelatinContactDebugApi {
  switchDemo(id: DemoId): Promise<void>;
  setFormData(data: Partial<ContactFormData>): void;
  triggerSend(): void;
  seekSend(progress01: number): Promise<void>;
  reset(): void;
  getState(): {
    demo: DemoId;
    phase: FormPhase;
    backend: string;
    warnings: string[];
  };
  getViewer(): ViewerHandle | null;
}

declare global {
  interface Window {
    __gelatinContact?: GelatinContactDebugApi;
  }
}

const VALID_DEMOS: readonly DemoId[] = ['scroll', 'bottle', 'origami'];

function parseInitialParams(): { demo: DemoId; chromeHidden: boolean } {
  const params = new URLSearchParams(window.location.search);
  const rawDemo = params.get('demo');
  const demo: DemoId =
    rawDemo === 'scroll' || rawDemo === 'bottle' || rawDemo === 'origami'
      ? rawDemo
      : 'scroll';
  const chromeHidden = params.get('chrome') === '0';
  return { demo, chromeHidden };
}

function createControllerForDemo(id: DemoId): ContactSceneController {
  switch (id) {
    case 'scroll':
      return createPigeonScene();
    case 'bottle':
      return createBottleScene();
    case 'origami':
      return createOrigamiScene();
  }
}

/** Progress values at which, between them, every part of a send animation is on screen. */
const WARM_UP_STOPS = [0.02, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];

/**
 * Draws until the picture is whole. The engine leaves a part out while its pipeline is compiling and
 * asks for the pipeline only when it first has the part to draw, so `whenReady()` alone can pass
 * before anything was asked for. The picture is whole once a frame draws no more than the last did.
 */
async function drawUntilComplete(viewer: ViewerHandle): Promise<void> {
  let before = '';
  for (let i = 0; i < 10; i++) {
    await viewer.advance(0.016);
    const { drawCalls, triangles } = viewer.getTelemetry();
    const now = `${drawCalls}/${triangles}`;
    if (now === before) return;
    before = now;
    await viewer.whenReady();
  }
}

function inferStageLabel(demo: DemoId, progress01: number): string {
  if (demo === 'scroll') {
    if (progress01 < 0.30) return '02 · ROLL & SEAL';
    if (progress01 < 0.64) return '03 · PICKUP';
    return '04 · DISPATCHED';
  }
  if (demo === 'bottle') {
    if (progress01 < 0.36) return '01 · ROLL INTO BOTTLE';
    if (progress01 < 0.56) return '02 · CORK & SEAL';
    return '03 · CAST TO SEA';
  }
  if (progress01 < 0.54) return '01 · CREASE & FOLD';
  if (progress01 < 0.70) return '02 · WIND UP';
  return '03 · LAUNCH';
}

function isSendMeshHit(hit: PickHit | null): boolean {
  if (!hit || !hit.hit) return false;
  const tag = `${hit.id ?? ''} ${hit.name ?? ''}`.toLowerCase();
  return /wax|seal|send|button|disc/.test(tag);
}

async function bootstrap(): Promise<void> {
  const appEl = document.getElementById('app');
  const stageEl = document.getElementById('stage');
  const overlayRootEl = document.getElementById('overlay-root');
  const chromeEl = document.getElementById('showcase-chrome');
  const btnOrbit = document.getElementById('btn-orbit') as HTMLButtonElement | null;
  const btnSound = document.getElementById('btn-sound') as HTMLButtonElement | null;
  const btnSoundLabel = document.getElementById('btn-sound-label');
  const btnFullscreen = document.getElementById('btn-fullscreen') as HTMLButtonElement | null;
  const badgeBackend = document.getElementById('badge-backend');
  const badgeStage = document.getElementById('badge-stage');
  const tabButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>('.showcase-tab[data-demo]'),
  );

  if (!appEl || !stageEl || !overlayRootEl) {
    throw new Error('Missing required showcase DOM containers (#app, #stage, #overlay-root).');
  }

  const { demo: initialDemo, chromeHidden } = parseInitialParams();
  if (chromeEl) {
    chromeEl.hidden = chromeHidden;
  }

  const warnings: string[] = [];
  const recordWarning = (msg: string): void => {
    if (!msg) return;
    if (warnings.length < 100 && !warnings.includes(msg)) {
      warnings.push(msg);
    }
  };

  // Capture non-fatal engine warnings without silencing console output
  const origConsoleWarn = console.warn.bind(console);
  console.warn = (...args: unknown[]) => {
    const text = args
      .map((a) => (typeof a === 'string' ? a : a instanceof Error ? a.message : String(a)))
      .join(' ');
    recordWarning(text);
    origConsoleWarn(...args);
  };

  const sound = new SoundEngine();
  let viewer: ViewerHandle | null = null;
  let controller: ContactSceneController | null = null;
  let currentDemo: DemoId = initialDemo;
  let phase: FormPhase = { kind: 'idle' };
  let userEditedForm = false;
  let formData: ContactFormData = { ...DEFAULT_FORM_DATA_BY_DEMO[initialDemo] };
  let orbitEnabled = false;
  let seekPinnedProgress: number | null = null;
  let switchGeneration = 0;
  let isSwitching = false;
  let activeSwitchPromise: Promise<void> = Promise.resolve();

  const resetTaaSafe = (v: ViewerHandle): void => {
    if (v.backend === 'webgpu') {
      v.resetTAA();
    }
  };

  const setPhase = (next: FormPhase, instant = false): void => {
    phase = next;
    overlay.setPhase(next, instant);
    if (badgeStage) {
      if (next.kind === 'animating' && next.stage) {
        badgeStage.textContent = next.stage;
        badgeStage.hidden = false;
      } else if (next.kind === 'dispatched') {
        badgeStage.textContent = 'DISPATCHED';
        badgeStage.hidden = false;
      } else {
        badgeStage.hidden = true;
      }
    }
  };

  const triggerSend = (): void => {
    if (!viewer || !controller || isSwitching) return;
    if (phase.kind !== 'idle') return;

    seekPinnedProgress = null;
    controller.setSendHover(false);

    void controller.applyFormTexture(viewer, renderFormCanvas(controller.meta.theme, formData));
    controller.startSend();
    setPhase(
      {
        kind: 'animating',
        stage: inferStageLabel(currentDemo, 0.01),
        progress: 0.01,
      },
      false,
    );
    sound.playSendSequence(currentDemo, controller.meta.durationSec);
  };

  const reset = (): void => {
    if (!viewer || !controller || isSwitching) return;
    sound.cancelScheduled();
    void showIdle(viewer, controller, false);
  };

  /** Back to the open form, what was typed still in it, with the clock running again. */
  const showIdle = async (v: ViewerHandle, scene: ContactSceneController, instant: boolean): Promise<void> => {
    seekPinnedProgress = null;
    scene.setSendHover(false);
    scene.reset(v);
    setPhase({ kind: 'idle' }, instant);
    // The history is cleared after the sheet is blank, or the old text would ghost into it.
    await scene.applyFormTexture(v, createBlankPaperCanvas(scene.meta.theme));
    if (controller !== scene) return;
    resetTaaSafe(v);
    await v.advance(0.016, { resumeRealtime: true });
    if (controller === scene) overlay.syncProjection(v, scene.getPaperQuad());
  };

  const seekSend = async (progress01: number): Promise<void> => {
    while (isSwitching) await activeSwitchPromise;
    if (!viewer || !controller) return;
    sound.cancelScheduled();
    const p = Math.max(0, Math.min(1, Number(progress01) || 0));
    if (p <= 0) return showIdle(viewer, controller, true);

    seekPinnedProgress = p;

    const nextPhase: FormPhase =
      p >= 1
        ? { kind: 'dispatched' }
        : { kind: 'animating', stage: inferStageLabel(currentDemo, p), progress: p };
    setPhase(nextPhase, true);

    controller.seekSend(p, viewer);
    await controller.applyFormTexture(viewer, renderFormCanvas(controller.meta.theme, formData));
    // A Reset or a later seek may have come in between; this one must not stop its clock.
    if (seekPinnedProgress !== p) return;
    resetTaaSafe(viewer);
    await viewer.advance(0.016);
  };

  const setFormData = (patch: Partial<ContactFormData>): void => {
    userEditedForm = true;
    formData = {
      name: patch.name !== undefined ? patch.name : formData.name,
      email: patch.email !== undefined ? patch.email : formData.email,
      message: patch.message !== undefined ? patch.message : formData.message,
    };
    overlay.setFormData(formData);
    if (viewer && controller && phase.kind !== 'idle') {
      void controller.applyFormTexture(viewer, renderFormCanvas(controller.meta.theme, formData));
    }
  };

  const overlay = new DomOverlayController(overlayRootEl, {
    onDataChange: (next) => {
      userEditedForm = true;
      formData = { ...next };
    },
    onTyping: () => {
      sound.playKeyTick();
      controller?.onUserTyping();
    },
    onSend: () => {
      triggerSend();
    },
    onSendHover: (hovered) => {
      if (hovered) sound.playHoverTick();
      controller?.setSendHover(hovered);
    },
    onReset: () => {
      reset();
    },
  });
  overlay.setChromeHidden(chromeHidden);
  void overlay.cover(initialDemo);

  const handlePickHit = (hit: PickHit | null): void => {
    if (phase.kind !== 'idle' || isSwitching) return;
    if (isSendMeshHit(hit)) {
      triggerSend();
    }
  };

  const handleTick = (dt: number, elapsedSec: number, v: ViewerHandle): void => {
    if (!controller || isSwitching) return;

    if (seekPinnedProgress !== null) {
      controller.seekSend(seekPinnedProgress, v);
      return;
    }

    const nextPhase = controller.tick(dt, elapsedSec, v);

    if (
      nextPhase.kind !== phase.kind ||
      (nextPhase.kind === 'animating' &&
        phase.kind === 'animating' &&
        (nextPhase.stage !== phase.stage || Math.abs(nextPhase.progress - phase.progress) > 0.004))
    ) {
      setPhase(nextPhase, false);
    }

    if (nextPhase.kind === 'idle') {
      overlay.syncProjection(v, controller.getPaperQuad());
    }
  };

  const updateTabUi = (id: DemoId): void => {
    for (const btn of tabButtons) {
      const active = btn.dataset.demo === id;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    }
  };

  const syncUrlDemo = (id: DemoId): void => {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('demo', id);
      window.history.replaceState(null, '', url.toString());
    } catch {
      // Ignore history errors in sandboxed iframes
    }
  };

  /**
   * Takes the whole flight through once, out of sight: every part is uploaded, compiled and drawn
   * here instead of at its first appearance after a click on Send.
   */
  const warmUp = async (v: ViewerHandle, scene: ContactSceneController, stale: () => boolean): Promise<void> => {
    await scene.applyFormTexture(v, renderFormCanvas(scene.meta.theme, formData));
    // The second time round nothing is left out any more, so each part really gets drawn.
    for (let round = 0; round < 2; round++) {
      for (const p of WARM_UP_STOPS) {
        if (stale()) return;
        scene.seekSend(p, v);
        // The form fades out under the cover as it does after a click.
        setPhase({ kind: 'animating', stage: '', progress: p });
        await v.advance(0.016);
      }
      await v.whenReady();
    }
  };

  const switchDemo = async (id: DemoId): Promise<void> => {
    if (!viewer || !VALID_DEMOS.includes(id)) return;
    const v = viewer;

    const gen = ++switchGeneration;
    const stale = (): boolean => gen !== switchGeneration;
    isSwitching = true;
    currentDemo = id;
    updateTabUi(id);
    syncUrlDemo(id);
    sound.cancelScheduled();
    seekPinnedProgress = null;

    // One switch at a time: two scenes mounting into the same viewer leave each other's sea, lamps
    // and passes behind. Of several clicks in a row only the last one gets as far as mounting.
    const earlier = activeSwitchPromise.catch(() => {});
    activeSwitchPromise = (async () => {
      await overlay.cover(id);
      await earlier;
      if (stale()) return;

      // Frames are drawn on request until the scene is whole.
      await v.advance(0, { waitGpu: false });
      if (controller) {
        const wasBottle = controller.meta.id === 'bottle';
        controller.dispose();
        controller = null;
        // Clean cross-scene WebGPU features before mounting the next scene
        if (v.backend === 'webgpu') {
          v.clearCustomPasses();
          if (wasBottle) await v.setOceanIfft(null).catch(() => {});
          await v.setAreaLights(null).catch(() => {});
          await v.setDecals(null).catch(() => {});
        }
      }

      if (!userEditedForm) {
        formData = { ...DEFAULT_FORM_DATA_BY_DEMO[id] };
      }

      const scene = createControllerForDemo(id);
      (v.renderer as { setToneMapping?(mode: ToneMappingMode): boolean }).setToneMapping?.(
        scene.meta.toneMapping,
      );
      // Known before it is mounted, so a switch that comes in meanwhile, or a mount that fails
      // halfway, still leaves something to clear away.
      controller = scene;
      await scene.mount(v);
      if (stale()) return;

      appEl.dataset.theme = scene.meta.theme;
      overlay.setScene(scene.meta, formData);
      if (v.getOrbitEnabled() !== orbitEnabled) {
        v.setOrbitEnabled(orbitEnabled);
      }
      await warmUp(v, scene, stale);
      if (stale()) return;
      // At once: the confirmation shown during the warm-up must not still be fading when the cover lifts.
      await showIdle(v, scene, true);
      await drawUntilComplete(v);
      await v.advance(0.016, { resumeRealtime: true });
      if (stale()) return;
      isSwitching = false;
      await overlay.uncover();
    })();
    try {
      await activeSwitchPromise;
    } catch (err) {
      // A scene that cannot be mounted must not leave the form shut behind the cover.
      if (!stale()) {
        isSwitching = false;
        void overlay.uncover();
      }
      throw err;
    }
  };

  // Mount persistent Gelatin Cinema Viewer
  viewer = await mountViewer(stageEl, null, {
    preferredBackend: 'auto',
    quality: 'cinema',
    msaa: 4,
    shadows: true,
    ssao: true,
    taa: true,
    anisotropy: 16,
    compactTextures: true,
    // Culling on the graphics card pays off with thousands of parts. Here it only adds a second set of shaders to compile.
    gpuCull: false,
    continuous: true,
    interactive: false,
    autoFrame: false,
    camera: {
      onWarning: (msg) => recordWarning(msg),
    },
    onBackendSelected: (backend) => {
      if (badgeBackend) {
        badgeBackend.textContent = backend.toUpperCase();
      }
    },
    onPick: (hit) => handlePickHit(hit),
    onTick: (dt, elapsedSec, v) => handleTick(dt, elapsedSec, v),
    onDeviceLost: (info) =>
      recordWarning(`Device lost: ${info.message ?? info.reason ?? 'unknown'}`),
  }).catch((err) => {
    void overlay.uncover();
    throw err;
  });

  if (badgeBackend) {
    badgeBackend.textContent = viewer.backend.toUpperCase();
  }

  // More than two cascades also turns on soft sun shadows. WebGL 2 has one shadow map and warns if asked.
  if (viewer.backend === 'webgpu') viewer.setSunCascades(4);

  // Direct canvas click picking for 3D wax seal / cobalt button while orbit is disabled
  let pointerDownPos: { x: number; y: number } | null = null;
  viewer.canvas.addEventListener('pointerdown', (e) => {
    pointerDownPos = { x: e.clientX, y: e.clientY };
  });
  viewer.canvas.addEventListener('pointerup', (e) => {
    if (!pointerDownPos || !viewer || phase.kind !== 'idle' || isSwitching) return;
    const dist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
    pointerDownPos = null;
    if (dist > 6) return;
    if (viewer.getOrbitEnabled()) return; // handled by viewer onPick when orbit is attached

    const rect = viewer.canvas.getBoundingClientRect();
    const cssX = e.clientX - rect.left;
    const cssY = e.clientY - rect.top;
    viewer
      .pickAt(cssX, cssY, { space: 'css' })
      .then((hit) => handlePickHit(hit))
      .catch(() => {});
  });

  // Wire showcase chrome UI controls
  for (const btn of tabButtons) {
    btn.addEventListener('click', (e) => {
      const id = btn.dataset.demo as DemoId | undefined;
      if (!id || id === currentDemo) return;
      sound.unlock(e);
      void switchDemo(id);
    });
  }

  btnOrbit?.addEventListener('click', () => {
    if (!viewer) return;
    orbitEnabled = !orbitEnabled;
    viewer.setOrbitEnabled(orbitEnabled);
    btnOrbit.classList.toggle('is-active', orbitEnabled);
    btnOrbit.setAttribute('aria-pressed', orbitEnabled ? 'true' : 'false');
    sound.playHoverTick();
  });

  btnSound?.addEventListener('click', (e) => {
    const muted = sound.toggleMuted(e);
    btnSound.classList.toggle('is-active', !muted);
    btnSound.classList.toggle('is-muted', muted);
    btnSound.setAttribute('aria-pressed', muted ? 'false' : 'true');
    if (btnSoundLabel) {
      btnSoundLabel.textContent = muted ? 'Muted' : 'Sound';
    }
  });

  btnFullscreen?.addEventListener('click', () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  });

  window.addEventListener('resize', () => {
    if (viewer && controller && phase.kind === 'idle') {
      overlay.syncProjection(viewer, controller.getPaperQuad());
    }
  });

  // Mount initial demo before exposing window.__gelatinContact so tests never race mount
  await switchDemo(initialDemo);

  window.__gelatinContact = {
    switchDemo,
    setFormData,
    triggerSend,
    seekSend,
    reset,
    getState: () => ({
      demo: currentDemo,
      phase,
      backend: viewer?.backend ?? 'none',
      warnings: [...warnings],
    }),
    getViewer: () => viewer,
  };
}

bootstrap().catch((err) => {
  console.error('[GelatinContact] Failed to initialize showcase:', err);
});
