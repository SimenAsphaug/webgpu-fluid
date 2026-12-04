// Entry point: boot WebGPU, run the fixed-timestep loop, choreograph the opening, scale
// the particle count to the measured frame cost, and wire up input/UI/URL state.

import { initGpu, type Gpu } from './gpu';
import { Sim, MAX_PARTICLES, MAX_CELLS, type Emitter } from './sim';
import { Renderer } from './render';
import { Pointer, Tilt } from './input';
import { decodeHash, encodeHash, paletteData, presetParams, PRESET_NAMES, type Params } from './params';
import { Ui } from './ui';
import { capturePng, Recorder } from './capture';
import { showFallback } from './fallback';

// ---- Simulation constants --------------------------------------------------------------
const SUBSTEP_HZ = 360;        // fixed substep rate in real time (6 per frame at 60 Hz)
const MAX_SUBSTEPS = 16;       // per frame. Past this, drop time instead of spiralling.
const DT = 0.2;                // sim time units per substep
const SIM_RATE = SUBSTEP_HZ * DT;  // sim time units per real second
const PPC = 8;                 // particles per cell at rest (rest density)
const FILL = 0.45;             // fraction of the screen the fluid fills at full count
const FALL_TIME = 1.1;         // seconds for a drop to fall the screen height at gravity 1
const MAX_PIXELS = 2560 * 1600;
// ?bench: always run one 60 Hz frame's worth of substeps, so uncapped fps = true frame cost.
const BENCH = new URLSearchParams(location.search).has('bench');

const canvas = document.querySelector<HTMLCanvasElement>('#c')!;
const mobile = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820;

let params: Params = decodeHash(location.hash);
let gpu: Gpu;
let sim: Sim;
let renderer: Renderer;
const pointer = new Pointer(canvas);
const tilt = new Tilt();
const recorder = new Recorder(canvas);
let ui: Ui;

// World state
let cellPx = 8;          // CSS pixels per grid cell (fixed per reset)
let cssW = 1, cssH = 1;
let target = 0;          // particle budget for this run
let autoBudget = mobile ? 40_000 : 140_000;
let pour: { left: number; width: number; speed: number; carry: number } | null = null;
let acc = 0, simTime = 0, last = 0, raf = 0;
let paused = false;
let lastPointer: [number, number] | null = null;
let pendingCapture: (() => void) | null = null;
// Measurements (EMA)
let frameMs = 16.7, slowFrames = 0, cooldown = 0;
let fps = 60;
let substepsShown = 0;

// ---- Boot ------------------------------------------------------------------------------
async function boot(): Promise<void> {
  if (!('gpu' in navigator)) return showFallback('no-webgpu');
  try {
    gpu = await initGpu(canvas);
    sim = await Sim.create(gpu.device);
    renderer = await Renderer.create(gpu.device, gpu.format, sim.particles);
  } catch (err) {
    console.error(err);
    return showFallback('init-failed');
  }
  gpu.device.lost.then((info) => {
    cancelAnimationFrame(raf);
    if (info.reason !== 'destroyed') { console.warn('GPU device lost, restarting:', info.message); boot(); }
  });
  ui ??= new Ui({
    get params() { return params; },
    setParams, setPreset, reset, togglePause, capture, record,
    stats: () => ({ fps, count: sim.count, target, sim: gpu.timer?.ms.sim, render: gpu.timer?.ms.render, grid: `${sim.gridW}×${sim.gridH}`, substeps: substepsShown }),
    isPaused: () => paused,
    isRecording: () => recorder.active,
  });
  resize();
  reset();
  frame(performance.now(), true);  // first frame is on screen before the canvas fades in
  document.documentElement.classList.add('ready');
  last = performance.now();
  raf = requestAnimationFrame(frame);
}

