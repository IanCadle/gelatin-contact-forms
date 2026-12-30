import { createCoatSheet, createFoldedWingSheet, createParchmentBackAlbedo } from './materials';
import { createPigeonMeshes } from './pigeon-rig';

/** The parts of the scene that take a second or more each. None needs the page or another one's result. */
export const HEAVY_JOBS = {
  parchmentBack: createParchmentBackAlbedo,
  coat: createCoatSheet,
  foldedWing: createFoldedWingSheet,
  meshes: createPigeonMeshes,
};

export type HeavyJob = keyof typeof HEAVY_JOBS;
export type HeavyResult<K extends HeavyJob> = ReturnType<(typeof HEAVY_JOBS)[K]>;

// The page imports this file too, for when it may not start workers.
if (typeof document === 'undefined') {
  self.onmessage = (e: MessageEvent<HeavyJob>) => {
    self.postMessage(HEAVY_JOBS[e.data]());
  };
}
