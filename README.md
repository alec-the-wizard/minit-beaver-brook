# Beaver Brook 🦫🪵

> **Learn page:** [PlayCanvas on Minit](https://minit.studio/docs/playcanvas) — the official guide this template implements.

A complete, working Minit game on the [PlayCanvas](https://playcanvas.com) engine, built with Vite and the official
[`@minit-games/sdk`](https://www.npmjs.com/package/@minit-games/sdk).

**The game.** A one-minute, one-button frogger on a low-poly river. **Tap anywhere** to hop lane by lane:
three grass lanes open the run, then the script loops `2–5 river lanes → 1 grass bank`. The full-width **JUMP**
bar handles the first two hops and then slides down off-screen; from then on every touch is a jump. Inside a
river run, consecutive logs always drift in opposite directions, so log-to-log hops go against the current.
Drifting logs carry you left or right and wrap around the screen edges; the opening logs are long, the closing
logs are clearly shorter, and everything speeds up as the clock runs down. Fall in the water and you are returned
to the last grass lane (dead centre) — the score (**Jumps**, top-left) is the furthest distance reached, so
retries never pay twice. The camera is orthographic and looks down ~50°; the beaver has five hats (one is picked by
the seed), idle hops sway in 3D, and half of all jumps are a front flip, backflip or 360 spin. A gesture-only
tutorial (highlight rings + pointing fingers, no dialog) marks the JUMP button, the next log to aim for and the
sideways drift.

**Look.** No shadow maps: flat vertex colours carry the light/dark idea (lighter tops, darker bottoms, gradients
between). Grass is a plain 1×1 checker of green and dark green with no gradients. The river is a small custom
`ShaderMaterial` (`src/models.js`): world-space waves bend the surface, moving foam crests roll over semi-transparent
blue water, and thick logs sit centred on the waterline so their lower half shows through the surface.

```bash
npm install
npm run dev        # local dev server
npm run package    # build, verify, and write dist/beaver-brook.zip
```

Upload `dist/beaver-brook.zip` at [minit.studio](https://minit.studio).

## Config values

Declared in `public/meta.json`, read with `getConfigValue`. **Always strings**, including `"false"` — coerce every one.

| Key | Type | Default | Effect |
| --- | --- | --- | --- |
| `seed` | string (≤ 64) | `beaver` | Seeds all randomness: the hat, river run lengths (2–5), log directions/lengths/speeds/phases, special-jump rolls and scenery. Same seed = same run; set a different seed per post for a fresh brook. |
| `sound` | boolean | `true` | Sound effects |
| `music` | boolean | `true` | Background music loop (played at 90% volume) |

```
http://localhost:5173/?seed=riverbend&music=false
```

All randomness in gameplay comes from `src/rng.js` (seed string → xmur3 → mulberry32). There is no `Math.random`
in gameplay code, so a post replays identically for a given seed and the player's timing.

## Layout

```
index.html                page shell, HUD/JUMP button CSS, and the audio repair
src/main.js               SDK lifecycle, HUD, tutorial, input, scoring, reporting
src/scene.js              orthographic world: lanes, logs, beaver rig, jumps, wrapping
src/models.js             decodes the Blender models into PlayCanvas meshes
src/rng.js                seeded PRNG streams
src/audio.js              one AudioContext: music loop at 90% + synthesised effects
src/assets/music.js       generated - "Beaver Brook Rapids" as inlined mu-law bytes
src/assets/models.js      generated — quantised meshes from assets/models/beaver_brook.glb
assets/blender/           beaver_brook.blend — editable Blender source (one object per asset)
assets/models/            beaver_brook.glb — exported low-poly, vertex-coloured models
public/meta.json          title, controls, logic, description, config knobs
public/THIRD-PARTY-NOTICES.txt
tools/blender_build.py    builds every model in Blender (run through the Blender MCP server)
tools/build-models.mjs    GLB -> src/assets/models.js   (npm run build:models)
tools/gen-music.mjs       composes/encodes the loop       (npm run gen:music)
tools/                    packaging, pre-flight, offline + audio gates
```

### 3D models — Blender → bundle

All models (beaver, five hats, grass tile, river tile, thick log, grass tuft, flower, rock, lily pad, ripple ring)
are modelled procedurally in Blender by `tools/blender_build.py`: low-poly flat-shaded geometry, PS1/N64
flavoured, vertex-coloured with a darker bottom, lighter top and a gradient between (the grass tile is the
deliberate exception: a flat two-green checker; the river tile is just the water surface, driven by the shader).
The script saves `assets/blender/beaver_brook.blend`, exports `assets/models/beaver_brook.glb` (vertex colours, no
textures), and `tools/build-models.mjs` quantises that GLB into base64 typed arrays in `src/assets/models.js`.
Nothing is loaded at runtime: `src/models.js` turns the records into PlayCanvas meshes with one shared
vertex-colour material and the water `ShaderMaterial`.

To change a model, edit `tools/blender_build.py` and run it inside Blender (e.g. via the Blender MCP server's
execute-code tool: `exec(compile(open(r'.../tools/blender_build.py', encoding='utf-8').read(), 'blender_build.py', 'exec'))`),
then run `npm run build:models`.

### Music — "Beaver Brook Rapids"

`tools/gen-music.mjs` composes an original driving adventure-hoedown loop from scratch: 144 BPM, 12 bars in
D minor (20.0 s), a galloping eighth-note bass with octave lifts, a 16th-note mandolin/banjo ostinato, a brassy
lead with lower-octave doubling on long notes, and kick / snare / 16th shaker / tom fills / crash accents. It is
encoded as 16 kHz mono G.711 mu-law, inlined into `src/assets/music.js`; it downloads nothing and carries no
third-party licence. `src/audio.js` plays it on a music bus fixed at **90% volume** (`MUSIC_VOLUME = 0.9`) and
synthesises the hop, landing, splash, checkpoint and finish effects on the same AudioContext.

### Tutorial (Minit SDK, gesture-only)

Gated by `shouldShowTutorial()`. Uses `createTutorialOverlay()` with only `highlight()` rings and `showFinger()`
pointing fingers:

1. **JUMP button**: ring + tapping finger until the first hop. The bar slides away after the second hop.
2. **Before the first river lane**: a ring follows the best log to aim for while a pointing finger taps beneath
   the beaver (the on-screen JUMP bar is already gone; touching anywhere jumps).
3. **First log landing**: ring around the beaver with fingers pointing left and right for a couple of seconds.

No pill/dialog is ever shown. `reportResult` persists `userData: 'played'`, retiring the tutorial for that player.

## Tools and configuration

Everything in `tools/` needs **Node 22 or newer** and a Chromium-based browser.

**The browser.** The audio gate drives a real browser over the DevTools protocol, so it needs one present. It takes
the first that exists on disk (Chrome, then Edge; Edge ships with Windows). Set `CHROME` to override it.

### On Windows, use `cmd` rather than PowerShell

PowerShell's execution policy blocks `npm.ps1`, so `npm run …` fails there. Use `cmd`, or call Node directly:

```
node tools/package.mjs
```

## The three calls that matter

A Minit drop is one session: load → play → result. No title screen, no "tap to begin", no replay menu — the host owns
both ends.

| Call | When | Where |
| --- | --- | --- |
| `initializeSDK()` | once, at startup | `src/main.js` top |
| `loadingDone()` | the first interactive frame is on screen | in the update handler |
| `reportResult(score, { flavorText, userData })` | once, when the 60 s run ends | `endGame()` |

`reportResult` gets the furthest lane reached (in jumps) and a short `flavorText` about the run (never the score
itself), e.g. the longest river ride or how many times you splashed while wearing which hat.

## Audio and offline gates

The audio repair is inline at the top of `index.html` and unchanged: the app replaces every `AudioContext` with a
subclass whose `destination` is a mute gain it owns; the repair handles the iOS opaque-origin `postMessage` failure
and contexts created after the volume was stated. The first touch anywhere wakes the context and starts the music.

`npm run package` runs, in order: Vite build → `tools/check-meta.mjs` (meta.json schema + platform sweep) →
`tools/verify-offline.mjs` (the running game makes no off-origin requests) → `tools/verify-audio.mjs` (audible when
the host is silent, silent when the host explicitly mutes) → ZIP into `dist/beaver-brook.zip`.

## PlayCanvas notes this template already stepped in

**The light type is a string.** `addComponent('light', { type: 'directional' })` — passing `LIGHTTYPE_DIRECTIONAL`
leaves the renderer throwing inside light gathering every frame.

**`new Application(...)` costs about 800 KB.** The game declares only the systems it uses (`RenderComponentSystem`,
`CameraComponentSystem`, `LightComponentSystem`) via `AppBase` + `AppOptions` and boots inside an async `boot()`.
The orthographic camera is configured with `projection: PROJECTION_ORTHOGRAPHIC` and an `orthoHeight` recomputed
from the viewport aspect each time the canvas size changes (`window.resize` → `app.resizeCanvas`).

**Vertex colours in 2.x.** `StandardMaterial#diffuseVertexColor = true` multiplies the material's diffuse by the
mesh's `COLOR_0`; colours are stored as sRGB bytes in the bundle and converted to linear floats in `src/models.js`.

## Platform rules this template is built around

- **Relative asset paths** (`base: './'`), no `crossorigin`, no external fonts, no network requests at runtime.
- **Touch only.** Pointer events throughout, no hover, no keyboard; every `pointerdown` anywhere on the screen
  jumps. The JUMP bar spans the full bottom edge with square corners for the first two hops, then slides off-screen.
  The HUD uses the SDK header bar: **Jumps** top-left, **Time** top-right.
- **Portrait, any aspect ratio.** Wrap width, camera ortho height, visible lane count, log spacing/count and tile
  tiling all derive from the live viewport aspect; landscape still works as a desktop preview.
- **Camera:** orthographic, 50° pitch, framed 10% wider than the original template scale.
- **UI palette:** white HUD text, amber/brown JUMP bar, white tutorial rings — no purple anywhere.
- **Bundle size:** ~1.87 MB (~745 KB zipped), well under the 5 MB ceiling.
