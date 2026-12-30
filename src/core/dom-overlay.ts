import type { ViewerHandle } from '@gelatin/engine';
import PLACEMENT from '../stills/placement.json';
import { DEMOS } from './demos';
import type { ContactFormData, DemoId, FormPhase, PaperQuadCorners, ShowcaseSceneMeta } from './types';

export interface DomOverlayCallbacks {
  onDataChange: (data: ContactFormData) => void;
  onTyping: () => void;
  onSend: () => void;
  onSendHover: (hovered: boolean) => void;
  onReset: () => void;
}

interface Pt2 {
  x: number;
  y: number;
}

/** Where the sheet and its Send button are on the page, in CSS pixels. */
interface ScreenLayout {
  /** Top left, top right, bottom left, bottom right. */
  readonly corners: readonly [Pt2, Pt2, Pt2, Pt2];
  readonly send: Pt2;
  readonly sendRadius: Pt2;
}

const CANONICAL_SIZE: Record<'parchment' | 'ocean' | 'origami', readonly [number, number]> = {
  parchment: [766, 700],
  ocean: [640, 480],
  origami: [640, 480],
};

/** Behind the picture of a scene, and in its place until it has arrived: about its mean colour. */
const COVER_COLOR: Record<DemoId, string> = { scroll: '#e1dace', bottle: '#839d9c', origami: '#e9e8e3' };

/** Just short of solid. Chrome skips whatever lies under a solid layer, so nothing would warm up. */
const COVER_OPACITY = 0.999;

function computeHomographyMatrix3d(
  w: number,
  h: number,
  p0: Pt2,
  p1: Pt2,
  p2: Pt2,
  p3: Pt2,
): string | null {
  const dx1 = p1.x - p3.x;
  const dx2 = p2.x - p3.x;
  const sx = p0.x - p1.x - p2.x + p3.x;

  const dy1 = p1.y - p3.y;
  const dy2 = p2.y - p3.y;
  const sy = p0.y - p1.y - p2.y + p3.y;

  const det = dx1 * dy2 - dx2 * dy1;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-4) return null;

  // Front-facing screen-space winding check (screen Y points down)
  const signedArea = (p1.x - p0.x) * (p2.y - p0.y) - (p1.y - p0.y) * (p2.x - p0.x);
  if (!Number.isFinite(signedArea) || signedArea < 120) return null;

  const g = (sx * dy2 - sy * dx2) / det;
  const hh = (dx1 * sy - dy1 * sx) / det;

  const a = (p1.x - p0.x + g * p1.x) / w;
  const d = (p1.y - p0.y + g * p1.y) / w;
  const gp = g / w;

  const b = (p2.x - p0.x + hh * p2.x) / h;
  const e = (p2.y - p0.y + hh * p2.y) / h;
  const hp = hh / h;

  const c = p0.x;
  const f = p0.y;

  const nums = [a, d, 0, gp, b, e, 0, hp, 0, 0, 1, 0, c, f, 0, 1];
  for (let i = 0; i < nums.length; i++) {
    if (!Number.isFinite(nums[i])) return null;
  }

  return `matrix3d(${nums.map((n) => n.toFixed(6)).join(',')})`;
}

function projectPointCss(
  viewer: ViewerHandle,
  point: readonly [number, number, number],
  offsetX: number,
  offsetY: number,
): { x: number; y: number; inFront: boolean } | null {
  const res = viewer.project(point, { space: 'css' });
  if (!res || !Number.isFinite(res.cssX) || !Number.isFinite(res.cssY)) return null;
  return {
    x: res.cssX + offsetX,
    y: res.cssY + offsetY,
    inFront: res.inFront,
  };
}

function normalize3(x: number, y: number, z: number): [number, number, number] {
  const len = Math.hypot(x, y, z) || 1;
  return [x / len, y / len, z / len];
}

