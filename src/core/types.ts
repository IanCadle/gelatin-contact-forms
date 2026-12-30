import type { ToneMappingMode, ViewerHandle } from '@gelatin/engine';

export type DemoId = 'scroll' | 'bottle' | 'origami';

export interface ContactFormData {
  name: string;
  email: string;
  message: string;
}

export type FormPhase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'animating'; readonly stage: string; readonly progress: number }
  | { readonly kind: 'dispatched' };

export interface PaperQuadCorners {
  readonly topLeft: readonly [number, number, number];
  readonly topRight: readonly [number, number, number];
  readonly bottomLeft: readonly [number, number, number];
  readonly bottomRight: readonly [number, number, number];
  readonly sendCenter: readonly [number, number, number];
  readonly sendRadius: number;
}

export interface ShowcaseSceneMeta {
  readonly id: DemoId;
  readonly sendLabel: string;
  readonly dispatchedTitle: string;
  readonly resetLabel: string;
  readonly theme: 'parchment' | 'ocean' | 'origami';
  readonly durationSec: number;
  /** `agx` compresses bright albedos into a narrow pale band; `pbr-neutral` keeps true colour and contrast. */
  readonly toneMapping: ToneMappingMode;
}

export interface ContactSceneController {
  readonly meta: ShowcaseSceneMeta;
  mount(viewer: ViewerHandle): Promise<void>;
  getPaperQuad(): PaperQuadCorners;
  /** Resolves once the sheet wears the new picture; a frame drawn before that shows the old one. */
  applyFormTexture(viewer: ViewerHandle, canvas: HTMLCanvasElement): Promise<void>;
  setSendHover(hovered: boolean): void;
  onUserTyping(): void;
  startSend(): void;
  seekSend(progress01: number, viewer: ViewerHandle): void;
  reset(viewer: ViewerHandle): void;
  tick(dt: number, elapsedSec: number, viewer: ViewerHandle): FormPhase;
  dispose(): void;
}
