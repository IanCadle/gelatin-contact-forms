# Architecture

One page, one persistent Gelatin viewer, three scenes that take turns in it. The code often calls them V1 (scroll and pigeon), V2 (bottle) and V3 (origami), and refers to the boards in [`designs/`](../designs/): "panel 02" is the second storyboard picture of that demo.

## Shell and shared code

| File | Role |
| --- | --- |
| `src/main.ts` | Opens the form, loads the engine and the scene behind it, switches demos, and moves each form through `idle`, `animating` and `dispatched`. Also exposes `window.__gelatinContact`, which the check scripts use and which appears once the first scene is live. |
| `src/core/demos.ts` | Labels and timing of each demo, which the page needs before the scene's own code is there. |
| `src/core/stage.ts` | The one thing the page takes from the engine. Loaded through this file the bundler leaves out the rest, more than half of it. |
| `src/core/types.ts` | `FormPhase` and `ContactSceneController`, the interface all three scenes implement. |
| `src/core/dom-overlay.ts` | Lays the HTML form over the 3D paper. It projects the sheet's corners to the screen and turns them into a CSS `matrix3d`. Also owns the confirmation text and the picture shown under the form while a scene loads. |
| `src/stills/` | Those pictures, and in `placement.json` where the sheet and the Send button are in them. Made by `npm run stills`. |
| `src/core/paper-texture.ts` | Draws blank and written sheets on 2D canvases. The written one goes onto the 3D paper the moment you send. |
| `src/core/viewer-util.ts` | `uploadCanvas` refreshes a canvas texture on WebGPU and WebGL 2. `fitFov` keeps the form in view in narrow windows. `breathe` lets the page redraw between two pieces of long work, and `compileAhead` has shaders compiled on other threads. |
| `src/core/sound.ts` | The synthesiser. It creates its audio context only inside a trusted user gesture, so browsers never log an autoplay warning. |

`window.__gelatinContact` has `switchDemo`, `setFormData`, `triggerSend`, `seekSend(0..1)`, `reset`, `getState` and `getViewer`. `seekSend(0.5)` freezes the animation halfway, which is handy when changing a pose.

## How a form opens

1. `main.ts` is small and has neither the engine nor a scene in it. It opens the form in its first step, over the still.
2. Once the still is there, the engine and the one scene that is asked for are imported at the same time. On a slow line they would otherwise hold the still up for seconds. The scene is then mounted, warmed up and drawn whole under the still.
3. The first live frame is the frame in the still, so the picture is simply let go. The camera at rest has a fixed vertical field of view, which makes the sheet's place on the screen a fixed number of window heights. That is all `placement.json` holds.
4. A Send that came too early plays now. If there is no 3D, or it fails, the still stays and Send goes straight to the confirmation.

While the scene loads somebody is typing, so nothing may hold up the page for long. Work of more than about a tenth of a second is split with `breathe`, or done in a worker. Notes 4 to 6 below are the graphics side of that. `npm run check:loading` measures the longest wait for a key.

## Scroll & Pigeon: `src/scenes/pigeon/`

- `index.ts` puts the scene together: lights, camera, choreography, flight poses, falling feathers and gold threads. `fitSilhouette` turns the posed bird into a few simple shapes that cast its shadow on the desk.
- `scroll-geom.ts` has the parchment with torn edges, the roll-up, rollers, wax seal and ribbon.
- `pigeon-rig.ts` is the bird. Body, neck and head are one skin from a distance field. The folded far wing and closed tail are flat cut-outs, drawn for the only view that shows them. `WING_PLAN` is the one outline that rig and painter share.
- `materials.ts` paints the plumage, paper, wood and metal. The folded wing is painted through the idle camera, so what is painted is what you see.
- `heavy.ts` and `heavy-worker.ts` run the slowest painters and the mesh building in four module workers. If the browser refuses workers, the same jobs run on the main thread.

**Load order in `mount`, worth keeping:** start the workers; set a scene that holds only the lamps; set a rehearsal scene with blank textures and one speck of every bird material except the two of the open wings, which would hold up the rest, so the driver compiles shaders while the workers paint; then set the real scene. The rehearsal has to use the same kinds of material and lamp as the real scene, or everything compiles twice.

## Message in a Bottle: `src/scenes/bottle/`