// ---- Sizing ----------------------------------------------------------------------------
function resize(): void {
  const r = canvas.getBoundingClientRect();
  cssW = Math.max(1, r.width);
  cssH = Math.max(1, r.height);
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const scale = Math.min(1, Math.sqrt(MAX_PIXELS / (cssW * cssH * dpr * dpr)));
  canvas.width = Math.round(cssW * dpr * scale);
  canvas.height = Math.round(cssH * dpr * scale);
  cellPx = Math.max(cellPx, Math.sqrt((cssW * cssH) / (MAX_CELLS * 0.85)));  // grid must fit its buffer
  renderer?.resize(canvas.width, canvas.height);
}
new ResizeObserver(() => { if (renderer) { resize(); frame(performance.now(), true); } }).observe(canvas);
// DPR changes (moving to another monitor, zooming) don't always resize the element.
(function watchDpr() {
  matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change', () => { resize(); watchDpr(); }, { once: true });
})();

const gridW = () => Math.ceil(cssW / cellPx) + 4;
const gridH = () => Math.ceil(cssH / cellPx) + 4;

// ---- Reset + opening choreography -------------------------------------------------------
/** Sizes the grid for the particle budget, drops a column of fluid, and starts the pour. */
function reset(): void {
  target = Math.min(params.count || autoBudget, MAX_PARTICLES);
  const cells = target / PPC / FILL;
  cellPx = Math.max(Math.sqrt((cssW * cssH) / cells), Math.sqrt((cssW * cssH) / (MAX_CELLS * 0.85)));
  const W = gridW(), H = gridH();
  const enc = gpu.device.createCommandEncoder();
  sim.count = 0;
  writeSimUniforms(0);
  // A tall column on the left: it collapses (dam break) as soon as the sim starts.
  const colW = Math.round((W - 6) * 0.38);
  const block = Math.min(Math.round(target * 0.45), Math.floor((H - 8) * 0.85 * PPC) * colW);
  sim.count = sim.spawn(enc, 0, 1 / Math.sqrt(PPC), [{ pos: [3, 3], vel: [0, 0], size: [colW, H], mode: 0, count: block }]);
  gpu.device.queue.submit([enc.finish()]);
  // The rest pours from the top right over ~1.8 s.
  const speed = 2.6;
  const remaining = target - sim.count;
  const width = Math.min(H * 0.14, remaining / (speed * PPC * SIM_RATE * 1.8));
  pour = { left: remaining, width, speed, carry: 0 };
  acc = 0; simTime = 0;
}

/** This frame's pour emitter, or none once the budget is used up. */
function pourEmitters(substeps: number): Emitter[] {
  if (!pour || pour.left <= 0 || substeps === 0) return [];
  const W = gridW(), H = gridH();
  // Emit whole lattice rows; carry the fractional row over to the next frame.
  const spacing = 1 / Math.sqrt(PPC);
  const cols = Math.floor(pour.width / spacing);
  const rows = Math.floor((pour.speed * DT * substeps + pour.carry) / spacing);
  pour.carry = pour.speed * DT * substeps + pour.carry - rows * spacing;
  const len = rows * spacing;
  const count = Math.min(pour.left, rows * cols);
  pour.left -= count;
  const a = (-145 + 8 * Math.sin(simTime * 5)) * Math.PI / 180;  // aim down-left with a slight wobble
  const dir: [number, number] = [Math.cos(a), Math.sin(a)];
  return [{ pos: [W - 6 - pour.width * 0.5, H - 6 - pour.width * 0.5], vel: [dir[0] * pour.speed, dir[1] * pour.speed], size: [pour.width, len], mode: 1, count }];
}

