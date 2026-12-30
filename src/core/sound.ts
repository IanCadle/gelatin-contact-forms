import type { DemoId } from './types';

type AudioContextCtor = typeof AudioContext;

function getAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

function hasActiveUserActivation(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & {
    userActivation?: { isActive?: boolean };
  };
  return Boolean(nav.userActivation?.isActive);
}

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted = false;
  private lastKeyTickMs = 0;
  private scheduledTimers: number[] = [];
  private readonly onGestureBound: (ev: Event) => void;

  constructor() {
    this.onGestureBound = (ev: Event) => {
      if (ev.isTrusted && hasActiveUserActivation()) {
        this.unlock(ev);
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('pointerdown', this.onGestureBound, { passive: true, capture: true });
      window.addEventListener('keydown', this.onGestureBound, { passive: true, capture: true });
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      this.cancelScheduled();
    }
  }

  public toggleMuted(ev?: Event): boolean {
    this.setMuted(!this.muted);
    if (!this.muted) {
      this.unlock(ev);
      this.playHoverTick();
    }
    return this.muted;
  }

  /**
   * Lazily initializes or resumes AudioContext ONLY during a trusted, active
   * browser user gesture so headless/automated runs emit zero Chrome autoplay warnings.
   */
  public unlock(ev?: Event): void {
    if (this.muted) return;
    if (!ev || !ev.isTrusted) return;
    if (!hasActiveUserActivation()) return;

    if (!this.ctx) {
      const Ctor = getAudioContextCtor();
      if (!Ctor) return;
      try {
        this.ctx = new Ctor();
      } catch {
        return;
      }
    }

    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }

    this.ensureNoiseBuffer();
  }

  public cancelScheduled(): void {
    for (const id of this.scheduledTimers) {
      window.clearTimeout(id);
    }
    this.scheduledTimers.length = 0;
  }

  private ensureNoiseBuffer(): void {
    if (this.noiseBuffer || !this.ctx) return;
    try {
      const sampleRate = this.ctx.sampleRate;
      const len = Math.floor(sampleRate * 2.0);
      const buf = this.ctx.createBuffer(1, len, sampleRate);
      const ch = buf.getChannelData(0);
      // Gentle pink-ish noise for natural paper, air, and water foley
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.950 * b2 + white * 0.048;
        ch[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.18) * 1.4));
      }
      this.noiseBuffer = buf;
    } catch {
      this.noiseBuffer = null;
    }
  }

  /**
   * Returns an already-running AudioContext without ever creating or resuming
   * outside a trusted user gesture (prevents Chrome autoplay console warnings).
   */
  private getRunningContext(): AudioContext | null {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') {
      return null;
    }
    this.ensureNoiseBuffer();
    return this.ctx;
  }

  private schedule(delayMs: number, fn: () => void): void {
    const id = window.setTimeout(() => {
      const idx = this.scheduledTimers.indexOf(id);
      if (idx >= 0) this.scheduledTimers.splice(idx, 1);
      if (!this.muted) fn();
    }, delayMs);
    this.scheduledTimers.push(id);
  }

  public playKeyTick(): void {
    if (this.muted) return;
    const nowMs = performance.now();
    if (nowMs - this.lastKeyTickMs < 48) return;
    this.lastKeyTickMs = nowMs;

    const ctx = this.getRunningContext();
    if (!ctx || !this.noiseBuffer) return;

    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(2200 + Math.random() * 550, now);
    filter.Q.setValueAtTime(2.6, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.025, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.038);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    src.start(now, Math.random() * 1.2, 0.05);
  }

  public playHoverTick(): void {
    const ctx = this.getRunningContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(720, now);
    osc.frequency.exponentialRampToValueAtTime(980, now + 0.045);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.022, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.055);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.06);
  }

  public playPaperRustle(durationSec = 0.48, pitchHz = 1400, level = 0.11): void {
    const ctx = this.getRunningContext();
    if (!ctx || !this.noiseBuffer) return;

    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(pitchHz * 0.72, now);
    filter.frequency.exponentialRampToValueAtTime(pitchHz * 1.45, now + durationSec * 0.45);
    filter.frequency.exponentialRampToValueAtTime(pitchHz * 0.65, now + durationSec);
    filter.Q.setValueAtTime(1.4, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(level, now + durationSec * 0.22);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    src.start(now, Math.random() * 0.8, durationSec + 0.04);
  }

  public playWaxSealThud(): void {
    const ctx = this.getRunningContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(125, now);
    osc.frequency.exponentialRampToValueAtTime(44, now + 0.16);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(240, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.24, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.19);

    osc.connect(lp);
    lp.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.21);
  }

  public playWingWhoosh(intensity = 1.0): void {
    const ctx = this.getRunningContext();
    if (!ctx || !this.noiseBuffer) return;

    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(480, now);
    filter.frequency.exponentialRampToValueAtTime(190, now + 0.22);
    filter.Q.setValueAtTime(1.1, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.14 * intensity, now + 0.055);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.25);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(now, Math.random() * 0.9, 0.28);
  }

  public playCorkPop(): void {
    const ctx = this.getRunningContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(520, now + 0.032);
    osc.frequency.exponentialRampToValueAtTime(145, now + 0.11);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.22, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.15);

    // Subtle sea mist hiss
    this.playPaperRustle(0.22, 3400, 0.055);
  }

  public playWaterSplash(): void {
    const ctx = this.getRunningContext();
    if (!ctx || !this.noiseBuffer) return;

    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(950, now);
    bp.frequency.exponentialRampToValueAtTime(2600, now + 0.12);
    bp.frequency.exponentialRampToValueAtTime(520, now + 0.72);
    bp.Q.setValueAtTime(0.85, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.16, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.76);

    src.connect(bp);
    bp.connect(gain);
    gain.connect(ctx.destination);
    src.start(now, Math.random() * 0.5, 0.8);

    // Crystalline water droplet pings
    const freqs = [1180, 1560, 1980, 1420];
    freqs.forEach((f, idx) => {
      const t0 = now + 0.04 + idx * 0.055;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f * 0.78, t0);
      osc.frequency.exponentialRampToValueAtTime(f * 1.18, t0 + 0.06);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.035, t0 + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.09);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.1);
    });
  }

  public playOrigamiFoldSnap(pitchOffset = 1.0): void {
    const ctx = this.getRunningContext();
    if (!ctx || !this.noiseBuffer) return;

    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(2400 * pitchOffset, now);
    filter.frequency.exponentialRampToValueAtTime(980 * pitchOffset, now + 0.09);
    filter.Q.setValueAtTime(1.9, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.14, now + 0.007);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(now, Math.random() * 1.0, 0.14);
  }

  public playLaunchSwoosh(): void {
    const ctx = this.getRunningContext();
    if (!ctx || !this.noiseBuffer) return;

    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(360, now);
    filter.frequency.exponentialRampToValueAtTime(1950, now + 0.32);
    filter.frequency.exponentialRampToValueAtTime(620, now + 0.72);
    filter.Q.setValueAtTime(1.6, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.15, now + 0.14);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.76);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(now, Math.random() * 0.6, 0.8);

    // Subtle airy confirmation chime
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, now + 0.18);
    osc.frequency.exponentialRampToValueAtTime(1320, now + 0.56);
    g.gain.setValueAtTime(0.0001, now + 0.18);
    g.gain.linearRampToValueAtTime(0.025, now + 0.24);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.64);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(now + 0.18);
    osc.stop(now + 0.66);
  }

  public playSendSequence(demo: DemoId, durationSec: number): void {
    this.cancelScheduled();
    if (this.muted) return;
    if (!this.getRunningContext()) return;

    const ms = (p: number) => Math.max(0, Math.round(p * durationSec * 1000));

    if (demo === 'scroll') {
      this.playWaxSealThud();
      this.schedule(ms(0.04), () => this.playPaperRustle(0.62, 1300, 0.11));
      this.schedule(ms(0.24), () => this.playWaxSealThud());
      this.schedule(ms(0.35), () => this.playWingWhoosh(0.85));
      this.schedule(ms(0.49), () => this.playWingWhoosh(1.05));
      this.schedule(ms(0.64), () => this.playWingWhoosh(0.95));
      this.schedule(ms(0.79), () => this.playWingWhoosh(0.65));
    } else if (demo === 'bottle') {
      this.playPaperRustle(0.68, 1550, 0.1);
      this.schedule(ms(0.22), () => this.playPaperRustle(0.36, 1900, 0.075));
      this.schedule(ms(0.43), () => this.playCorkPop());
      this.schedule(ms(0.64), () => this.playWaterSplash());
    } else {
      this.playOrigamiFoldSnap(1.0);
      this.schedule(ms(0.16), () => this.playOrigamiFoldSnap(1.16));
      this.schedule(ms(0.34), () => this.playOrigamiFoldSnap(0.92));
      this.schedule(ms(0.48), () => this.playOrigamiFoldSnap(1.28));
      this.schedule(ms(0.68), () => this.playLaunchSwoosh());
    }
  }
}