export class DomOverlayController {
  private readonly root: HTMLElement;
  private readonly callbacks: DomOverlayCallbacks;

  private readonly editorialHeaderEl: HTMLElement;
  private readonly origamiHeroEl: HTMLElement;
  private readonly formPlaneEl: HTMLFormElement;
  private readonly sendHitTargetEl: HTMLButtonElement;
  private readonly dispatchedEl: HTMLElement;
  private readonly waitingEl: HTMLElement;
  private readonly coverEl: HTMLElement;

  private nameInput: HTMLInputElement | null = null;
  private emailInput: HTMLInputElement | null = null;
  private messageInput: HTMLTextAreaElement | null = null;

  private meta: ShowcaseSceneMeta | null = null;
  private data: ContactFormData = { name: '', email: '', message: '' };
  private phase: FormPhase = { kind: 'idle' };
  private chromeHidden = false;
  private waiting = false;
  private turn = 0;
  private lastTransformStr = '';
  private lastHitKey = '';
  private hoveredSend = false;

  constructor(root: HTMLElement, callbacks: DomOverlayCallbacks) {
    this.root = root;
    this.callbacks = callbacks;

    this.editorialHeaderEl = document.createElement('header');
    this.editorialHeaderEl.className = 'editorial-header';
    this.editorialHeaderEl.setAttribute('aria-label', 'Editorial page header');

    this.origamiHeroEl = document.createElement('div');
    this.origamiHeroEl.className = 'origami-hero-heading';
    this.origamiHeroEl.innerHTML = `
      <h1 class="origami-hero-title">Say Hello</h1>
      <p class="origami-hero-subtitle">A paper-crafted message experience.</p>
    `;

    this.formPlaneEl = document.createElement('form');
    this.formPlaneEl.className = 'form-plane';
    this.formPlaneEl.noValidate = true;
    this.formPlaneEl.addEventListener('submit', (e) => {
      e.preventDefault();
      this.callbacks.onSend();
    });

    this.sendHitTargetEl = document.createElement('button');
    this.sendHitTargetEl.type = 'button';
    this.sendHitTargetEl.className = 'send-hit-target';
    this.sendHitTargetEl.setAttribute('aria-label', 'Send message');
    this.sendHitTargetEl.addEventListener('pointerenter', () => {
      if (this.phase.kind !== 'idle') return;
      this.hoveredSend = true;
      this.callbacks.onSendHover(true);
    });
    this.sendHitTargetEl.addEventListener('pointerleave', () => {
      if (this.hoveredSend) {
        this.hoveredSend = false;
        this.callbacks.onSendHover(false);
      }
    });
    this.sendHitTargetEl.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this.phase.kind === 'idle') {
        this.callbacks.onSend();
      }
    });

    this.dispatchedEl = document.createElement('div');
    this.dispatchedEl.className = 'dispatched-overlay';
    this.dispatchedEl.setAttribute('role', 'status');
    this.dispatchedEl.setAttribute('aria-live', 'polite');

    // For screen readers: the form is shut while a message waits for its scene.
    this.waitingEl = document.createElement('p');
    this.waitingEl.className = 'visually-hidden';
    this.waitingEl.setAttribute('role', 'status');

    this.coverEl = document.createElement('div');
    this.coverEl.className = 'stage-cover';
    this.coverEl.style.opacity = String(COVER_OPACITY);

    this.root.append(
      this.coverEl,
      this.editorialHeaderEl,
      this.origamiHeroEl,
      this.formPlaneEl,
      this.sendHitTargetEl,
      this.dispatchedEl,
      this.waitingEl,
    );
  }

  /**
   * Opens a demo's form over a picture of its scene. The form can be used at once, while the scene
   * itself is still being made behind the picture. Resolves when the stage is out of sight and the
   * picture is there. `data` is read when the form is made.
   */
  public async open(demo: DemoId, data: () => ContactFormData): Promise<void> {
    const turn = ++this.turn;
    const still = document.createElement('img');
    still.alt = '';
    this.chooseStill(still, demo);
    const loaded = still.decode().catch(() => {});
    // The first form waits for nothing. A later one comes in together with its picture.
    if (this.meta) {
      this.root.inert = true;
      await loaded;
      if (turn !== this.turn) return;
    }
    this.coverEl.style.backgroundColor = COVER_COLOR[demo];
    this.coverEl.replaceChildren(still);
    this.phase = { kind: 'idle' };
    this.setScene(DEMOS[demo], data());
    this.placeOnStill();
    if (getComputedStyle(this.coverEl).opacity !== String(COVER_OPACITY)) await this.fadeCover(COVER_OPACITY, 180);
    if (turn === this.turn) this.root.inert = false;
    await loaded;
  }

  /** Takes the picture away from in front of the finished scene. */
  public uncover(): Promise<void> {
    return this.fadeCover(0, 420);
  }

  /** Sizes the picture as the scene's camera would and returns the pixels in one height of its idle view. */
  private chooseStill(still: HTMLImageElement, demo: DemoId): number {
    const { minAspect, tallHeight } = PLACEMENT[demo];
    const { clientWidth, clientHeight } = this.root;
    // A narrow window shows the full width of the view and more above and below it (see `fitFov`).
    const unit = Math.min(clientHeight, clientWidth / minAspect);
    const tall = unit < clientHeight;
    const src = new URL(`../stills/${demo}-${tall ? 'tall' : 'wide'}.webp`, import.meta.url).href;
    if (still.src !== src) still.src = src;
    still.style.height = `${unit * (tall ? tallHeight : 1)}px`;
    return unit;
  }

  /** Lays the form over the sheet in the picture, where the live scene will put it too. */
  public placeOnStill(): void {
    const still = this.coverEl.querySelector('img');
    if (!still || !this.meta) return;
    const { corners, send, sendRadius } = PLACEMENT[this.meta.id];
    const unit = this.chooseStill(still, this.meta.id);
    // Stretched behind the picture, for the edges of a window wider or taller than it.
    this.coverEl.style.backgroundImage = `url("${still.src}")`;
    const at = ([x, y]: readonly number[]): Pt2 => ({
      x: this.root.clientWidth / 2 + x! * unit,
      y: this.root.clientHeight / 2 + y! * unit,
    });
    const [tl, tr, bl, br] = corners.map(at) as [Pt2, Pt2, Pt2, Pt2];
    this.place({ corners: [tl, tr, bl, br], send: at(send), sendRadius: { x: sendRadius[0]! * unit, y: sendRadius[1]! * unit } });
  }

  /** The message was sent before the scene could play it: holds the form and marks the button as busy. */
  public setWaiting(waiting: boolean): void {
    this.waiting = waiting;
    this.root.classList.toggle('overlay-root--waiting', waiting);
    this.waitingEl.textContent = waiting ? 'Sending' : '';
    this.updateVisibility(true);
  }

  private async fadeCover(opacity: number, duration: number): Promise<void> {
    const from = getComputedStyle(this.coverEl).opacity;
    // A longer fade still running would show through again once this one ends.
    for (const fade of this.coverEl.getAnimations()) fade.finish();
    this.coverEl.style.opacity = String(opacity);
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    await this.coverEl.animate([{ opacity: from }, { opacity }], { duration: still ? 0 : duration, easing: 'ease-out' }).finished;
  }

  public setChromeHidden(hidden: boolean): void {
    this.chromeHidden = hidden;
    this.root.classList.toggle('overlay-root--frameless', hidden);
    this.updateVisibility(true);
  }

  private setScene(meta: ShowcaseSceneMeta, data: ContactFormData): void {
    this.meta = meta;
    this.data = { ...data };
    this.lastTransformStr = '';
    this.lastHitKey = '';
    this.hoveredSend = false;

    this.buildEditorialHeader(meta.id);
    this.buildFormContent(meta);
    this.buildDispatchedContent(meta);
    this.applyFormDataToInputs();
    this.updateVisibility(true);
  }

  public setFormData(data: ContactFormData): void {
    this.data = { ...data };
    this.applyFormDataToInputs();
  }

  public setPhase(phase: FormPhase, instant = false): void {
    this.phase = phase;
    if (phase.kind !== 'idle' && this.hoveredSend) {
      this.hoveredSend = false;
      this.callbacks.onSendHover(false);
    }
    this.updateVisibility(instant);
  }

  private buildEditorialHeader(demo: DemoId): void {
    this.editorialHeaderEl.dataset.demo = demo;
    if (demo === 'scroll') {
      this.editorialHeaderEl.innerHTML = `
        <div class="editorial-header__inner editorial-header__inner--spread">
          <span class="editorial-brand">STUDIO</span>
          <nav class="editorial-nav" aria-label="Studio navigation">
            <span class="editorial-nav__item">Work</span>
            <span class="editorial-nav__item">About</span>
            <span class="editorial-nav__item editorial-nav__item--active">Contact</span>
          </nav>
        </div>
      `;
    } else if (demo === 'bottle') {
      this.editorialHeaderEl.innerHTML = `
        <div class="editorial-header__inner editorial-header__inner--center">
          <span class="editorial-center-title">CONTACT</span>
        </div>
      `;
    } else {
      this.editorialHeaderEl.innerHTML = `
        <div class="editorial-header__inner editorial-header__inner--origami">
          <span class="editorial-brand editorial-brand--origami">
            <svg class="editorial-fold-mark" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">
              <polygon points="12 2.5 20.2 7.25 20.2 16.75 12 21.5 3.8 16.75 3.8 7.25" />
              <polyline points="7.9 4.9 16.1 9.6 7.9 14.4 16.1 19.1" />
              <line x1="3.8" y1="7.25" x2="12" y2="12" />
              <line x1="12" y1="12" x2="20.2" y2="16.75" />
            </svg>
            <span>STUDIO</span>
          </span>
          <nav class="editorial-nav editorial-nav--origami" aria-label="Studio navigation">
            <span class="editorial-nav__item">Work</span>
            <span class="editorial-nav__item">Approach</span>
            <span class="editorial-nav__item editorial-nav__item--underlined">Contact</span>
          </nav>
        </div>
      `;
    }
  }

  private buildFormContent(meta: ShowcaseSceneMeta): void {
    const theme = meta.theme;
    const [w, h] = CANONICAL_SIZE[theme];
    this.formPlaneEl.className = `form-plane form-plane--${theme}`;
    this.formPlaneEl.style.width = `${w}px`;
    this.formPlaneEl.style.height = `${h}px`;

    if (theme === 'parchment') {
      this.formPlaneEl.innerHTML = `
        <div class="parchment-header">
          <div class="parchment-title">SEND A DISPATCH</div>
          <svg class="parchment-ornament" viewBox="0 0 220 18" aria-hidden="true">
            <line x1="4" y1="8" x2="90" y2="8" />
            <line x1="130" y1="8" x2="216" y2="8" />
            <circle cx="110" cy="10.5" r="3.4" />
            <path d="M90 8 C98 2, 102 15, 106.5 10.5" />
            <path d="M130 8 C122 2, 118 15, 113.5 10.5" />
          </svg>
        </div>
        <div class="parchment-row-two">
          <label class="parchment-field">
            <span class="parchment-label">Name</span>
            <input type="text" name="name" autocomplete="name" spellcheck="false" placeholder="Your name" />
          </label>
          <label class="parchment-field">
            <span class="parchment-label">Email</span>
            <input type="email" name="email" autocomplete="email" spellcheck="false" placeholder="you@example.com" />
          </label>
        </div>
        <label class="parchment-message">
          <span class="parchment-label">Message</span>
          <textarea name="message" rows="4" spellcheck="false" placeholder="Write your dispatch..."></textarea>
        </label>
      `;
    } else if (theme === 'ocean') {
      this.formPlaneEl.innerHTML = `
        <div class="ocean-grid">
          <label class="ocean-label" for="contact-name">Name:</label>
          <input id="contact-name" class="ocean-input" type="text" name="name" autocomplete="name" spellcheck="false" placeholder="Your name" />

          <label class="ocean-label" for="contact-email">Email:</label>
          <input id="contact-email" class="ocean-input" type="email" name="email" autocomplete="email" spellcheck="false" placeholder="you@example.com" />

          <label class="ocean-label ocean-label--top" for="contact-message">Message:</label>
          <div class="ocean-textarea-wrap">
            <textarea id="contact-message" class="ocean-textarea" name="message" rows="3" spellcheck="false" placeholder="Write your message..."></textarea>
            <svg class="ocean-resize-hatch" viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
              <line x1="2" y1="11" x2="11" y2="2" />
              <line x1="6.5" y1="11" x2="11" y2="6.5" />
            </svg>
          </div>
        </div>
        <button type="submit" class="ocean-send-btn">${meta.sendLabel}</button>
      `;
      const sendBtn = this.formPlaneEl.querySelector<HTMLButtonElement>('.ocean-send-btn');
      sendBtn?.addEventListener('pointerenter', () => {
        if (this.phase.kind !== 'idle') return;
        this.hoveredSend = true;
        this.callbacks.onSendHover(true);
      });
      sendBtn?.addEventListener('pointerleave', () => {
        if (this.hoveredSend) {
          this.hoveredSend = false;
          this.callbacks.onSendHover(false);
        }
      });
    } else {
      this.formPlaneEl.innerHTML = `
        <div class="origami-grid">
          <label class="origami-label" for="contact-name">Name:</label>
          <input id="contact-name" class="origami-input" type="text" name="name" autocomplete="name" spellcheck="false" placeholder="Your name" />

          <label class="origami-label" for="contact-email">Email:</label>
          <input id="contact-email" class="origami-input" type="email" name="email" autocomplete="email" spellcheck="false" placeholder="you@example.com" />

          <label class="origami-label origami-label--top" for="contact-message">Message:</label>
          <textarea id="contact-message" class="origami-textarea" name="message" rows="3" spellcheck="false" placeholder="Write your note..."></textarea>
        </div>
      `;
    }

    this.nameInput = this.formPlaneEl.querySelector<HTMLInputElement>('input[name="name"]');
    this.emailInput = this.formPlaneEl.querySelector<HTMLInputElement>('input[name="email"]');
    this.messageInput = this.formPlaneEl.querySelector<HTMLTextAreaElement>('textarea[name="message"]');

    const onInput = () => {
      this.data = {
        name: this.nameInput?.value ?? '',
        email: this.emailInput?.value ?? '',
        message: this.messageInput?.value ?? '',
      };
      this.callbacks.onDataChange({ ...this.data });
      this.callbacks.onTyping();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        this.callbacks.onSend();
      }
    };

    this.nameInput?.addEventListener('input', onInput);
    this.emailInput?.addEventListener('input', onInput);
    this.messageInput?.addEventListener('input', onInput);
    this.messageInput?.addEventListener('keydown', onKeyDown);

    this.sendHitTargetEl.setAttribute('aria-label', meta.sendLabel || 'Send');
    this.sendHitTargetEl.className = `send-hit-target send-hit-target--${theme}`;
  }

  private buildDispatchedContent(meta: ShowcaseSceneMeta): void {
    this.dispatchedEl.className = `dispatched-overlay dispatched-overlay--${meta.id}`;

    if (meta.id === 'scroll') {
      this.dispatchedEl.innerHTML = `
        <h2 class="dispatched-title dispatched-title--scroll">${meta.dispatchedTitle}</h2>
        <button type="button" class="dispatched-reset dispatched-reset--scroll">
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.62" />
            <polyline points="13.5 2.75 13.5 5.75 10.5 5.75" />
          </svg>
          <span>${meta.resetLabel}</span>
        </button>
      `;
    } else if (meta.id === 'bottle') {
      this.dispatchedEl.innerHTML = `
        <h2 class="dispatched-title dispatched-title--bottle">${meta.dispatchedTitle}</h2>
        <button type="button" class="dispatched-reset dispatched-reset--bottle">${meta.resetLabel}</button>
      `;
    } else {
      const label = meta.resetLabel.includes('→') ? meta.resetLabel : `${meta.resetLabel} →`;
      this.dispatchedEl.innerHTML = `
        <h2 class="dispatched-title dispatched-title--origami">${meta.dispatchedTitle}</h2>
        <button type="button" class="dispatched-reset dispatched-reset--origami">${label}</button>
      `;
    }

    const resetBtn = this.dispatchedEl.querySelector<HTMLButtonElement>('.dispatched-reset');
    resetBtn?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onReset();
    });
  }

  /**
   * Chrome compiles the shaders behind a CSS effect when it first draws one. The confirmation's text
   * shadow and backdrop blur held up a frame by about 100 ms in the middle of the send animation.
   * Drawing a copy once while the scene loads, all but invisible, moves the wait to where it is not
   * seen.
   */
  public warmUpConfirmation(): void {
    const copy = this.dispatchedEl.cloneNode(true) as HTMLElement;
    copy.removeAttribute('role');
    copy.removeAttribute('aria-live');
    copy.setAttribute('aria-hidden', 'true');
    copy.inert = true;
    copy.style.opacity = '0.02';
    this.root.append(copy);
    let frames = 30;
    const step = (): void => {
      if (--frames > 0) requestAnimationFrame(step);
      else copy.remove();
    };
    requestAnimationFrame(step);
  }

  private applyFormDataToInputs(): void {
    if (this.nameInput && this.nameInput.value !== this.data.name) {
      this.nameInput.value = this.data.name;
    }
    if (this.emailInput && this.emailInput.value !== this.data.email) {
      this.emailInput.value = this.data.email;
    }
    if (this.messageInput && this.messageInput.value !== this.data.message) {
      this.messageInput.value = this.data.message;
    }
  }

  private computeDispatchedOpacity(): number {
    if (this.phase.kind === 'dispatched') return 1;
    if (this.phase.kind === 'animating') {
      const p = this.phase.progress;
      if (p <= 0.77) return 0;
      if (p >= 0.85) return 1;
      return (p - 0.77) / 0.08;
    }
    return 0;
  }

  private updateVisibility(instant: boolean): void {
    this.root.classList.toggle('overlay-root--instant', instant);

    const isIdle = this.phase.kind === 'idle';
    const theme = this.meta?.theme ?? 'parchment';
    const demo = this.meta?.id ?? 'scroll';

    // Editorial header appears cleanly in ?chrome=0 idle hero views (matching 1:1 mockups)
    const showEditorialHeader = this.chromeHidden && isIdle;
    this.editorialHeaderEl.classList.toggle('is-visible', showEditorialHeader);

    // Origami "Say Hello" subtitle shows during idle in both chrome=0 and showcase mode
    const showOrigamiHero = demo === 'origami' && isIdle;
    this.origamiHeroEl.classList.toggle('is-visible', showOrigamiHero);

    // Interactive form plane is active ONLY during idle
    this.formPlaneEl.classList.toggle('is-visible', isIdle);
    this.formPlaneEl.setAttribute('aria-hidden', isIdle ? 'false' : 'true');
    this.formPlaneEl.inert = !isIdle || this.waiting;

    // Screen-projected hit target over 3D wax seal (V1) and 3D cobalt disc (V3)
    const showHitTarget = isIdle && theme !== 'ocean';
    this.sendHitTargetEl.classList.toggle('is-visible', showHitTarget);
    this.sendHitTargetEl.disabled = !showHitTarget || this.waiting;

    // Confirmation overlay fades in during final sweep (0.77..0.85) and stays crisp in dispatched
    const dispAlpha = this.computeDispatchedOpacity();
    this.dispatchedEl.style.opacity = dispAlpha.toFixed(3);
    const dispInteractive = dispAlpha >= 0.45;
    this.dispatchedEl.classList.toggle('is-visible', dispInteractive);
    this.dispatchedEl.setAttribute('aria-hidden', dispInteractive ? 'false' : 'true');
    this.dispatchedEl.inert = !dispInteractive;
  }

  /** Lays the form over the live sheet. */
  public syncProjection(viewer: ViewerHandle, quad: PaperQuadCorners): void {
    if (this.phase.kind !== 'idle') return;

    const canvasRect = viewer.canvas.getBoundingClientRect();
    const overlayRect = this.root.getBoundingClientRect();
    const offsetX = canvasRect.left - overlayRect.left;
    const offsetY = canvasRect.top - overlayRect.top;
    const project = (point: readonly [number, number, number]) => projectPointCss(viewer, point, offsetX, offsetY);
    /** The rim of the Send button on the side of the sheet's corner `to`, as seen from its corner `from`. */
    const rim = (from: readonly [number, number, number], to: readonly [number, number, number]) => {
      const [x, y, z] = normalize3(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
      const [cx, cy, cz] = quad.sendCenter;
      const r = Math.max(0.02, quad.sendRadius);
      return project([cx + x * r, cy + y * r, cz + z * r]);
    };

    const tl = project(quad.topLeft);
    const tr = project(quad.topRight);
    const bl = project(quad.bottomLeft);
    const br = project(quad.bottomRight);
    const send = project(quad.sendCenter);
    const right = rim(quad.topLeft, quad.topRight);
    const below = rim(quad.topLeft, quad.bottomLeft);
    const inView = [tl, tr, bl, br, send].every((p) => p?.inFront);
    this.place(
      inView && tl && tr && bl && br && send && right && below
        ? {
            corners: [tl, tr, bl, br],
            send,
            sendRadius: { x: Math.hypot(right.x - send.x, right.y - send.y), y: Math.hypot(below.x - send.x, below.y - send.y) },
          }
        : null,
    );
  }

  private place(layout: ScreenLayout | null): void {
    const theme = this.meta?.theme;
    const m3d = theme && layout ? computeHomographyMatrix3d(...CANONICAL_SIZE[theme], ...layout.corners) : null;
    this.formPlaneEl.classList.toggle('is-projected', m3d !== null);
    // The bottle's button is part of its form.
    this.sendHitTargetEl.classList.toggle('is-projected', m3d !== null && theme !== 'ocean');
    if (!layout || !m3d) return;

    if (m3d !== this.lastTransformStr) {
      this.formPlaneEl.style.transform = m3d;
      this.lastTransformStr = m3d;
    }
    const width = Math.max(48, layout.sendRadius.x * 2.15);
    const height = Math.max(48, layout.sendRadius.y * 2.15);
    const { x, y } = layout.send;
    const hitKey = `${x.toFixed(1)},${y.toFixed(1)},${width.toFixed(1)},${height.toFixed(1)}`;
    if (hitKey !== this.lastHitKey) {
      this.sendHitTargetEl.style.left = `${(x - width * 0.5).toFixed(2)}px`;
      this.sendHitTargetEl.style.top = `${(y - height * 0.5).toFixed(2)}px`;
      this.sendHitTargetEl.style.width = `${width.toFixed(2)}px`;
      this.sendHitTargetEl.style.height = `${height.toFixed(2)}px`;
      this.lastHitKey = hitKey;
    }
  }
}