// ---- Per-frame uniforms ----------------------------------------------------------------
function writeSimUniforms(frameDt: number): void {
  const W = gridW(), H = gridH();
  const maxSpeed = 0.9 / DT;  // CFL: at most ~1 cell per substep
  // Gravity that crosses the screen in FALL_TIME, capped so falling fluid stays under the CFL clamp.
  const g0 = Math.min((2 * (H - 4)) / (FALL_TIME * SIM_RATE) ** 2, (0.8 * maxSpeed) ** 2 / (2 * (H - 4)));
  let angle = params.angle + params.slosh * Math.sin(simTime * 2.1);
  let gdir: [number, number] = [Math.sin((angle * Math.PI) / 180), -Math.cos((angle * Math.PI) / 180)];
  if (params.tilt && tilt.gravity) gdir = tilt.gravity;
  const g = params.gravity * g0;
  // Pointer -> grid coordinates and velocity (cells per sim time unit).
  const px: [number, number] = [pointer.x / cellPx + 2, (cssH - pointer.y) / cellPx + 2];
  const prev = pointer.down && lastPointer ? lastPointer : px;
  const vel: [number, number] = frameDt > 0 ? [(px[0] - prev[0]) / frameDt / SIM_RATE, (px[1] - prev[1]) / frameDt / SIM_RATE] : [0, 0];
  const vlen = Math.hypot(vel[0], vel[1]);
  if (vlen > maxSpeed) { vel[0] *= maxSpeed / vlen; vel[1] *= maxSpeed / vlen; }
  lastPointer = pointer.down ? px : null;
  sim.setUniforms({
    gridW: W, gridH: H, count: sim.count, dt: DT,
    gravity: [gdir[0] * g, gdir[1] * g],
    stiffness: 1 + 15 * params.stiffness,
    // Explicit viscosity stays in its stable range; above that, APIC damping takes over.
    viscosity: 0.6 * Math.min(1, params.viscosity * 1.6),
    apicDamp: Math.max(0, params.viscosity - 0.4) * 1.2,
    pointerPos: px, pointerPrev: prev, pointerVel: vel,
    restDensity: PPC, pointerRadius: Math.max(4, Math.min(W, H) * 0.07),
    pointerStrength: pointer.down ? 0.25 : 0, maxSpeed,
  });
}

function writeViewUniforms(): void {
  const viewW = cssW / cellPx, viewH = cssH / cellPx;
  const splatRadius = 1.1;
  renderer.setUniforms({
    gridToNdc: [2 / viewW, 2 / viewH], gridBias: [-1 - 4 / viewW, -1 - 4 / viewH],
    splatRadius, pointRadius: Math.max(0.28, 1.2 / cellPx),
    // Expected interior density of the splat field: particles overlapping a pixel times the
    // kernel's mean weight (1/3 for (1-r^2)^2 over the disc).
    interiorDensity: (PPC * Math.PI * splatRadius ** 2) / 3,
    speedScale: 0.26, time: simTime, bloom: params.bloom, raw: params.view === 'particles',
    refraction: 0.012, palette: paletteData(params.palette), particleCount: sim.count,
  });
}

// ---- Frame loop ------------------------------------------------------------------------
function frame(now: number, still = false): void {
  if (!still) raf = requestAnimationFrame(frame);
  const dtReal = still ? 0 : Math.min((now - last) / 1000, 0.25);
  last = now;
  if (dtReal > 0) measure(dtReal);

  // Fixed timestep: bank real time and run whole substeps. A long gap (backgrounded tab,
  // debugger) runs at most MAX_SUBSTEPS and drops the rest, so the sim never explodes.
  let substeps = 0;
  if (!paused && !still) {
    acc += dtReal;
    substeps = BENCH ? SUBSTEP_HZ / 60 : Math.floor(acc * SUBSTEP_HZ);
    if (substeps > MAX_SUBSTEPS) { substeps = MAX_SUBSTEPS; acc = 0; } else acc -= substeps / SUBSTEP_HZ;
    simTime += substeps / SUBSTEP_HZ;
  }

  if (substeps) substepsShown += (substeps - substepsShown) * 0.1;
  const { device, context, timer } = gpu;
  const enc = device.createCommandEncoder();
  sim.count += sim.spawn(enc, sim.count, 1 / Math.sqrt(PPC), pourEmitters(substeps));
  writeSimUniforms(substeps / SUBSTEP_HZ);
  sim.step(enc, substeps, timer?.writes(0, true, true));
  writeViewUniforms();
  renderer.draw(enc, context.getCurrentTexture().createView(), timer ? (b, e) => timer.writes(1, b, e) : undefined);
  const measured = timer?.resolveInto(enc) ?? false;
  device.queue.submit([enc.finish()]);
  if (measured) timer!.collect();
  if (pendingCapture) { pendingCapture(); pendingCapture = null; }  // canvas is valid until this task ends
  ui?.tick();
}

