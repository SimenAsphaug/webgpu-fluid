<div align="center">

# Fluid

**A real-time particle fluid playground that runs entirely on your GPU with WebGPU.**

[Live demo](#live-demo) · [How it works](#how-it-works) · [Run locally](#getting-started) · [Contributing](#contributing)

![Fluid demo](docs/demo.gif)

</div>

About 140,000 particles of MLS-MPM fluid, simulated and rendered on the GPU every frame.
Drag to stir, pick a preset, and share the link: the URL holds the whole scene.

- **No engine, no runtime dependencies.** Raw WebGPU, WGSL compute shaders and about 1,400
  lines of TypeScript + WGSL. The production bundle is about 16 KB gzipped.
- **Stays on the GPU.** Particles and grid live in GPU buffers, and nothing is read back to
  the CPU in the frame loop.
- **Shareable.** Presets and parameters are encoded in the URL hash; save a PNG or record a
  WebM clip from the panel.
- **Works everywhere WebGPU does.** Desktop and mobile (touch, tilt to pour). Other
  browsers get a fallback page with a recording.

## Live demo

> **TODO:** add the deployed URL here (see [Deploy](#deploy)).

Open it, wait a second for the opening pour, then drag.

## Controls

| Input | Action |
| --- | --- |
| Drag (mouse or touch) | Push the fluid |
| `1`–`6` | Presets: Tide, Honey, Ink, Zero-G, Storm, Lava |
| `Space` | Pause / resume |
| `R` | Reset (replays the opening pour) |
| `H` | Hide all UI |
| `F` | FPS, particle count and GPU timing overlay |
| Settings button | Sliders, palettes, view mode, particle count, PNG, WebM, copy link |

Parameters you change are written to the URL hash, e.g. `#Honey&viscosity=1&palette=Ink`.
Opening that link reproduces the scene.

## Browser support

| Browser | Status |
| --- | --- |
| Chrome / Edge 113+ (desktop), Chrome Android 12+ | ✅ |
| Safari 26+ (macOS, iOS, iPadOS) | ✅ (no GPU timestamps: the overlay shows fps only) |
| Firefox 141+ on Windows | ✅; other platforms behind a flag |
| Anything else | Fallback page with a looping recording and a list of supported browsers |

## How it works

### Simulation: MLS-MPM

The fluid is simulated with the **Moving Least Squares Material Point Method**. Particles
carry the fluid, and a background grid is a scratchpad they use to exchange momentum and
forces. Unlike SPH or position-based fluids, there's no neighbour search: no spatial hash, no
sort, no solver iterations. That keeps the GPU code short and fast.

Each substep is five compute passes in [`src/shaders/mpm.wgsl`](src/shaders/mpm.wgsl):

1. **clearGrid**: zero the grid.
2. **p2g1**: each particle scatters its mass and momentum to the 3×3 cells around it with
   quadratic B-spline weights. Momentum includes APIC's affine term `C`, so rotation isn't
   smeared away.
3. **p2g2**: each particle reads its density back from the grid, turns it into pressure (Tait
   equation of state) plus viscous stress, and scatters the resulting impulse.
4. **updateGrid**: momentum ÷ mass = velocity. Add gravity and the pointer force; walls cancel
   velocity that points into them.
5. **g2p**: particles gather velocity and its gradient back from the grid, then move.

A few details:

- **Fixed-point atomics.** WGSL has no float atomics, so the scatter passes add fixed-point
  `i32` values. The grid update decodes them and writes floats back into the same buffer.
- **Fixed timestep.** 360 substeps per real second (6 per frame at 60 Hz). At most 16 run per
  frame. After a long stall, such as a backgrounded tab, time is dropped instead of replayed,
  so the sim can't explode. Velocities are clamped to about one cell per substep (CFL).
- **Viscosity.** Explicit viscosity becomes unstable at high values at this timestep, so thick
  presets also damp the APIC matrix `C`, blending toward PIC. That's a stable numerical
  viscosity that reads as honey.

### Rendering: screen-space fluid

[`src/render.ts`](src/render.ts) with [`particles`](src/shaders/particles.wgsl),
[`blur`](src/shaders/blur.wgsl) and [`composite`](src/shaders/composite.wgsl) shaders:

1. **Splat**: every particle is an instanced quad drawn additively into a half-resolution
   `rgba16float` target holding density, momentum and vorticity.
2. **Blur**: a separable 9-tap Gaussian (5 bilinear fetches per pass) merges the blobs into
   one smooth field. This is the metaball step.
3. **Bloom source**: at quarter resolution, fast and dense fluid emits light, which is then
   blurred.
4. **Composite**: threshold the density into a surface and take normals from its gradient.
   Shade with refraction of the background, specular, a fresnel rim, an edge highlight and
   foam on fast thin sheets. Colour is speed mapped through the palette. Finally bloom, a
   soft-knee tonemap and dithering.

The **Particles** view mode skips steps 1–3 and draws a dot per particle.

### Performance

The particle budget adapts to the device. Auto mode starts at 140k particles on desktop and
40k on phones. If frames miss 60 fps while the GPU is busy, it stops the opening pour, then
drops particles in 15% steps.

GPU time per frame, measured with timestamp queries (`?bench` forces one 60 Hz frame's worth of
substeps):

| Particles | Grid | Sim (6 substeps) | Render | Device |
| --- | --- | --- | --- | --- |
| 50k | 154×98 | 0.8 ms | 0.7 ms | Apple M4 Pro, Chrome, 2560×1600 canvas |
| 100k | 215×136 | 1.2 ms | 0.6 ms | 〃 |
| 200k | 303×191 | 1.4 ms | 0.6 ms | 〃 |

Numbers from other GPUs are welcome; see [Contributing](#contributing).

## Getting started

Requires Node.js 20.19+ or 22.12+.

```sh
git clone <this repo>
cd webgpu-fluid
npm install
npm run dev        # http://localhost:5173
```

| Script | What it does |
| --- | --- |
| `npm run dev` | Dev server with hot reload |
| `npm run build` | Type-check and build static files into `dist/` |
| `npm run preview` | Serve the production build |

### Dev tools

The scripts in [`scripts/`](scripts) drive a local Chrome with
[puppeteer-core](https://pptr.dev). They default to the macOS Chrome path; on other systems
set `CHROME=/path/to/chrome`.

```sh
# Screenshots at given times (ms), printing console errors
node scripts/shot.mjs http://localhost:5173/ shots 300,1500,4000 --stats --drag
#   --mobile (phone emulation) --open (open panel) --key=2 (press a key) --nogpu (test fallback)

# GPU timing at several particle counts
node scripts/bench.mjs http://localhost:5173/ 50000,100000,200000 --uncapped

# Regenerate public/og.png, public/demo.webm and docs/demo.gif
node scripts/media.mjs http://localhost:5173/
```

Headless Chrome caps animation at about 30 fps, so use the `--uncapped` bench for timings and
a real browser to judge smoothness.

## Deploy

The site is static files only.

- **GitHub Pages:** [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) builds and
  publishes on every push to `main`. In the repo settings, set Pages → Source to
  "GitHub Actions".
- **Netlify / Vercel:** build command `npm run build`, output directory `dist`.

Set `VITE_SITE_URL` (with a trailing slash, e.g. `https://example.com/fluid/`) so the Open Graph
and Twitter images get the absolute URLs social cards require. The Pages workflow sets it
automatically.

## Project structure

```
index.html            meta/OG tags, all CSS, fallback markup
src/main.ts           boot, fixed-timestep loop, opening pour, auto-scaling, keys, URL state
src/gpu.ts            device/context setup, GPU timestamp timer
src/sim.ts            particle + grid buffers, compute pipelines, dispatch
src/render.ts         render targets and passes
src/params.ts         parameters, presets, palettes, URL hash encode/decode
src/ui.ts             settings panel, hint, stats overlay
src/input.ts          pointer/touch, device tilt
src/capture.ts        PNG + WebM recording
src/fallback.ts       no-WebGPU page
src/shaders/          mpm (physics), particles, blur, composite, common
scripts/              puppeteer helpers: screenshots, benchmarks, media capture
```

## Roadmap and known limitations

- **3D mode.** The simulation is written in 2D, but its structure carries over: `vec3`/`mat3x3`,
  3×3×3 loops and a 3D grid index in `mpm.wgsl`. Rendering would switch to sphere splats with
  depth.
- At low frame rates (about 30 fps) the opening pour can show faint stripes, because
  particles are emitted once per frame. Spreading emission across substeps would fix it.
- Device-loss recovery is implemented but hard to test, since a real GPU loss can't easily
  be forced.
- Growing the window beyond the grid buffer's capacity coarsens the grid cells instead of
  reallocating.
- Not yet verified on a wide range of GPUs; M1-class integrated GPUs are the main target to
  confirm.

## Contributing

Issues and pull requests are welcome. Especially useful:

- **Performance reports:** your GPU, browser, and the numbers from the `F` overlay or
  `scripts/bench.mjs`.
- **Bug reports:** browser and version, OS, GPU, and a link with the URL hash that reproduces
  the scene.
- **New presets or palettes:** they live in [`src/params.ts`](src/params.ts).

Guidelines:

- Keep runtime dependencies at zero and the bundle small (`npm run build` prints the size).
- Comment WGSL changes to explain the physics or the rendering step, not just the code.
- Run `npm run build` (it type-checks) and check the result in a WebGPU browser before you open
  a PR.

## Acknowledgements

- Hu et al., [A Moving Least Squares Material Point Method with Displacement Discontinuity and
  Two-Way Rigid Body Coupling](https://yuanming.taichi.graphics/publication/2018-mlsmpm/)
  (SIGGRAPH 2018).
- nialltl, [Exploring MPM](https://nialltl.neocities.org/articles/mpm_guide), the clearest
  introduction to MLS-MPM fluids.
- matsuoka-601, [WebGPU-Ocean](https://github.com/matsuoka-601/WebGPU-Ocean), which showed
  fixed-point atomics for MPM in WebGPU.
- UI styling guided by
  [ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill).

## License

[MIT](LICENSE)
