import type { ViewerHandle } from '@gelatin/engine';
import type { CustomRenderPassDesc } from '@gelatin/engine/gpu';

/**
 * A gap between two slow steps of a load. The page draws and answers keys in it, so a visitor can
 * type into the form while its scene is still being made.
 */
export const breathe = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

export interface PassShader {
  readonly vertex: string;
  readonly fragment: string;
  readonly layout: NonNullable<CustomRenderPassDesc['bindGroupLayoutEntries']>;
  readonly buffers?: CustomRenderPassDesc['vertexBuffers'];
  readonly format?: string;
  readonly samples?: number;
}

/**
 * Has render passes compiled on other threads. Adding a pass compiles it on the spot, and nothing on
 * the page is redrawn for as long as that takes, typing included. After this the browser finds the
 * shaders in its cache. If one fails here, adding the pass deals with it.
 */
export async function compileAhead(viewer: ViewerHandle, wgsl: string, passes: readonly PassShader[]): Promise<void> {
  const device = 'device' in viewer.renderer ? viewer.renderer.device : null;
  if (!device) return;
  const module = device.createShaderModule({ code: wgsl });
  const frame = [{ binding: 0, visibility: 3, buffer: { type: 'uniform' } }];
  await Promise.allSettled(
    passes.map(({ vertex, fragment, layout, buffers = [], format = 'rgba16float', samples = 1 }) =>
      device.createRenderPipelineAsync({
        layout: device.createPipelineLayout({
          bindGroupLayouts: [frame, layout].map((entries) => device.createBindGroupLayout({ entries })),
        }),
        vertex: { module, entryPoint: vertex, buffers },
        fragment: { module, entryPoint: fragment, targets: [{ format }] },
        multisample: { count: samples },
        ...(samples === 1 && {
          depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater-equal' },
        }),
      }),
    ),
  );
}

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
