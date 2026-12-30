# Gelatin Contact Forms

Three contact forms that deliver your message in 3D. Write on a parchment scroll and a pigeon carries it off. Fill in a card at sea and it goes out in a bottle. Fill in a sheet of stationery and it folds itself into a plane.

Built with [Gelatin](https://github.com/IanCadle/Gelatin), a WebGPU engine for the web. Every mesh, texture, light and sound is made in code. There are no model or audio files, and the only pictures in the build are six stills that the project takes of its own scenes, to lie under a form while its 3D loads.

[![All three forms filled in and sent, one after another](docs/media/preview.webp)](https://github.com/IanCadle/gelatin-contact-forms/releases/download/v1.0.0/gelatin-contact-forms.mp4)

[**Get the video with sound**](https://github.com/IanCadle/gelatin-contact-forms/releases/download/v1.0.0/gelatin-contact-forms.mp4) (1080p, 60 fps, 42 seconds)

## The three forms

| | |
| --- | --- |
| ![The scroll rolls up, is sealed, and a pigeon carries it away](docs/media/scroll.webp) | **Scroll & Pigeon**<br>Press the wax seal. The scroll rolls up round its brass and walnut rollers, gets a ribbon and a seal, and a pigeon flies in and takes it.<br>`?demo=scroll` |
| ![The card rolls into a bottle, which is corked and cast into the sea](docs/media/bottle.webp) | **Message in a Bottle**<br>Press *Seal & Send*. The card rolls up, twine goes round it, it slides into the glass, the cork goes in and the bottle drifts off on a simulated sea.<br>`?demo=bottle` |
| ![The sheet folds into a paper plane and flies off](docs/media/origami.webp) | **Origami Plane**<br>Press the blue button. The sheet folds along real creases into a dart, winds up and launches with blue and gold ribbons behind it.<br>`?demo=origami` |

While you type, each form lies flat and square to the screen. The fields are ordinary HTML inputs laid exactly over the 3D paper, so Tab, autofill, selection and screen readers work as usual. When you send, your own words are drawn onto the paper before it moves.

**The form is there at once.** It opens over a still picture of its scene and takes typing straight away. The 3D loads behind it and takes over without a jump. Press Send before that and the button shows a ring until the animation can start. A page with one form downloads only that form's scene.

## Run it

You need [Node.js](https://nodejs.org/) 22.6 or newer.

```sh
git clone https://github.com/IanCadle/gelatin-contact-forms.git
cd gelatin-contact-forms
npm install
npm run dev
```

Open the address it prints. `npm run build` writes a static site to `dist/`. Look at it with `npm run preview`; opening `dist/index.html` straight from disk does not work.

| Address | Shows |
| --- | --- |
| `/?demo=scroll` | One form directly. Also `bottle` and `origami`. |
| `/?demo=bottle&chrome=0` | The same without the switcher bar, with a mock page header. This is the one to put in an `<iframe>`. |

In the message field, <kbd>Ctrl</kbd>+<kbd>Enter</kbd> (<kbd>⌘</kbd>+<kbd>Enter</kbd> on a Mac) sends.

## Use one on your own site

**The forms do not send anything yet.** Send plays the animation and nothing else: no request is made, and empty fields are not refused. Add both in `triggerSend()` in [`src/main.ts`](src/main.ts), right after its first line, `if (phase.kind !== 'idle' || sendWaiting) return;`. `formData` holds what was typed:

```ts
if (!formData.email.includes('@') || !formData.message.trim()) return;
void fetch('/api/contact', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(formData),
});
```

Check the message again on your server, and decide what the visitor sees if the request fails.

- **In a subfolder:** build with `npx vite build --base=./`.
- **Sample text:** the forms open with an example filled in, and it is sent if nobody edits it. Empty the strings in `DEFAULT_FORM_DATA_BY_DEMO` in [`src/core/paper-texture.ts`](src/core/paper-texture.ts) before you use a form for real.
- **"Send another"** brings the form back with the last message still in it. To empty it, add `setFormData({ name: '', email: '', message: '' });` after `reset();` in `onReset` in `src/main.ts`.
- **Changed the look of a scene at rest?** Run `npm run build` and `npm run stills`, so that the picture under the form matches it.
- **Mock header:** the "Studio" header is in `buildEditorialHeader()` in [`src/core/dom-overlay.ts`](src/core/dom-overlay.ts).
- **Fonts** come from Google Fonts (`fonts.googleapis.com` and `fonts.gstatic.com`), the only outside addresses the page contacts. Host them yourself if your privacy policy needs it.

## What makes it work

- **The pigeon** has one skin grown from a distance field, with plumage painted feather by feather onto canvases. Each open wing is a smooth sheet plus a separate blade for every flight feather.
- **The sea** runs on Gelatin's wave simulation. Its surface, sun glints and seabed caustics are drawn in custom WGSL passes.
- **The bottle** is ray traced through the finished picture in a single WGSL pass, so the water bends through the glass.
- **The plane** is a true fold of one sheet: rigid facets round shared creases, with paper thickness. A script checks 200 steps of the fold for stretching, gaps and layers passing through each other.
- **The sound** is synthesised with Web Audio: paper, wax, wings, cork, water. It starts only after a click or key press, and the bar has a mute button.

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) has the file map, the load order and what we learned about the engine on the way.

## Browsers and limits

- **WebGPU** gives the full picture. It is in current Chrome, Edge and Safari. Browsers only offer it over HTTPS or on `localhost`. This version was developed and tested in Chrome on Windows with an RTX 3060, where it stays well above 60 fps at 2560 × 1440. Other browsers and graphics cards are untested.
- **WebGL 2** is the fallback. It works, without the traced glass, the custom sea and the finest shadows.
- **No 3D at all:** the form still works, over its still picture, and Send goes straight to the confirmation.
- **Loading:** on that machine with an empty cache the form can be used within a tenth of a second of the page arriving. The 3D follows 4 to 8 seconds later, mostly spent while the graphics driver compiles shaders. Typing goes on meanwhile. In the bottle one letter can take half a second to show, when the wave simulation starts.
- **Phones:** the form always fits an upright screen, but the pigeon and part of the bottle fall outside it until you send.
- **Reduced motion:** the setting stills the ring round a waiting Send button. Everything else, the send animation included, still plays.

## Checks

| Command | What it does |
| --- | --- |
| `npm test` | Type check and the fold check. No browser needed. |
| `npm run check:visuals` | Builds, opens the page in Chrome, saves 16 pictures to `shots/`, clicks each form through Send and Reset, and fails on any console or engine warning. |
| `npm run check:switching` | Switches demos too fast, sends twice and resets in mid-flight. Needs a build. |
| `npm run check:loading` | Opens each form in a fresh browser and types while it loads: the form has to be there at once, keep every letter and not move when the 3D takes over. Also sends early, in a phone-sized window, and tries a browser without 3D. Needs a build. |
| `npm run stills` | Takes the pictures in `src/stills/` again. Needs a build. |
| `npm run film` | Records the video above in one take, sound included, to `shots/demo.mkv` (large; compress it before sharing). Takes about 15 minutes. Needs a build and [FFmpeg](https://ffmpeg.org/). |

The browser checks need Chrome or Edge and a graphics card with WebGPU. Set `GELATIN_CHROME` if Chrome is not in its usual place.

## About the pictures in `designs/`

The four boards in [`designs/`](designs/) were made with an image generator before any code was written. They were the target to match by eye: the layout, the wording and some outlines follow them. The demos do not load them or contain any of their pixels. The names and addresses on them are sample text.

## Licence

[MIT](LICENSE). Gelatin is MIT licensed too. The shader noise in the bottle demo uses [Hash without Sine](https://www.shadertoy.com/view/4djSRW) by David Hoskins, also MIT. The paper plane on the origami Send button is the "send" icon from [Feather](https://github.com/feathericons/feather) by Cole Bemis, also MIT. The fonts (Inter, Playfair Display, Cormorant Garamond, JetBrains Mono) are served by Google Fonts under the SIL Open Font License.

If you host a build, put this `LICENSE` and the `LICENSE` and `NOTICE` files from `node_modules/@gelatin/engine` next to it.
