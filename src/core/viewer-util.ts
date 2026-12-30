import type { ViewerHandle } from '@gelatin/engine';

/**
 * Uploads a canvas again after it was drawn on. `wornBy` is an object that wears it as its base
 * colour. On WebGL 2 the engine refreshes only the full-size level of a canvas named directly, and
 * paper seen from the camera is drawn from the smaller ones; naming the object uploads them all.
 */
export async function uploadCanvas(viewer: ViewerHandle, canvas: HTMLCanvasElement, wornBy: string): Promise<void> {
  await viewer.updateTexture(viewer.backend === 'webgpu' ? canvas : wornBy);
}

/**
 * The field of view that keeps a shot's sides in the picture when the window is narrower than
 * `minAspect` (width over height), such as on a phone held upright. Wider windows keep `fovDeg`.
 */
export function fitFov(viewer: ViewerHandle, fovDeg: number, minAspect: number): number {
  const { clientWidth, clientHeight } = viewer.canvas;
  const widen = (minAspect * clientHeight) / Math.max(1, clientWidth);
  if (!(widen > 1)) return fovDeg;
  return (Math.atan(Math.tan((fovDeg * Math.PI) / 360) * widen) * 360) / Math.PI;
}