- `index.ts` has the scene, camera and motion: roll, cork, splash, drift. Waves come from the engine's FFT ocean.
- `sea.ts` draws the surface, sky, sun glints, seabed caustics, ripples round the hull and the splash in its own render passes.
- `glass.ts` traces the bottle in one WGSL pass over the finished picture. The `LOOK` block at the top holds everything that sets its appearance. `createGlass` must run after `setScene` and before `createSea`. Without WebGPU the scene uses an ordinary transmissive mesh.
- `bottle-geom.ts`, `scroll-mesh.ts` and `materials.ts` have the bottle and cork, the card that rolls up, and the twine, cork and paper maps.

## Origami Plane: `src/scenes/origami/`

- `index.ts` has the scene, studio light, hover and launch, the soft shadow shaped by the plane's own outline, and the ribbons.
- `origami-geom.ts` is the fold: rigid facets round creases that meet at the nose, with layer thickness. The sheet folds along the card's long axis, so the rig lies a quarter turn from the card (`RIG_TO_CARD_YAW`), and `cardToSheetCanvas` turns the ink with it. Run `npm run check:fold` after any change here.
- `materials.ts` has the creased paper, the blue button and the ribbons.

## Notes on `@gelatin/engine` 1.9

What cost time once and need not again.

**Loading and shaders**

1. Keep `optimizeDeps.exclude: ['@gelatin/engine']` in `vite.config.ts`, so Vite's dev server finds the engine's `.wasm` files. Keep `worker.format: 'es'` for the pigeon's workers.
2. The first lamp cookie, the first area light and the GPU culler each make the engine compile every material shader again. Bring them in before the materials. An area light also roughly doubles the compile time of every shader, which is why four wide spot lamps stand in for one here.
3. The engine turns on its GPU culler once a scene passes 250,000 triangles. `gpuCull: false` in `mountViewer` prevents that. These scenes have few objects, all in view, so culling gains nothing.
4. Setting `depthWrite` on a material makes the engine build that pipeline synchronously. Chrome compiles it on the thread that also puts the page on the screen, so for one to two seconds nothing on the page changes, typing included. Leave it out where the default already does the job: blended materials do not write depth anyway.
5. `addRenderPass` compiles its shader the same way. `compileAhead` asks for the same shaders asynchronously first, and the browser then has them in its cache. What has to match the engine's request is the shader text, its entry points, the bind group layouts and the target format.
6. Reading a canvas back with `getImageData` waits for the graphics card, which is busy with shaders. Make such canvases with `willReadFrequently: true`, or fill an image from `createImageData`.
7. `whenReady()` can pass too early: a part whose pipeline is still compiling is left out, and the pipeline is only requested once the part is first drawn. `warmUp` in `src/main.ts` therefore steps through each animation twice under the still, and `drawUntilComplete` draws until a frame holds no more than the last one. The still is 0.999 opaque because Chrome skips whatever lies under a solid layer.

**Textures**

8. Keep `compactTextures: true`. Without it, one large form canvas enlarges every small texture to its own size.
9. The same option breaks smooth, nearly white gradients into faint pink and green blotches. Use flat colour, vertex colour or light on large plain surfaces.
10. While a scene runs, change a canvas's pixels and call `updateTexture`. Handing over a new canvas with `setTexture` rebuilds the whole texture stack and costs three long frames. Await the update before a still frame.

**Light and colour**

11. Tone mapping is set per scene (`meta.toneMapping`). All three use `pbr-neutral`. AgX squeezed white paper, cream walls and red wax into one pale band.
12. Unlit white tops out at about 240 of 255 under `pbr-neutral`, so the origami backdrop is emissive.
13. `setSunCascades(4)` gives soft, fine sun shadows on WebGPU. Spot and point lamp shadow maps are fixed at 512 pixels and look blocky across a whole desk, so the desk draws its own soft shadows in its material.
14. Spot lamp cookies turn with the lamp's direction. `createIdleBeamCookie` makes up for that.

**Geometry and drawing**

15. `geom.grid` faces -Y. Reverse the winding for surfaces that face up.
16. `transmission` materials refract the opaque pass only: never water, never other glass. That is why the bottle and the sea have passes of their own.
17. `updateMeshVertices(id, { positions, normals }, { motionActive: true })` streams vertices without creating garbage.
18. Trails face the camera they were built with, so set the camera before the trail's `emit` and `step`. Soft threads need `premultiplied` blending with colours multiplied by their alpha.
19. The engine's camera has a fixed vertical field of view, so an upright phone would crop the form. Every scene camera goes through `fitFov`.