/**
 * Auto-scaling: if frames are too slow, first stop pouring, then drop particles in 15%
 * steps. Uses GPU time when timestamp queries exist, otherwise the rAF interval.
 * The result becomes the budget for the next reset.
 */
function measure(dt: number): void {
  frameMs += (dt * 1000 - frameMs) * 0.1;
  fps = 1000 / frameMs;
  if (params.count || paused) return;
  // Slow = missing 60 fps. With GPU timestamps we also require the GPU to be busy, so a
  // throttled rAF (background window, low-power mode) doesn't throw particles away.
  const gpuMs = gpu.timer ? gpu.timer.ms.sim + gpu.timer.ms.render : Infinity;
  const slow = frameMs > 19 && gpuMs > 9;
  slowFrames = slow ? slowFrames + 1 : 0;
  if (cooldown > 0) { cooldown--; return; }
  if (slowFrames > 20) {
    slowFrames = 0;
    cooldown = 60;
    if (pour && pour.left > 0) { pour.left = 0; }
    else if (sim.count > 15_000) { sim.count = Math.round(sim.count * 0.85); }
    autoBudget = Math.max(15_000, sim.count);
  }
}

// ---- Controls --------------------------------------------------------------------------
let hashTimer = 0;
function setParams(patch: Partial<Params>): void {
  const before = params;
  params = { ...params, ...patch };
  if (patch.count !== undefined && patch.count !== before.count) reset();
  if (patch.tilt !== undefined && patch.tilt !== before.tilt) {
    if (patch.tilt) tilt.enable().then((ok) => { if (!ok) { params.tilt = false; ui.sync(); } });
    else tilt.disable();
  }
  clearTimeout(hashTimer);
  hashTimer = window.setTimeout(() => history.replaceState(null, '', encodeHash(params)), 250);
  ui?.sync();
}
function setPreset(name: string): void { setParams(presetParams(name, params)); }
function togglePause(): void { paused = !paused; ui.sync(); }
function capture(): void {
  pendingCapture = () => capturePng(canvas, `fluid-${params.preset.toLowerCase()}.png`);
  if (paused) frame(performance.now(), true);
}
function record(): void { recorder.toggle(`fluid-${params.preset.toLowerCase()}.webm`); ui.sync(); }

window.addEventListener('hashchange', () => {
  if (sim && location.hash !== encodeHash(params)) setParams(decodeHash(location.hash));
});
document.addEventListener('visibilitychange', () => {
  if (!sim) return;
  cancelAnimationFrame(raf);
  if (!document.hidden) { last = performance.now(); raf = requestAnimationFrame(frame); }
});
window.addEventListener('keydown', (e) => {
  if (!ui || e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).matches('input, select, textarea')) return;
  const k = e.key.toLowerCase();
  if (k === ' ') { e.preventDefault(); togglePause(); }
  else if (k === 'r') reset();
  else if (k === 'h') ui.toggleHidden();
  else if (k === 'f') ui.toggleStats();
  else if (k >= '1' && k <= '6') setPreset(PRESET_NAMES[+k - 1]);
});
pointer.onDown(() => ui?.dismissHint());

export const debug = { get sim() { return sim; }, get params() { return params; } };
boot();
