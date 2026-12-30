import type { DemoId, ShowcaseSceneMeta } from './types';

/** Labels and timing of each demo. The page needs them before it has loaded the demo's scene. */
export const DEMOS: Record<DemoId, ShowcaseSceneMeta> = {
  scroll: {
    id: 'scroll',
    sendLabel: 'SEND',
    dispatchedTitle: 'Message Dispatched',
    resetLabel: 'Send another',
    theme: 'parchment',
    durationSec: 4.6,
    toneMapping: 'pbr-neutral',
  },
  bottle: {
    id: 'bottle',
    sendLabel: 'SEAL & SEND',
    dispatchedTitle: 'Cast Adrift — Sent',
    resetLabel: 'Write another',
    theme: 'ocean',
    durationSec: 4.2,
    toneMapping: 'pbr-neutral',
  },
  origami: {
    id: 'origami',
    sendLabel: 'SEND',
    dispatchedTitle: 'Message in Flight',
    resetLabel: 'Send another',
    theme: 'origami',
    durationSec: 4.6,
    toneMapping: 'pbr-neutral',
  },
};
