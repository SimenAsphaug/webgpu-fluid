# Fluid: a WebGPU fluid playground

![Fluid demo](docs/demo.gif)

**Live demo:** _not deployed yet (see [Deploy](#deploy))_

About 140,000 particles of real-time fluid running entirely on your GPU. Drag to stir, pick a
preset, and share the link: the URL holds the scene.

No engine and no runtime dependencies: raw WebGPU, WGSL compute shaders and about 1,400
lines of TypeScript + WGSL. The production JS bundle is about 16 KB gzipped.

## Controls

| Input | Action |
| --- | --- |
| Drag (mouse or touch) | Push the fluid |
| `1`–`6` | Presets: Tide, Honey, Ink, Zero-G, Storm, Lava |
| `Space` | Pause / resume |
| `R` | Reset (replays the opening pour) |
| `H` | Hide all UI |
| `F` | FPS / particle count / GPU timing overlay |
| ⚙ button | Panel: sliders, palettes, view mode, particle count, PNG, WebM, copy link |

The current preset and every changed parameter are stored in the URL hash, e.g.
`#Honey&viscosity=1&palette=Ink`. Opening that link reproduces the scene.

## How it works

### Simulation: MLS-MPM

Particles carry the fluid; a background grid is a scratchpad used to exchange forces between
them. That avoids the neighbour search a particle-only method like SPH or PBF needs: no spatial
hash, no sort, no solver iterations. Each substep is five compute passes (`src/shaders/mpm.wgsl`):

1. **clearGrid**: zero the grid.
2. **p2g1**: each particle scatters its mass and momentum to the 3×3 cells around it, with
   quadratic B-spline weights. The momentum includes APIC's affine term `C`, so rotation
   isn't smeared away.
3. **p2g2**: each particle reads its density back from the grid, turns it into pressure (Tait
   equation of state) plus viscous stress, and scatters the resulting impulse.
4. **updateGrid**: momentum ÷ mass = velocity. Add gravity and the pointer force; walls cancel
   velocity into the boundary.
5. **g2p**: particles gather velocity and its gradient back from the grid, then move.

WGSL has no float atomics, so the scatter passes add **fixed-point `i32`** values. The grid
update decodes them and writes floats back into the same buffer.

**Fixed timestep:** 360 substeps per real second, so 6 per frame at 60 Hz. The CPU banks real
time and runs whole substeps. At most 16 run per frame: after a long stall such as a
backgrounded tab or a debugger pause, time is dropped instead of replayed, so the sim can't
explode. Velocities are clamped so nothing moves more than about a cell per substep (CFL).

**Viscosity:** explicit viscosity becomes unstable at high values at this timestep. Thick
presets also blend APIC towards PIC (damping `C`), a stable numerical viscosity that reads as
honey.

Nothing is read back to the CPU in the frame loop. The only readback is the optional GPU timer,
which is asynchronous and skips frames while busy.

### Rendering: screen-space fluid

`src/render.ts`, `src/shaders/{particles,blur,composite}.wgsl`:

1. **Splat**: every particle is an instanced quad drawn additively into a half-resolution
   `rgba16float` target: density, momentum and vorticity.
2. **Blur**: a separable 9-tap Gaussian (5 bilinear fetches per pass) merges the blobs into one
   smooth field. This is the metaball step.
3. **Bloom source**: quarter resolution; fast, dense fluid emits light. Then a Gaussian blur
   again, horizontal and vertical.
4. **Composite**: threshold the density into a surface and take normals from the density
   gradient. Then refraction (the dotted background bends through the fluid), specular,
   fresnel rim, edge highlight and foam on fast thin sheets. Colour is speed run through the
   palette. Finally bloom, a soft-knee tonemap and dithering.

The **Particles** view mode skips steps 1–3 and draws a dot per particle.

### Performance

The particle budget adapts to the device. On a desktop, auto mode starts at 140k (40k on
phones). If frames miss 60 fps while the GPU is busy, it first stops the opening pour, then
drops particles in 15% steps. Measured with GPU timestamp queries (`?bench` forces 6
substeps per frame; `node scripts/bench.mjs URL counts --uncapped`):

| Particles | Grid | Sim (6 substeps) | Render | Device |
| --- | --- | --- | --- | --- |
| 50k | 154×98 | 0.8 ms | 0.7 ms | Apple M4 Pro, Chrome, 2560×1600 canvas |
| 100k | 215×136 | 1.2 ms | 0.6 ms | 〃 |
| 200k | 303×191 | 1.4 ms | 0.6 ms | 〃 |

An M1 GPU is roughly 3–4× slower, which puts 100k at an estimated 6–8 ms per frame.
That estimate still needs checking on real hardware.

## Browser support

| Browser | Status |
| --- | --- |
| Chrome / Edge 113+ (desktop), Chrome Android 12+ | ✅ WebGPU |
| Safari 26+ (macOS, iOS, iPadOS) | ✅ WebGPU (no GPU timestamps, so the overlay shows fps only) |
| Firefox 141+ on Windows | ✅ WebGPU; other platforms behind a flag |
| Anything else | Fallback page: looping video, which browsers work, links |

## Development

```sh
npm install
npm run dev          # http://localhost:5173
npm run build        # type-check + production build into dist/
npm run preview      # serve dist/
```

Dev helpers (they drive your local Chrome via puppeteer-core):

```sh
node scripts/shot.mjs URL outDir 300,1500,4000 [--stats] [--drag] [--mobile] [--open] [--key=2] [--nogpu]
node scripts/bench.mjs URL 50000,100000,200000 --uncapped
node scripts/media.mjs URL   # regenerates public/og.png, public/demo.webm, docs/demo.gif
```

## Deploy

Static files only. `.github/workflows/deploy.yml` builds and publishes to **GitHub Pages** on
every push to `main` (in repo settings, set Pages → Source to "GitHub Actions"). It sets
`VITE_SITE_URL` so the Open Graph and Twitter images get the absolute URLs social cards need.
For Netlify or Vercel, set the build command to `npm run build`, the output directory to
`dist`, and the env var `VITE_SITE_URL=https://your.site/`.

## Code map

```
index.html            meta/OG tags, all CSS, fallback markup
src/main.ts           boot, fixed-timestep loop, opening pour, auto-scaling, keys, URL state
src/gpu.ts            device/context setup, GPU timestamp timer
src/sim.ts            particle + grid buffers, compute pipelines, dispatch
src/render.ts         render targets and passes
src/params.ts         parameters, 6 presets, 6 palettes, URL hash encode/decode
src/ui.ts             panel, hint, stats overlay
src/input.ts          pointer/touch, device tilt
src/capture.ts        PNG + WebM recording
src/fallback.ts       no-WebGPU page
src/shaders/*.wgsl    mpm (physics), particles, blur, composite, common
```

The simulation is written for 2D, but its structure carries over to 3D: `vec3`/`mat3x3`, 3×3×3
loops, and a 3D grid index in `mpm.wgsl`. Rendering would switch to sphere splats with depth.

## Status

Milestones:

- [x] **(a)** WebGPU setup, particles drawn
- [x] **(b)** MLS-MPM sim and pointer interaction
- [x] **(c)** Screen-space fluid rendering: splat, blur, threshold, shading, bloom
- [x] **(d)** Presets, panel, keys, URL-hash state
- [x] **(e)** Fallback, PNG/WebM capture, OG/Twitter tags, favicon, deploy workflow
- [ ] Tested by hand on real hardware: Chrome ✅ (automated, M4 Pro) · Edge ☐ · Safari ☐ · phone ☐
- [ ] Deployed and live link added

Polish checklist:

- [x] First frame already has fluid in it (pipelines compile before the canvas fades in)
- [x] No compile jank on first interaction (all pipelines are created up front, async)
- [x] OG/Twitter tags, preview image, favicon
- [x] FPS / particle overlay (`F`)
- [x] Device loss → automatic restart; resize and DPR changes; pauses when the tab is hidden
- [x] Bundle under 150 KB gzipped (about 16 KB); under 2,000 lines (about 1,400)

Known limitations and corner cuts:

- Automated testing can't measure real fps: puppeteer caps rAF at about 30/s. GPU timings
  come from the uncapped `?bench` mode. Real-display smoothness still needs a human check.
- Device-loss recovery is written but untested: there's no simple way to force a real GPU loss.
- Growing the window past the grid buffer capacity coarsens the cells rather than reallocating.
- Shrinking the window squeezes fluid that's outside the new bounds back in over a frame.
- The pour stream can split into parallel strands. That's tensile instability from the slight
  cohesion; it reads as splashing.
